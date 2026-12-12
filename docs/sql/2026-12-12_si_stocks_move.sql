-- ═══════════════════════════════════════════════════════════════════
-- 재고 이동 (/stock-move — 물류 › 재고관리 › 재고 이동)  2026-12-12
--
--   si_stocks_move(p_user_id, p_moves) — 재고를 한 위치에서 다른 위치로 옮긴다.
--   "보내는 위치에서 빼기 + 받는 위치에 더하기" 가 한 트랜잭션이라, 중간에 실패하면
--   아무것도 바뀌지 않는다 (브라우저에서 두 번 나눠 쓰면 한쪽만 반영될 수 있다).
--
--   p_moves = [{ "id": "<si_stocks.id>", "from_location": "A-01", "to_location": "B-02",
--                "qty": 3, "expected_qty": 10 }, ...]
--     · id            : 옮길 재고 행
--     · from_location : 화면이 본 그 행의 위치  ┐ 그사이 다른 사람이 바꿨으면
--     · expected_qty  : 화면이 본 그 행의 수량  ┘ 옮기지 않고 오류 (전체 취소)
--     · qty           : 옮길 수량 (1 ~ 현재 수량)
--
--   한 줄을 옮기는 규칙 — 재고 키는 앱과 같다 (위치 + 바코드, 앞뒤 공백 제거)
--     받는 위치에 같은 바코드 행이 있음 → 그 행에 수량을 더한다
--         · 전부 옮김 : 보내는 행은 지운다 (받는 행의 시즌 · 비고가 비어 있으면 보내는 행 값을 물려준다)
--         · 일부 옮김 : 보내는 행은 수량만 줄인다
--     받는 위치에 같은 바코드 행이 없음
--         · 전부 옮김 : 보내는 행의 위치만 바꾼다 (행 · 시즌 · 비고 그대로)
--         · 일부 옮김 : 보내는 행은 수량만 줄이고, 받는 위치에 새 행 (이름 · 시즌은 복사, 비고는 비움)
--
--   같은 계정의 이동은 한 번에 하나씩만 돈다 (pg_advisory_xact_lock) —
--   두 사람이 동시에 같은 위치로 옮겨도 같은 (위치 + 바코드) 행이 두 개 생기지 않는다.
--
--   돌려주는 값: { "moved_rows": 옮긴 줄 수, "moved_qty": 옮긴 수량 합 }
--   실행: Supabase SQL 편집기에서 이 파일 전체를 한 번 실행한다 (다시 실행해도 된다).
-- ═══════════════════════════════════════════════════════════════════

create or replace function public.si_stocks_move(p_user_id uuid, p_moves jsonb)
returns jsonb
language plpgsql
set search_path = public
as $fn$
declare
  v_move      jsonb;
  v_id        uuid;
  v_from      text;
  v_to        text;
  v_qty       integer;
  v_expected  integer;
  v_src       public.si_stocks%rowtype;
  v_src_qty   integer;
  v_dest_id   uuid;
  v_rows      integer := 0;
  v_units     bigint  := 0;
begin
  -- ── 요청 검사 ──────────────────────────────────────────────────
  if p_user_id is null then
    raise exception '계정 정보가 없습니다';
  end if;
  if p_moves is null or jsonb_typeof(p_moves) <> 'array' or jsonb_array_length(p_moves) = 0 then
    raise exception '이동할 재고가 없습니다';
  end if;

  -- ── 같은 계정의 이동은 차례대로 ────────────────────────────────
  perform pg_advisory_xact_lock(hashtext('si_stocks_move'), hashtext(p_user_id::text));

  for v_move in select value from jsonb_array_elements(p_moves) loop
    v_id       := (v_move->>'id')::uuid;
    v_from     := btrim(coalesce(v_move->>'from_location', ''));
    v_to       := btrim(coalesce(v_move->>'to_location', ''));
    v_qty      := (v_move->>'qty')::integer;
    v_expected := (v_move->>'expected_qty')::integer;

    if v_id is null or v_qty is null or v_expected is null then
      raise exception '이동 요청에 빠진 값이 있습니다';
    end if;
    if v_to = '' then
      raise exception '받는 위치가 비어 있습니다';
    end if;
    if v_to = v_from then
      raise exception '보내는 위치와 받는 위치가 같습니다 (%)', v_to;
    end if;

    -- ── 보내는 행 (잠그고 화면이 본 값과 같은지 확인) ──────────────
    select * into v_src
      from public.si_stocks
     where id = v_id and user_id = p_user_id
       for update;
    if not found then
      raise exception '재고를 찾을 수 없습니다 — 그사이 지워졌거나 옮겨졌습니다';
    end if;

    v_src_qty := coalesce(v_src.qty, 0);
    if btrim(coalesce(v_src.location, '')) <> v_from then
      raise exception '% 의 위치가 그사이 바뀌었습니다 (화면 % · 현재 %)',
        v_src.barcode, v_from, coalesce(v_src.location, '');
    end if;
    if v_src_qty <> v_expected then
      raise exception '% 의 수량이 그사이 바뀌었습니다 (화면 % · 현재 %)',
        v_src.barcode, v_expected, v_src_qty;
    end if;
    if v_qty < 1 or v_qty > v_src_qty then
      raise exception '% 의 이동 수량이 잘못됐습니다 (재고 % · 이동 %)',
        v_src.barcode, v_src_qty, v_qty;
    end if;

    -- ── 받는 위치의 같은 바코드 행 (여러 개면 id 가 앞선 행) ────────
    v_dest_id := null;
    select id into v_dest_id
      from public.si_stocks
     where user_id = p_user_id
       and id <> v_src.id
       and btrim(coalesce(location, '')) = v_to
       and btrim(coalesce(barcode, '')) = btrim(coalesce(v_src.barcode, ''))
     order by id
     limit 1
       for update;

    if v_dest_id is not null then
      -- 받는 행에 더한다
      if v_qty = v_src_qty then
        update public.si_stocks
           set qty    = coalesce(qty, 0) + v_qty,
               season = case when btrim(coalesce(season, '')) = '' then v_src.season else season end,
               note   = case when btrim(coalesce(note, ''))   = '' then v_src.note   else note   end
         where id = v_dest_id;
        delete from public.si_stocks where id = v_src.id;
      else
        update public.si_stocks set qty = coalesce(qty, 0) + v_qty where id = v_dest_id;
        update public.si_stocks set qty = v_src_qty - v_qty where id = v_src.id;
      end if;
    elsif v_qty = v_src_qty then
      -- 행을 그대로 옮긴다
      update public.si_stocks set location = v_to where id = v_src.id;
    else
      -- 일부만: 보내는 행은 줄이고 받는 위치에 새 행
      update public.si_stocks set qty = v_src_qty - v_qty where id = v_src.id;
      insert into public.si_stocks (user_id, location, barcode, item_name, option_name, qty, season, note)
      values (p_user_id, v_to, v_src.barcode, v_src.item_name, v_src.option_name, v_qty, v_src.season, null);
    end if;

    v_rows  := v_rows + 1;
    v_units := v_units + v_qty;
  end loop;

  return jsonb_build_object('moved_rows', v_rows, 'moved_qty', v_units);
end;
$fn$;

comment on function public.si_stocks_move(uuid, jsonb) is
  '재고 이동 — 보내는 위치에서 빼고 받는 위치에 더하기를 한 트랜잭션으로 (stock_management /stock-move)';

-- 앱은 anon 키로 부른다 (다른 표 · 함수와 같은 방식)
grant execute on function public.si_stocks_move(uuid, jsonb) to anon, authenticated;

-- PostgREST 가 새 함수를 바로 알도록
notify pgrst, 'reload schema';
