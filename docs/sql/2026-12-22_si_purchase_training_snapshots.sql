-- ═══════════════════════════════════════════════════════════════════
-- 사입 학습용 스냅샷 (/purchase-management — [처리] › 주문 › 장바구니)  2026-12-22
--
--   [장바구니] 로 주문 DB(ft_cart_items)에 보내기 **직전**에, 그 순간 사입 화면에
--   보이던 값을 그대로 남긴다 — 나중에 "이런 숫자일 때 몇 개를 주문했다" 를 학습에 쓴다.
--
--   한 번의 전송 = snapshot_id 하나. 담는 상품(등록상품 ID)의 **모든 옵션**을 저장한다:
--     · is_ordered = true  : 장바구니에 담은 행 (입력 수량 1 이상)
--     · is_ordered = false : 같은 상품의 담지 않은 옵션 ("왜 이 옵션은 안 샀는가")
--
--   순서 (앱 services/purchaseSnapshotService.ts)
--     ① 스냅샷 저장 (cart_sent = false) — 실패하면 장바구니 전송을 하지 않는다
--     ② 장바구니 전송
--     ③ 성공 → cart_sent = true · cart_id · cart_name 기록 / 실패 → 그 snapshot_id 행 삭제
--   ③ 의 뒷정리까지 실패하면 cart_sent = false 인 행이 남는다 — 학습에는 cart_sent = true 만 쓴다.
--
--   칼럼 = 화면의 열 그대로 (열 이름은 comment 참고) + 계정명 · 장바구니명 · 식별값.
--   실행: Supabase SQL 편집기에서 이 파일 전체를 한 번 실행한다 (다시 실행해도 된다).
-- ═══════════════════════════════════════════════════════════════════

create table if not exists public.si_purchase_training_snapshots (
  id                     uuid primary key default gen_random_uuid(),
  created_at             timestamptz not null default now(),

  -- ── 묶음 · 계정 · 장바구니 ──────────────────────────────────────
  snapshot_id            uuid not null,
  user_id                uuid not null,
  username               text,
  cart_id                uuid,
  cart_name              text,
  cart_sent              boolean not null default false,
  is_ordered             boolean not null,

  -- ── 행 식별 ────────────────────────────────────────────────────
  rg_item_id             uuid,
  seller_product_id      text,
  seller_product_item_id text,
  vendor_item_id         text,
  barcode                text,
  item_status            text,

  -- ── 화면의 열 ──────────────────────────────────────────────────
  seller_product_name    text,
  option_name            text,
  is_item_winner         boolean,
  sale_price             numeric,
  input_qty              integer,
  cart_qty               integer,
  order_qty              integer,
  c_in                   integer,
  c_stock                integer,
  warehouse_qty          integer,
  personal_qty           integer,
  period_qty             integer,
  period_seller_qty      integer,
  period_rocket_qty      integer,
  d7                     integer,
  d30                    integer,
  recommend_qty          integer,
  v1                     integer,
  v2                     integer,
  v3                     integer,
  v4                     integer,
  v5                     integer,
  v1_date                text,
  v2_date                text,
  v3_date                text,
  v4_date                text,
  v5_date                text,
  storage_fee            numeric,
  return_qty             integer,
  ship_qty               integer,
  out_qty                integer,
  note                   text
);

comment on table public.si_purchase_training_snapshots is
  '사입 학습용 스냅샷 — [장바구니] 전송 직전의 사입 화면 값 (stock_management /purchase-management)';

comment on column public.si_purchase_training_snapshots.snapshot_id   is '한 번의 장바구니 전송 묶음';
comment on column public.si_purchase_training_snapshots.username      is '계정명 (si_users.username)';
comment on column public.si_purchase_training_snapshots.cart_id       is '주문 DB ft_carts.id — 전송 성공 후 기록';
comment on column public.si_purchase_training_snapshots.cart_name     is '장바구니명';
comment on column public.si_purchase_training_snapshots.cart_sent     is '장바구니 전송까지 끝났는가 (학습에는 true 만)';
comment on column public.si_purchase_training_snapshots.is_ordered    is '이 행을 장바구니에 담았는가 (입력 수량 1 이상)';
comment on column public.si_purchase_training_snapshots.rg_item_id    is 'si_rg_items.id';
comment on column public.si_purchase_training_snapshots.vendor_item_id is '옵션 ID';
comment on column public.si_purchase_training_snapshots.item_status   is '상품 상태 (NOT_AVAILABLE = 비활성)';
comment on column public.si_purchase_training_snapshots.seller_product_name is '화면 열: 상품정보 (상품명)';
comment on column public.si_purchase_training_snapshots.option_name   is '화면 열: 상품정보 (옵션명)';
comment on column public.si_purchase_training_snapshots.is_item_winner is '화면 열: 상품정보의 빨간 점 — false 면 아이템위너 아님, 재고 SKU 자료가 없으면 null';
comment on column public.si_purchase_training_snapshots.sale_price    is '판매가 (상세 패널 값)';
comment on column public.si_purchase_training_snapshots.input_qty     is '화면 열: 입력 (이번에 주문한 수량)';
comment on column public.si_purchase_training_snapshots.cart_qty      is '화면 열: 🛒';
comment on column public.si_purchase_training_snapshots.order_qty     is '화면 열: 주문';
comment on column public.si_purchase_training_snapshots.c_in          is '화면 열: C.in (쿠팡 입고 예정)';
comment on column public.si_purchase_training_snapshots.c_stock       is '화면 열: C.재고 (쿠팡 판매가능 재고)';
comment on column public.si_purchase_training_snapshots.warehouse_qty is '화면 열: 창고 (si_stocks 바코드 합)';
comment on column public.si_purchase_training_snapshots.personal_qty  is '화면 열: 개인 (개인주문 출고 예정)';
comment on column public.si_purchase_training_snapshots.period_qty    is '화면 열: 기간 (판매자 + 로켓)';
comment on column public.si_purchase_training_snapshots.period_seller_qty is '기간 판매량 중 판매자배송';
comment on column public.si_purchase_training_snapshots.period_rocket_qty is '기간 판매량 중 로켓그로스';
comment on column public.si_purchase_training_snapshots.d7            is '화면 열: 7d';
comment on column public.si_purchase_training_snapshots.d30           is '화면 열: 30d';
comment on column public.si_purchase_training_snapshots.recommend_qty is '화면 열: 추천';
comment on column public.si_purchase_training_snapshots.v1            is '화면 열: V1 (조회수 — 가장 오래된 날짜, 상품 단위 값)';
comment on column public.si_purchase_training_snapshots.v5            is '화면 열: V5 (조회수 — 가장 최근 날짜, 상품 단위 값)';
comment on column public.si_purchase_training_snapshots.v1_date       is 'V1 의 날짜 (v2_date ~ v5_date 도 같다)';
comment on column public.si_purchase_training_snapshots.storage_fee   is '화면 열: 보관료';
comment on column public.si_purchase_training_snapshots.return_qty    is '화면 열: 반품';
comment on column public.si_purchase_training_snapshots.ship_qty      is '화면 열: 출고 (si_rg_items.in_qty)';
comment on column public.si_purchase_training_snapshots.out_qty       is '화면 열: 반출';
comment on column public.si_purchase_training_snapshots.note          is '화면 열: note';

create index if not exists si_purchase_training_snapshots_snapshot_idx
  on public.si_purchase_training_snapshots (snapshot_id);
create index if not exists si_purchase_training_snapshots_user_idx
  on public.si_purchase_training_snapshots (user_id, created_at desc);

-- 앱은 anon 키로 읽고 쓴다 (다른 si_ 표와 같은 방식 — RLS 없음)
grant select, insert, update, delete on public.si_purchase_training_snapshots to anon, authenticated;

notify pgrst, 'reload schema';
