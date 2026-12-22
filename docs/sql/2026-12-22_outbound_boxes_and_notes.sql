-- ═══════════════════════════════════════════════════════════════════
-- 출고박스(줄 ↔ 박스 수량) · 비고 3종  2026-12-22
--   앞 파일(2026-12-22_si_outbound_carts.sql · 2026-12-22_si_purchase_training_snapshots.sql) 다음에 실행한다.
--   다시 실행해도 된다.
--
-- ① 비고 3종 (사입관리 /purchase-management)
--     si_rg_items.note        📌 사입요청 (원래 있던 비고 — 지금까지의 데이터는 모두 이것)
--     si_rg_items.order_note  💌 주문요청 → 장바구니 전송 때 주문 DB ft_cart_items.req_note(요청사항)
--     si_rg_items.ship_note   🚀 출고요청 → 출고 카트에 담을 때 줄에 복사 (출고리스트 · 모바일에 표시)
--     *_shared = true : 그 비고가 **등록상품(seller_product_id)의 모든 옵션에 같은 내용**으로 들어 있다
--                       (앱이 같은 상품의 옵션 행 전체에 같은 글 · 같은 표시를 쓴다. 행마다 값을 가지므로
--                        읽는 쪽은 그 행의 칼럼만 보면 된다)
--
-- ② 출고박스
--     si_outbound_cart_boxes        카트의 박스 (1, 2, 3 … — 빈 박스도 있을 수 있다)
--     si_outbound_cart_item_boxes   줄 × 박스 수량 — 한 줄의 찾은 수량을 여러 박스에 나눠 담을 수 있다
--       · 한 줄의 박스 수량 합 ≤ 찾은 수량(picked_qty). 모자란 만큼은 '미배정'
--       · 대기 · 없음 줄에는 박스 수량이 없다
--     si_outbound_cart_mark()        모바일 [찾음] · [부족] · [취소] — 처리 상태와 박스 수량을 함께 고친다
--     si_outbound_cart_boxes_set()   줄들의 박스 배분을 통째로 바꾼다 (박스 선택 · 박스끼리 이동 · 수량 나누기)
--     si_outbound_cart_box_create()  빈 박스 만들기 (다음 번호)
--     si_outbound_cart_box_delete()  빈 박스 지우기
--     차감이 끝난 카트는 박스도 바꿀 수 없다.
--     "그사이 바뀜"(차감됨 · 지워짐 · 수량이 달라짐)은 SQLSTATE 'SI001' 로 알린다 — 앱은 다시 읽는다.
--
-- ③ si_outbound_cart_items.box_no (한 줄 = 박스 하나였던 옛 칼럼)는 새 코드가 배포된 뒤 지운다 (파일 맨 끝).
-- ═══════════════════════════════════════════════════════════════════

-- ── ① 비고 3종 ───────────────────────────────────────────────────
alter table public.si_rg_items
  add column if not exists order_note        text,
  add column if not exists ship_note         text,
  add column if not exists note_shared       boolean not null default false,
  add column if not exists order_note_shared boolean not null default false,
  add column if not exists ship_note_shared  boolean not null default false;

comment on column public.si_rg_items.note              is '📌 사입요청 (사입관리 비고)';
comment on column public.si_rg_items.order_note        is '💌 주문요청 — 장바구니 전송 때 ft_cart_items.req_note(요청사항)로 간다';
comment on column public.si_rg_items.ship_note         is '🚀 출고요청 — 출고 카트에 담을 때 줄에 복사된다';
comment on column public.si_rg_items.note_shared       is '사입요청이 같은 등록상품의 모든 옵션에 같은 내용으로 들어 있다';
comment on column public.si_rg_items.order_note_shared is '주문요청이 같은 등록상품의 모든 옵션에 같은 내용으로 들어 있다';
comment on column public.si_rg_items.ship_note_shared  is '출고요청이 같은 등록상품의 모든 옵션에 같은 내용으로 들어 있다';

alter table public.si_purchase_training_snapshots
  add column if not exists order_note text,
  add column if not exists ship_note  text;

comment on column public.si_purchase_training_snapshots.note       is '화면 열: note 의 📌 사입요청';
comment on column public.si_purchase_training_snapshots.order_note is '화면 열: note 의 💌 주문요청';
comment on column public.si_purchase_training_snapshots.ship_note  is '화면 열: note 의 🚀 출고요청';

alter table public.si_outbound_cart_items
  add column if not exists ship_note text;

comment on column public.si_outbound_cart_items.ship_note is '🚀 출고요청 — 카트에 담을 때 사입 화면 값(si_rg_items.ship_note)을 복사한 것';
comment on column public.si_outbound_cart_items.memo      is '📝 창고 메모 — 모바일에서 찾는 사람이 적는다';

-- ── ② 출고박스 ───────────────────────────────────────────────────
create table if not exists public.si_outbound_cart_boxes (
  cart_id    uuid not null references public.si_outbound_carts (id) on delete cascade,
  box_no     integer not null,
  user_id    uuid not null,
  created_at timestamptz not null default now(),
  primary key (cart_id, box_no),
  constraint si_outbound_cart_boxes_no_check check (box_no > 0)
);

comment on table public.si_outbound_cart_boxes is '출고 카트의 박스 (번호 1, 2, 3 …) — stock_management';

create table if not exists public.si_outbound_cart_item_boxes (
  item_id    uuid not null references public.si_outbound_cart_items (id) on delete cascade,
  cart_id    uuid not null,
  box_no     integer not null,
  qty        integer not null,
  user_id    uuid not null,
  updated_at timestamptz not null default now(),
  primary key (item_id, box_no),
  constraint si_outbound_cart_item_boxes_qty_check check (qty > 0),
  -- 담긴 것이 있는 박스는 지울 수 없다 (카트를 지울 때는 줄 · 박스가 함께 지워진다)
  constraint si_outbound_cart_item_boxes_box_fk
    foreign key (cart_id, box_no) references public.si_outbound_cart_boxes (cart_id, box_no)
);

comment on table public.si_outbound_cart_item_boxes is
  '출고 카트 줄 × 박스 수량 — 한 줄의 찾은 수량을 여러 박스에 나눠 담는다 (stock_management)';

create index if not exists si_outbound_cart_item_boxes_cart_idx
  on public.si_outbound_cart_item_boxes (cart_id, box_no);

grant select, insert, update, delete on public.si_outbound_cart_boxes      to anon, authenticated;
grant select, insert, update, delete on public.si_outbound_cart_item_boxes to anon, authenticated;

-- 옛 칼럼(box_no)에 값이 있으면 새 표로 옮긴다 (다시 실행해도 겹치지 않는다)
insert into public.si_outbound_cart_boxes (cart_id, box_no, user_id)
select distinct i.cart_id, i.box_no, i.user_id
  from public.si_outbound_cart_items i
 where i.box_no is not null
on conflict do nothing;

insert into public.si_outbound_cart_item_boxes (item_id, cart_id, box_no, qty, user_id)
select i.id, i.cart_id, i.box_no, i.picked_qty, i.user_id
  from public.si_outbound_cart_items i
 where i.box_no is not null and coalesce(i.picked_qty, 0) > 0
on conflict do nothing;


-- ═══════════════════════════════════════════════════════════════════
-- si_outbound_cart_mark — 줄 처리 (찾음 · 부족 · 없음 · 대기로 되돌리기) + 박스 수량
--
--   p_picked_qty : 찾은 수량 (null = 대기로 되돌림, 0 = 없음, 배정 수량 = 찾음, 그 사이 = 부족)
--   p_box_no     : 지금 담는 박스 (null 이면 늘어난 수량은 미배정으로 둔다). 없는 번호면 박스를 만든다
--   박스 수량 규칙
--     · 대기 · 없음            → 이 줄의 박스 수량을 모두 지운다
--     · 찾은 수량이 줄었다     → 번호가 큰 박스부터 줄인다
--     · 찾은 수량이 늘었다     → 늘어난 만큼 p_box_no 에 더한다 (이미 담은 박스는 그대로)
--   p_expected_alloc : 화면이 본 배정 수량 — 그사이 달라졌으면 SI001
--   돌려주는 값: { "item": 줄, "boxes": [{ "box_no", "qty" }] }
-- ═══════════════════════════════════════════════════════════════════

create or replace function public.si_outbound_cart_mark(
  p_user_id        uuid,
  p_item_id        uuid,
  p_expected_alloc integer,
  p_picked_qty     integer,
  p_box_no         integer,
  p_by             text default null
)
returns jsonb
language plpgsql
set search_path = public
as $fn$
declare
  v_item   public.si_outbound_cart_items%rowtype;
  v_status text;
  v_boxed  integer;
  v_over   integer;
  v_take   integer;
  v_row    record;
begin
  if p_user_id is null or p_item_id is null then
    raise exception '계정 또는 줄 정보가 없습니다';
  end if;

  -- 잠그는 순서는 늘 카트 → 줄 (boxes_set · deduct 와 같다 — 순서가 엇갈리면 교착이 난다).
  -- 카트는 공유 잠금: 같은 카트의 다른 줄 처리는 동시에 되고, 박스 배분 · 차감과는 차례를 지킨다.
  perform 1
     from public.si_outbound_carts c
    where c.id = (select i.cart_id from public.si_outbound_cart_items i
                   where i.id = p_item_id and i.user_id = p_user_id)
      and c.user_id = p_user_id
      for share;

  select * into v_item
    from public.si_outbound_cart_items
   where id = p_item_id and user_id = p_user_id
     for update;
  if not found then
    raise exception using errcode = 'SI001', message = '그사이 지워진 줄입니다 — 목록을 다시 불러와 주세요';
  end if;
  if v_item.deducted_at is not null then
    raise exception using errcode = 'SI001', message = '이미 재고 차감이 끝난 줄입니다';
  end if;
  if p_expected_alloc is null or v_item.alloc_qty <> p_expected_alloc then
    raise exception using errcode = 'SI001', message = '배정 수량이 그사이 바뀌었습니다 — 목록을 다시 불러와 주세요';
  end if;
  if p_picked_qty is not null and (p_picked_qty < 0 or p_picked_qty > v_item.alloc_qty) then
    raise exception '찾은 수량은 0 ~ % 사이여야 합니다', v_item.alloc_qty;
  end if;
  if p_box_no is not null and p_box_no < 1 then
    raise exception '박스 번호는 1 이상이어야 합니다';
  end if;

  -- ── 처리 상태 (si_outbound_cart_items_pick_check 와 같은 규칙) ──
  v_status := case
                when p_picked_qty is null             then null
                when p_picked_qty = v_item.alloc_qty  then 'FOUND'
                when p_picked_qty = 0                 then 'NONE'
                else 'SHORT'
              end;

  update public.si_outbound_cart_items
     set pick_status = v_status,
         picked_qty  = p_picked_qty,
         picked_by   = case when p_picked_qty is null then null else nullif(btrim(coalesce(p_by, '')), '') end,
         picked_at   = case when p_picked_qty is null then null else now() end
   where id = v_item.id;

  -- ── 박스 수량 ──────────────────────────────────────────────────
  if coalesce(p_picked_qty, 0) = 0 then
    delete from public.si_outbound_cart_item_boxes where item_id = v_item.id;
  else
    select coalesce(sum(qty), 0) into v_boxed
      from public.si_outbound_cart_item_boxes
     where item_id = v_item.id;

    if v_boxed > p_picked_qty then
      -- 번호가 큰 박스부터 줄인다
      v_over := v_boxed - p_picked_qty;
      for v_row in
        select box_no, qty
          from public.si_outbound_cart_item_boxes
         where item_id = v_item.id
         order by box_no desc
           for update
      loop
        exit when v_over <= 0;
        v_take := least(v_row.qty, v_over);
        if v_take = v_row.qty then
          delete from public.si_outbound_cart_item_boxes
           where item_id = v_item.id and box_no = v_row.box_no;
        else
          update public.si_outbound_cart_item_boxes
             set qty = qty - v_take, updated_at = now()
           where item_id = v_item.id and box_no = v_row.box_no;
        end if;
        v_over := v_over - v_take;
      end loop;
    elsif v_boxed < p_picked_qty and p_box_no is not null then
      -- 늘어난 만큼 지금 담는 박스에
      insert into public.si_outbound_cart_boxes (cart_id, box_no, user_id)
      values (v_item.cart_id, p_box_no, p_user_id)
      on conflict do nothing;

      insert into public.si_outbound_cart_item_boxes (item_id, cart_id, box_no, qty, user_id)
      values (v_item.id, v_item.cart_id, p_box_no, p_picked_qty - v_boxed, p_user_id)
      on conflict (item_id, box_no)
      do update set qty = public.si_outbound_cart_item_boxes.qty + excluded.qty, updated_at = now();
    end if;
  end if;

  return (
    select jsonb_build_object(
             'item', to_jsonb(i),
             'boxes', coalesce((
               select jsonb_agg(jsonb_build_object('box_no', b.box_no, 'qty', b.qty) order by b.box_no)
                 from public.si_outbound_cart_item_boxes b
                where b.item_id = i.id), '[]'::jsonb))
      from public.si_outbound_cart_items i
     where i.id = v_item.id);
end;
$fn$;

comment on function public.si_outbound_cart_mark(uuid, uuid, integer, integer, integer, text) is
  '출고 카트 줄 처리(찾음 · 부족 · 없음 · 대기) + 박스 수량을 한 트랜잭션으로 (stock_management /mobile)';


-- ═══════════════════════════════════════════════════════════════════
-- si_outbound_cart_boxes_set — 줄들의 박스 배분을 통째로 바꾼다
--
--   p_items = [{ "item_id": "…", "expected_picked_qty": 3,
--                "boxes": [{ "box_no": 1, "qty": 2 }, { "box_no": 2, "qty": 1 }] }, ...]
--     · boxes 는 그 줄의 **새 배분 전체** (적지 않은 박스에서는 빠진다, qty 0 은 무시)
--     · 합 ≤ 찾은 수량 (남는 만큼은 미배정). 없는 번호의 박스는 만든다
--     · expected_picked_qty : 화면이 본 찾은 수량 — 그사이 달라졌으면 SI001
--   전부 되거나 하나도 안 된다.
--   돌려주는 값: { "items": 바꾼 줄 수 }
-- ═══════════════════════════════════════════════════════════════════

create or replace function public.si_outbound_cart_boxes_set(
  p_user_id uuid,
  p_cart_id uuid,
  p_items   jsonb
)
returns jsonb
language plpgsql
set search_path = public
as $fn$
declare
  v_cart     public.si_outbound_carts%rowtype;
  v_item     public.si_outbound_cart_items%rowtype;
  v_entry    jsonb;
  v_box      jsonb;
  v_expected integer;
  v_picked   integer;
  v_no       integer;
  v_qty      integer;
  v_sum      integer;
  v_rows     integer := 0;
begin
  if p_user_id is null or p_cart_id is null then
    raise exception '계정 또는 카트 정보가 없습니다';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '바꿀 줄이 없습니다';
  end if;

  select * into v_cart
    from public.si_outbound_carts
   where id = p_cart_id and user_id = p_user_id
     for update;
  if not found then
    raise exception using errcode = 'SI001', message = '출고 카트를 찾을 수 없습니다 — 그사이 지워졌습니다';
  end if;
  if v_cart.status <> 'OPEN' then
    raise exception using errcode = 'SI001', message = '이미 재고 차감이 끝난 카트입니다 — 박스를 바꿀 수 없습니다';
  end if;

  for v_entry in select value from jsonb_array_elements(p_items) loop
    select * into v_item
      from public.si_outbound_cart_items
     where id = (v_entry->>'item_id')::uuid and cart_id = p_cart_id and user_id = p_user_id
       for update;
    if not found then
      raise exception using errcode = 'SI001', message = '그사이 지워진 줄이 있습니다 — 목록을 다시 불러와 주세요';
    end if;

    v_picked   := coalesce(v_item.picked_qty, 0);
    v_expected := (v_entry->>'expected_picked_qty')::integer;
    if v_expected is null or v_picked <> v_expected then
      raise exception using errcode = 'SI001',
        message = format('%s 의 찾은 수량이 그사이 바뀌었습니다 — 목록을 다시 불러와 주세요', v_item.barcode);
    end if;
    if jsonb_typeof(v_entry->'boxes') is distinct from 'array' then
      raise exception '박스 배분의 모양이 잘못됐습니다';
    end if;

    delete from public.si_outbound_cart_item_boxes where item_id = v_item.id;

    v_sum := 0;
    for v_box in select value from jsonb_array_elements(v_entry->'boxes') loop
      v_no  := (v_box->>'box_no')::integer;
      v_qty := (v_box->>'qty')::integer;
      if v_no is null or v_no < 1 then
        raise exception '박스 번호는 1 이상이어야 합니다';
      end if;
      if v_qty is null or v_qty < 0 then
        raise exception '박스 수량이 잘못됐습니다';
      end if;
      continue when v_qty = 0;

      insert into public.si_outbound_cart_boxes (cart_id, box_no, user_id)
      values (p_cart_id, v_no, p_user_id)
      on conflict do nothing;

      insert into public.si_outbound_cart_item_boxes (item_id, cart_id, box_no, qty, user_id)
      values (v_item.id, p_cart_id, v_no, v_qty, p_user_id)
      on conflict (item_id, box_no)
      do update set qty = public.si_outbound_cart_item_boxes.qty + excluded.qty, updated_at = now();

      v_sum := v_sum + v_qty;
    end loop;

    if v_sum > v_picked then
      raise exception '% 의 박스 수량 합(%)이 찾은 수량(%)보다 많습니다', v_item.barcode, v_sum, v_picked;
    end if;

    v_rows := v_rows + 1;
  end loop;

  return jsonb_build_object('items', v_rows);
end;
$fn$;

comment on function public.si_outbound_cart_boxes_set(uuid, uuid, jsonb) is
  '출고 카트 줄들의 박스 배분을 통째로 바꾼다 — 박스 선택 · 이동 · 나누기 (stock_management)';


-- ═══════════════════════════════════════════════════════════════════
-- si_outbound_cart_box_create / si_outbound_cart_box_delete — 빈 박스 만들기 · 지우기
-- ═══════════════════════════════════════════════════════════════════

create or replace function public.si_outbound_cart_box_create(p_user_id uuid, p_cart_id uuid)
returns integer
language plpgsql
set search_path = public
as $fn$
declare
  v_cart public.si_outbound_carts%rowtype;
  v_no   integer;
begin
  select * into v_cart
    from public.si_outbound_carts
   where id = p_cart_id and user_id = p_user_id
     for update;
  if not found then
    raise exception using errcode = 'SI001', message = '출고 카트를 찾을 수 없습니다 — 그사이 지워졌습니다';
  end if;
  if v_cart.status <> 'OPEN' then
    raise exception using errcode = 'SI001', message = '이미 재고 차감이 끝난 카트입니다 — 박스를 만들 수 없습니다';
  end if;

  select coalesce(max(box_no), 0) + 1 into v_no
    from public.si_outbound_cart_boxes
   where cart_id = p_cart_id;

  insert into public.si_outbound_cart_boxes (cart_id, box_no, user_id)
  values (p_cart_id, v_no, p_user_id);
  return v_no;
end;
$fn$;

create or replace function public.si_outbound_cart_box_delete(p_user_id uuid, p_cart_id uuid, p_box_no integer)
returns void
language plpgsql
set search_path = public
as $fn$
declare
  v_cart public.si_outbound_carts%rowtype;
begin
  select * into v_cart
    from public.si_outbound_carts
   where id = p_cart_id and user_id = p_user_id
     for update;
  if not found then
    raise exception using errcode = 'SI001', message = '출고 카트를 찾을 수 없습니다 — 그사이 지워졌습니다';
  end if;
  if v_cart.status <> 'OPEN' then
    raise exception using errcode = 'SI001', message = '이미 재고 차감이 끝난 카트입니다 — 박스를 지울 수 없습니다';
  end if;
  if exists (select 1 from public.si_outbound_cart_item_boxes where cart_id = p_cart_id and box_no = p_box_no) then
    raise exception '📦% 에 담긴 상품이 있습니다 — 다른 박스로 옮긴 뒤 지워 주세요', p_box_no;
  end if;

  delete from public.si_outbound_cart_boxes where cart_id = p_cart_id and box_no = p_box_no;
end;
$fn$;

grant execute on function public.si_outbound_cart_mark(uuid, uuid, integer, integer, integer, text) to anon, authenticated;
grant execute on function public.si_outbound_cart_boxes_set(uuid, uuid, jsonb) to anon, authenticated;
grant execute on function public.si_outbound_cart_box_create(uuid, uuid) to anon, authenticated;
grant execute on function public.si_outbound_cart_box_delete(uuid, uuid, integer) to anon, authenticated;


-- ═══════════════════════════════════════════════════════════════════
-- si_outbound_cart_add — 출고요청(ship_note)을 줄에 복사하도록 다시 정의
--   p_lines 의 각 줄에 "ship_note" 가 더해졌다. 같은 카트의 같은 (바코드 + 위치) 대기 줄에 합칠 때는
--   글이 다르면 ' / ' 로 이어 붙인다 (같은 글 · 빈 글은 그대로).
--   나머지는 2026-12-22_si_outbound_carts.sql 의 정의와 같다.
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
    select coalesce(sum(i.alloc_qty), 0) into v_reserved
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
         set alloc_qty = alloc_qty + v_qty,
             -- 출고요청: 같은 글 · 빈 글은 그대로, 다른 글이면 이어 붙인다
             ship_note = case
               when nullif(btrim(coalesce(v_line->>'ship_note', '')), '') is null then ship_note
               when coalesce(btrim(ship_note), '') = '' then btrim(v_line->>'ship_note')
               when position(btrim(v_line->>'ship_note') in ship_note) > 0 then ship_note
               else ship_note || ' / ' || btrim(v_line->>'ship_note')
             end
       where id = v_line_id;
    else
      v_seq := v_seq + 1;
      insert into public.si_outbound_cart_items (
        cart_id, user_id, line_seq, barcode, item_name, option_name, img_url,
        vendor_item_id, coupang_shipment_size, location, alloc_qty, ship_note
      ) values (
        v_cart.id, p_user_id, v_seq, v_bc,
        nullif(btrim(coalesce(v_line->>'item_name', '')), ''),
        nullif(btrim(coalesce(v_line->>'option_name', '')), ''),
        nullif(btrim(coalesce(v_line->>'img_url', '')), ''),
        nullif(btrim(coalesce(v_line->>'vendor_item_id', '')), ''),
        nullif(btrim(coalesce(v_line->>'coupang_shipment_size', '')), ''),
        v_loc, v_qty,
        nullif(btrim(coalesce(v_line->>'ship_note', '')), '')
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

notify pgrst, 'reload schema';


-- ═══════════════════════════════════════════════════════════════════
-- ③ 새 코드가 배포된 뒤에 실행 — 옛 칼럼 제거
--    (그 전에 실행하면 배포 전 화면의 [찾음] 저장이 실패한다)
-- ═══════════════════════════════════════════════════════════════════
-- insert into public.si_outbound_cart_boxes (cart_id, box_no, user_id)
-- select distinct i.cart_id, i.box_no, i.user_id from public.si_outbound_cart_items i
--  where i.box_no is not null on conflict do nothing;
-- insert into public.si_outbound_cart_item_boxes (item_id, cart_id, box_no, qty, user_id)
-- select i.id, i.cart_id, i.box_no, i.picked_qty, i.user_id from public.si_outbound_cart_items i
--  where i.box_no is not null and coalesce(i.picked_qty, 0) > 0 on conflict do nothing;
-- alter table public.si_outbound_cart_items drop constraint if exists si_outbound_cart_items_box_check;
-- alter table public.si_outbound_cart_items drop column if exists box_no;
-- notify pgrst, 'reload schema';
