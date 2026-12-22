-- ═══════════════════════════════════════════════════════════════════
-- 출고 카트 (사입관리 [처리] › 출고 → 출고리스트 · 모바일 출고리스트)  2026-12-22
--
--   si_outbound_carts        출고 카트 (계정마다 이름이 겹치지 않는다)
--   si_outbound_cart_items   카트의 줄 — 한 줄 = 바코드 × 재고 위치 (배정 1건)
--
--   흐름
--     ① 사입관리에서 '출고' 수량을 넣고 [처리] › 출고 → 재고 위치별 배정을 보여 준 뒤
--        [저장] = si_outbound_cart_add()  (카트에 줄을 넣고, 사입 화면의 출고 입력값을 정리)
--     ② 모바일 출고리스트에서 줄마다 찾음 / 부족 / 없음 + 출고박스 번호 (줄을 직접 UPDATE)
--     ③ 출고리스트 [재고 차감] = si_outbound_cart_deduct()  (카트 전체를 한 번에, 한 번만)
--
--   예약: 차감 전(OPEN) 카트의 줄은 그 위치 재고를 '예약' 한다 — 다른 카트가 같은 재고를
--         또 배정하지 못한다. 예약 수량 = 없음 0 · 부족 찾은 수량 · 그 밖(대기 · 찾음) 배정 수량.
--
--   차감 수량(줄마다): 없음 0 · 부족 찾은 수량 · 그 밖(대기 · 찾음) 배정 수량 전부.
--   차감은 한 트랜잭션 — 한 줄이라도 재고가 모자라면 아무것도 빼지 않는다.
--
--   같은 계정의 재고 이동(si_stocks_move) · 카트 저장 · 차감은 한 번에 하나씩 돈다
--   (같은 pg_advisory_xact_lock 키).
--
--   실행: Supabase SQL 편집기에서 이 파일 전체를 한 번 실행한다 (다시 실행해도 된다).
-- ═══════════════════════════════════════════════════════════════════

-- ── 표: 출고 카트 ────────────────────────────────────────────────
create table if not exists public.si_outbound_carts (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  user_id      uuid not null,
  cart_name    text not null,
  status       text not null default 'OPEN',
  deducted_at  timestamptz,
  deducted_by  text,
  constraint si_outbound_carts_status_check check (status in ('OPEN', 'DONE')),
  constraint si_outbound_carts_name_unique unique (user_id, cart_name)
);

comment on table public.si_outbound_carts is
  '출고 카트 — 사입관리 [처리] › 출고 로 만든다 (stock_management)';
comment on column public.si_outbound_carts.status      is 'OPEN = 차감 전 (재고 예약 중) · DONE = 재고 차감 완료 (더 바꿀 수 없음)';
comment on column public.si_outbound_carts.deducted_by is '재고 차감을 누른 계정명';

create index if not exists si_outbound_carts_user_idx
  on public.si_outbound_carts (user_id, created_at desc);

-- ── 표: 출고 카트 줄 (바코드 × 위치) ─────────────────────────────
create table if not exists public.si_outbound_cart_items (
  id                    uuid primary key default gen_random_uuid(),
  created_at            timestamptz not null default now(),
  cart_id               uuid not null references public.si_outbound_carts (id) on delete cascade,
  user_id               uuid not null,
  line_seq              integer not null,
  barcode               text not null,
  item_name             text,
  option_name           text,
  img_url               text,
  vendor_item_id        text,
  coupang_shipment_size text,
  location              text not null default '',
  alloc_qty             integer not null,
  pick_status           text,
  picked_qty            integer,
  box_no                integer,
  memo                  text,
  picked_by             text,
  picked_at             timestamptz,
  deducted_qty          integer,
  deducted_at           timestamptz,
  constraint si_outbound_cart_items_alloc_check check (alloc_qty > 0),
  constraint si_outbound_cart_items_box_check check (box_no is null or box_no > 0),
  -- 처리 상태와 찾은 수량은 늘 짝이 맞는다
  constraint si_outbound_cart_items_pick_check check (
       (pick_status is null     and picked_qty is null)
    or (pick_status = 'FOUND'   and picked_qty = alloc_qty)
    or (pick_status = 'SHORT'   and picked_qty > 0 and picked_qty < alloc_qty)
    or (pick_status = 'NONE'    and picked_qty = 0)
  )
);

comment on table public.si_outbound_cart_items is
  '출고 카트의 줄 — 한 줄 = 바코드 × 재고 위치 배정 (stock_management)';
comment on column public.si_outbound_cart_items.line_seq     is '카트 안 순번 (넣은 순서)';
comment on column public.si_outbound_cart_items.location     is '꺼낼 재고 위치 (si_stocks.location, 앞뒤 공백 없이)';
comment on column public.si_outbound_cart_items.alloc_qty    is '이 위치에서 꺼내기로 배정한 수량';
comment on column public.si_outbound_cart_items.pick_status  is 'null = 대기(아직 안 찾음) · FOUND = 찾음 · SHORT = 부족(일부만) · NONE = 없음';
comment on column public.si_outbound_cart_items.picked_qty   is '찾은 수량 (FOUND = 배정 수량 · SHORT = 1 ~ 배정-1 · NONE = 0)';
comment on column public.si_outbound_cart_items.box_no       is '출고박스 번호 (1, 2, 3 … — 모바일에서 고른다)';
comment on column public.si_outbound_cart_items.picked_by    is '모바일에서 처리한 계정명';
comment on column public.si_outbound_cart_items.deducted_qty is '재고에서 실제로 뺀 수량';
comment on column public.si_outbound_cart_items.deducted_at  is '재고 차감 시각 — 값이 있으면 차감 완료 (더 바꿀 수 없음)';

create index if not exists si_outbound_cart_items_cart_idx
  on public.si_outbound_cart_items (cart_id, line_seq);
-- 예약 수량 계산용 (차감 전 줄만)
create index if not exists si_outbound_cart_items_open_idx
  on public.si_outbound_cart_items (user_id, barcode)
  where deducted_at is null;

-- 앱은 anon 키로 읽고 쓴다 (다른 si_ 표와 같은 방식 — RLS 없음)
grant select, insert, update, delete on public.si_outbound_carts      to anon, authenticated;
grant select, insert, update, delete on public.si_outbound_cart_items to anon, authenticated;


-- ═══════════════════════════════════════════════════════════════════
-- si_outbound_cart_add — 출고 카트에 배정 줄을 넣는다 (새 카트 또는 기존 OPEN 카트)
--
--   p_cart_id   : 기존 카트 id (null 이면 p_cart_name 으로 새 카트)
--   p_lines     : [{ "barcode": "S00…", "location": "A-01", "qty": 3,
--                    "item_name": "…", "option_name": "…", "img_url": "…",
--                    "vendor_item_id": "…", "coupang_shipment_size": "…" }, ...]
--   p_rg_updates: [{ "id": "<si_rg_items.id>", "in_qty": null | 남은 수량 }, ...]
--                 저장에 쓴 사입 화면 행의 '출고' 입력값 정리 (전부 배정 = null, 부족분이 있으면 남은 수량)
--
--   줄마다 그 위치의 "재고 − 예약" 을 다시 확인한다 — 화면이 배정을 계산한 뒤 재고나
--   다른 카트가 바뀌었으면 오류로 전체를 취소한다 (화면은 배정을 다시 계산).
--   같은 카트에 같은 (바코드 + 위치) 의 대기 줄이 있으면 그 줄의 배정 수량에 더한다.
--
--   돌려주는 값: { "cart_id", "cart_name", "lines": 넣은 줄 수, "qty": 넣은 수량 합 }
-- ═══════════════════════════════════════════════════════════════════

create or replace function public.si_outbound_cart_add(
  p_user_id    uuid,
  p_cart_id    uuid,
  p_cart_name  text,
  p_lines      jsonb,
  p_rg_updates jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
set search_path = public
as $fn$
declare
  v_cart      public.si_outbound_carts%rowtype;
  v_name      text := btrim(coalesce(p_cart_name, ''));
  v_line      jsonb;
  v_upd       jsonb;
  v_bc        text;
  v_loc       text;
  v_qty       integer;
  v_stock     bigint;
  v_reserved  bigint;
  v_seq       integer;
  v_line_id   uuid;
  v_rows      integer := 0;
  v_units     bigint  := 0;
begin
  -- ── 요청 검사 ──────────────────────────────────────────────────
  if p_user_id is null then
    raise exception '계정 정보가 없습니다';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception '출고 카트에 담을 배정이 없습니다';
  end if;
  if p_rg_updates is not null and jsonb_typeof(p_rg_updates) <> 'array' then
    raise exception '출고 입력값 정리 요청의 모양이 잘못됐습니다';
  end if;

  -- ── 같은 계정의 재고 이동 · 카트 저장 · 차감은 차례대로 ─────────
  perform pg_advisory_xact_lock(hashtext('si_stocks_move'), hashtext(p_user_id::text));

  -- ── 카트 (새로 만들기 또는 기존 OPEN 카트) ─────────────────────
  if p_cart_id is null then
    if v_name = '' then
      raise exception '출고 카트 이름이 비어 있습니다';
    end if;
    if exists (select 1 from public.si_outbound_carts where user_id = p_user_id and cart_name = v_name) then
      raise exception '이미 "%" 출고 카트가 있습니다. 다른 이름을 쓰거나 목록에서 그 카트를 고르세요', v_name;
    end if;
    insert into public.si_outbound_carts (user_id, cart_name)
    values (p_user_id, v_name)
    returning * into v_cart;
  else
    select * into v_cart
      from public.si_outbound_carts
     where id = p_cart_id and user_id = p_user_id
       for update;
    if not found then
      raise exception '출고 카트를 찾을 수 없습니다 — 그사이 지워졌습니다';
    end if;
    if v_cart.status <> 'OPEN' then
      raise exception '"%" 은(는) 이미 재고 차감이 끝난 카트입니다', v_cart.cart_name;
    end if;
  end if;

  select coalesce(max(line_seq), 0) into v_seq
    from public.si_outbound_cart_items
   where cart_id = v_cart.id;

  -- ── 줄마다: 출고 가능 수량 확인 → 넣기 ─────────────────────────
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_bc  := btrim(coalesce(v_line->>'barcode', ''));
    v_loc := btrim(coalesce(v_line->>'location', ''));
    v_qty := (v_line->>'qty')::integer;

    if v_bc = '' then
      raise exception '바코드가 없는 배정이 있습니다';
    end if;
    if v_qty is null or v_qty < 1 then
      raise exception '% 의 배정 수량이 잘못됐습니다', v_bc;
    end if;

    -- 그 위치의 재고 (같은 위치 + 바코드 행이 여러 개면 합)
    select coalesce(sum(coalesce(qty, 0)), 0) into v_stock
      from public.si_stocks
     where user_id = p_user_id
       and btrim(coalesce(location, '')) = v_loc
       and btrim(coalesce(barcode, ''))  = v_bc;

    -- 차감 전 카트들이 이미 잡아 둔 수량 (이 호출에서 앞서 넣은 줄 포함)
    select coalesce(sum(case
             when i.pick_status = 'NONE'  then 0
             when i.pick_status = 'SHORT' then coalesce(i.picked_qty, 0)
             else i.alloc_qty
           end), 0) into v_reserved
      from public.si_outbound_cart_items i
      join public.si_outbound_carts c on c.id = i.cart_id
     where i.user_id = p_user_id
       and c.status = 'OPEN'
       and i.deducted_at is null
       and i.barcode = v_bc
       and i.location = v_loc;

    if v_qty > v_stock - v_reserved then
      raise exception '% (위치 %) 의 출고 가능 수량이 그사이 바뀌었습니다 (가능 % · 요청 %) — 배정을 다시 해 주세요',
        v_bc, case when v_loc = '' then '(없음)' else v_loc end, greatest(v_stock - v_reserved, 0), v_qty;
    end if;

    -- 같은 카트의 같은 (바코드 + 위치) 대기 줄이 있으면 거기에 더한다
    v_line_id := null;
    select i.id into v_line_id
      from public.si_outbound_cart_items i
     where i.cart_id = v_cart.id
       and i.barcode = v_bc
       and i.location = v_loc
       and i.pick_status is null
       and i.deducted_at is null
     order by i.line_seq
     limit 1
       for update;

    if v_line_id is not null then
      update public.si_outbound_cart_items
         set alloc_qty = alloc_qty + v_qty
       where id = v_line_id;
    else
      v_seq := v_seq + 1;
      insert into public.si_outbound_cart_items (
        cart_id, user_id, line_seq, barcode, item_name, option_name, img_url,
        vendor_item_id, coupang_shipment_size, location, alloc_qty
      ) values (
        v_cart.id, p_user_id, v_seq, v_bc,
        nullif(btrim(coalesce(v_line->>'item_name', '')), ''),
        nullif(btrim(coalesce(v_line->>'option_name', '')), ''),
        nullif(btrim(coalesce(v_line->>'img_url', '')), ''),
        nullif(btrim(coalesce(v_line->>'vendor_item_id', '')), ''),
        nullif(btrim(coalesce(v_line->>'coupang_shipment_size', '')), ''),
        v_loc, v_qty
      );
    end if;

    v_rows  := v_rows + 1;
    v_units := v_units + v_qty;
  end loop;

  -- ── 사입 화면의 '출고' 입력값 정리 (같은 트랜잭션) ──────────────
  for v_upd in select value from jsonb_array_elements(coalesce(p_rg_updates, '[]'::jsonb)) loop
    update public.si_rg_items
       set in_qty = nullif((v_upd->>'in_qty')::integer, 0)
     where id = (v_upd->>'id')::uuid
       and user_id = p_user_id;
  end loop;

  return jsonb_build_object(
    'cart_id', v_cart.id, 'cart_name', v_cart.cart_name, 'lines', v_rows, 'qty', v_units);
end;
$fn$;

comment on function public.si_outbound_cart_add(uuid, uuid, text, jsonb, jsonb) is
  '출고 카트에 배정 줄 넣기 — 출고 가능 수량(재고 − 예약) 재확인 + 사입 출고 입력값 정리를 한 트랜잭션으로';


-- ═══════════════════════════════════════════════════════════════════
-- si_outbound_cart_deduct — 카트 전체의 재고 차감 (한 번만)
--
--   줄마다 뺄 수량: 없음(NONE) 0 · 부족(SHORT) 찾은 수량 · 그 밖(대기 · 찾음) 배정 수량 전부
--   그 줄의 위치 + 바코드 재고에서 뺀다 (같은 키의 행이 여러 개면 id 순으로 나눠 뺀다).
--   수량이 0 이 된 재고 행은 지우지 않는다 ([엑셀 추가] › 차감과 같다).
--   한 줄이라도 재고가 모자라면 오류 — 아무것도 빼지 않는다.
--
--   돌려주는 값: { "lines": 차감한 줄 수(0 개짜리 포함), "qty": 뺀 수량 합 }
-- ═══════════════════════════════════════════════════════════════════

create or replace function public.si_outbound_cart_deduct(
  p_user_id uuid,
  p_cart_id uuid,
  p_by      text default null
)
returns jsonb
language plpgsql
set search_path = public
as $fn$
declare
  v_cart   public.si_outbound_carts%rowtype;
  v_item   public.si_outbound_cart_items%rowtype;
  v_stock  record;
  v_need   integer;
  v_left   integer;
  v_take   integer;
  v_have   bigint;
  v_rows   integer := 0;
  v_units  bigint  := 0;
begin
  if p_user_id is null or p_cart_id is null then
    raise exception '계정 또는 카트 정보가 없습니다';
  end if;

  -- ── 같은 계정의 재고 이동 · 카트 저장 · 차감은 차례대로 ─────────
  perform pg_advisory_xact_lock(hashtext('si_stocks_move'), hashtext(p_user_id::text));

  select * into v_cart
    from public.si_outbound_carts
   where id = p_cart_id and user_id = p_user_id
     for update;
  if not found then
    raise exception '출고 카트를 찾을 수 없습니다 — 그사이 지워졌습니다';
  end if;
  if v_cart.status <> 'OPEN' then
    raise exception '"%" 은(는) 이미 재고 차감이 끝난 카트입니다', v_cart.cart_name;
  end if;
  if not exists (select 1 from public.si_outbound_cart_items where cart_id = v_cart.id) then
    raise exception '"%" 카트에 줄이 없습니다', v_cart.cart_name;
  end if;

  for v_item in
    select * from public.si_outbound_cart_items
     where cart_id = v_cart.id and deducted_at is null
     order by line_seq
       for update
  loop
    v_need := case
                when v_item.pick_status = 'NONE'  then 0
                when v_item.pick_status = 'SHORT' then coalesce(v_item.picked_qty, 0)
                else v_item.alloc_qty
              end;

    if v_need > 0 then
      -- 그 위치 + 바코드의 재고 (잠그고 합계 확인)
      v_have := 0;
      for v_stock in
        select id, coalesce(qty, 0) as qty
          from public.si_stocks
         where user_id = p_user_id
           and btrim(coalesce(location, '')) = v_item.location
           and btrim(coalesce(barcode, ''))  = v_item.barcode
         order by id
           for update
      loop
        v_have := v_have + greatest(v_stock.qty, 0);
      end loop;

      if v_have < v_need then
        raise exception '% (위치 %) 의 재고가 모자랍니다 (재고 % · 차감 %) — 아무것도 차감하지 않았습니다',
          v_item.barcode, case when v_item.location = '' then '(없음)' else v_item.location end, v_have, v_need;
      end if;

      -- id 순으로 나눠 뺀다
      v_left := v_need;
      for v_stock in
        select id, coalesce(qty, 0) as qty
          from public.si_stocks
         where user_id = p_user_id
           and btrim(coalesce(location, '')) = v_item.location
           and btrim(coalesce(barcode, ''))  = v_item.barcode
         order by id
      loop
        exit when v_left <= 0;
        v_take := least(greatest(v_stock.qty, 0), v_left);
        if v_take > 0 then
          update public.si_stocks set qty = v_stock.qty - v_take where id = v_stock.id;
          v_left := v_left - v_take;
        end if;
      end loop;
    end if;

    update public.si_outbound_cart_items
       set deducted_qty = v_need, deducted_at = now()
     where id = v_item.id;

    v_rows  := v_rows + 1;
    v_units := v_units + v_need;
  end loop;

  update public.si_outbound_carts
     set status = 'DONE', deducted_at = now(), deducted_by = nullif(btrim(coalesce(p_by, '')), '')
   where id = v_cart.id;

  return jsonb_build_object('lines', v_rows, 'qty', v_units);
end;
$fn$;

comment on function public.si_outbound_cart_deduct(uuid, uuid, text) is
  '출고 카트 재고 차감 — 카트 전체를 한 트랜잭션으로, 한 번만 (stock_management /shipment-list)';

-- 앱은 anon 키로 부른다 (다른 표 · 함수와 같은 방식)
grant execute on function public.si_outbound_cart_add(uuid, uuid, text, jsonb, jsonb) to anon, authenticated;
grant execute on function public.si_outbound_cart_deduct(uuid, uuid, text) to anon, authenticated;

-- PostgREST 가 새 표 · 함수를 바로 알도록
notify pgrst, 'reload schema';
