-- ═══════════════════════════════════════════════════════════════════
-- 쿠팡 하루 판매량 — 옵션 × 날짜 (2026-12-30)
--   실행 위치: **메인 DB** (si_* 가 있는 DB). 여러 번 실행해도 된다.
--
--   무엇을 담나
--     쿠팡 윙 › 비즈니스 인사이트 › 판매분석 › [엑셀 다운로드] › '상품별 판매' 를
--     **하루씩** 받은 값. 쿠팡 Open API 에는 이 자료가 없고, 윙 화면도 13개월 전
--     (그 달 1일)까지만 보여 준 뒤 지우므로 받아서 쌓아 둔다.
--
--   꼭 알아야 하는 것 (2026-12-30 아이엠몽 자료로 확인)
--     · 화면의 '판매량' · '매출' · '주문' 은 **취소를 뺀 값**이다. 실제로 팔린 수량은
--       '총 판매수'(gross_qty), 취소는 '총 취소된 상품수'(cancel_qty).
--       예) 2026-12-27: 팔림 403 − 취소 187 = 화면 216.
--     · 취소는 주문한 날이 아니라 **취소한 날**에 빠진다. 그래서 팔린 것 없이 취소만
--       있는 행(net_qty 음수)이 있다. 수요를 볼 때는 gross_qty 를 쓴다.
--     · 엑셀에는 날짜가 없다. 날짜는 '기간별 판매' 엑셀(날짜별 계정 합계)과 합계
--       6칸을 맞춰 정하고, 맞지 않는 파일은 넣지 않는다.
--     · 판매 · 취소가 있는 옵션만 담는다 (하루 2천여 옵션 중 4백 안팎). 조회만 있고
--       안 팔린 옵션의 방문자 · 조회는 행으로 담지 않고 그날 합계(③)에만 들어간다.
--       원본 엑셀은 data/coupang_sales_daily/<계정>/raw/<날짜>.xlsx 에 그대로 둔다.
--
--   넣는 곳
--     scripts/coupang-daily-sales/import.mjs → si_coupang_sales_day_import() (하루 = 한 번, 전부 되거나 안 되거나)
--     칸 이름 · 검사는 scripts/coupang-daily-sales/salesExcel.mjs 와 같아야 한다.
-- ═══════════════════════════════════════════════════════════════════

-- ── ① 받은 날 — 계정 × 날짜 1행 ────────────────────────────────────
--   이 표에 행이 있어야 "그 날짜를 받았다" 이다. ②에 행이 없는 것만으로는
--   '안 팔림' 인지 '안 받음' 인지 알 수 없다.
--   visitors ~ net_revenue : 엑셀 모든 옵션 행의 합 = 쿠팡 '기간별 판매' 의 그날 값 (넣을 때 대조)
--   gross_qty ~ cancel_amount : 엑셀 모든 옵션 행의 합 (= ②의 합, DB 함수가 확인)
--   file_rows   : 엑셀의 옵션 행 수 (값이 전부 0 인 행 포함)
--   stored_rows : ②에 담은 행 수
--   downloaded_at : 엑셀을 받은 시각 — 값은 그 시각의 쿠팡 값이다
create table if not exists si_coupang_sales_days (
  user_id            uuid        not null references si_users (id) on delete cascade,
  sale_date          date        not null,
  visitors           integer     not null check (visitors >= 0),
  view_count         integer     not null check (view_count >= 0),
  cart_count         integer     not null check (cart_count >= 0),
  order_count        integer     not null,
  net_qty            integer     not null,
  net_revenue        bigint      not null,
  gross_qty          integer     not null check (gross_qty >= 0),
  cancel_qty         integer     not null check (cancel_qty >= 0),
  instant_cancel_qty integer     not null check (instant_cancel_qty >= 0),
  gross_revenue      bigint      not null check (gross_revenue >= 0),
  cancel_amount      bigint      not null check (cancel_amount >= 0),
  file_rows          integer     not null check (file_rows > 0),
  stored_rows        integer     not null check (stored_rows >= 0),
  downloaded_at      timestamptz not null,
  imported_at        timestamptz not null default now(),
  primary key (user_id, sale_date),
  constraint si_coupang_sales_days_net_qty_ck     check (net_qty = gross_qty - cancel_qty),
  constraint si_coupang_sales_days_net_revenue_ck check (net_revenue = gross_revenue - cancel_amount),
  constraint si_coupang_sales_days_rows_ck        check (stored_rows <= file_rows)
);

comment on table si_coupang_sales_days is
  '쿠팡 하루 판매 — 받은 날(계정 × 날짜) 1행. 행이 있어야 그 날짜를 받은 것이다. 값은 그날 계정 합계.';

-- ── ② 옵션 — 이름 · 묶음 (판매 행에서 떼어 둔 것) ────────────────────
--   상품관리 · 사입관리에서 지워진 옵션도 지난 판매는 남아야 해서 따로 둔다.
--   option_id 는 쿠팡 옵션 ID (si_coupang_items.option_id · si_rg_items.vendor_item_id 와 같은 값 · 같은 text).
--   channel   : 'RG' 로켓그로스 · 'MP' 판매자배송 (si_coupang_items.channel 과 같은 값)
--   option_name : 엑셀 '옵션명' 그대로 ("상품명, 옵션1, 옵션2" 꼴)
--   names_as_of : 이름 · 분류를 가져온 판매 날짜 — 더 최근 날짜의 엑셀이 들어올 때만 바꾼다
create table if not exists si_coupang_sales_options (
  user_id           uuid        not null references si_users (id) on delete cascade,
  option_id         text        not null check (option_id ~ '^[0-9]+$'),
  seller_product_id text        not null check (seller_product_id ~ '^[0-9]+$'),
  channel           text        not null check (channel in ('RG', 'MP')),
  item_name         text        not null,
  option_name       text        not null,
  category          text        not null,
  names_as_of       date        not null,
  updated_at        timestamptz not null default now(),
  primary key (user_id, option_id)
);

comment on table si_coupang_sales_options is
  '쿠팡 하루 판매 — 옵션의 이름 · 등록상품 · 판매방식. 판매 행(si_coupang_sales_daily)이 가리킨다.';

-- 등록상품 단위로 합칠 때
create index if not exists si_coupang_sales_options_product_idx
  on si_coupang_sales_options (user_id, seller_product_id);

-- ── ③ 하루 × 옵션 — 판매 · 취소가 있는 옵션만 ────────────────────────
--   gross_qty   총 판매수 (그날 팔린 수량)          gross_revenue 총 매출
--   cancel_qty  총 취소된 상품수 (양수로 담는다)     cancel_amount 총 취소 금액 (양수)
--   instant_cancel_qty 즉시 취소된 상품수 (cancel_qty 안에 들어 있다)
--   net_qty     판매량 = gross − cancel (음수 가능)  net_revenue   매출
--   order_count 주문 (취소를 뺀 값 — 음수 가능)
--   visitors · view_count · cart_count  그 옵션의 그날 방문자 · 조회 · 장바구니
--   item_winner_rate 아이템위너 비율 0~100 (소수 첫째 자리)
create table if not exists si_coupang_sales_daily (
  user_id            uuid         not null,
  sale_date          date         not null,
  option_id          text         not null,
  gross_qty          integer      not null check (gross_qty >= 0),
  cancel_qty         integer      not null check (cancel_qty >= 0),
  instant_cancel_qty integer      not null check (instant_cancel_qty >= 0),
  net_qty            integer      not null,
  gross_revenue      bigint       not null check (gross_revenue >= 0),
  cancel_amount      bigint       not null check (cancel_amount >= 0),
  net_revenue        bigint       not null,
  order_count        integer      not null,
  visitors           integer      not null check (visitors >= 0),
  view_count         integer      not null check (view_count >= 0),
  cart_count         integer      not null check (cart_count >= 0),
  item_winner_rate   numeric(4,1) not null check (item_winner_rate between 0 and 100),
  primary key (user_id, sale_date, option_id),
  constraint si_coupang_sales_daily_day_fk
    foreign key (user_id, sale_date) references si_coupang_sales_days (user_id, sale_date) on delete cascade,
  constraint si_coupang_sales_daily_option_fk
    foreign key (user_id, option_id) references si_coupang_sales_options (user_id, option_id),
  constraint si_coupang_sales_daily_activity_ck    check (gross_qty <> 0 or cancel_qty <> 0),
  constraint si_coupang_sales_daily_instant_ck     check (instant_cancel_qty <= cancel_qty),
  constraint si_coupang_sales_daily_net_qty_ck     check (net_qty = gross_qty - cancel_qty),
  constraint si_coupang_sales_daily_net_revenue_ck check (net_revenue = gross_revenue - cancel_amount)
);

comment on table si_coupang_sales_daily is
  '쿠팡 하루 판매 — 옵션 × 날짜. 판매 · 취소가 있는 옵션만. 수요는 gross_qty(총 판매수), 화면 판매량은 net_qty.';

-- 한 옵션의 기간 판매 (날짜 범위) — 기본 키는 (계정, 날짜, 옵션) 순이라 따로 둔다
create index if not exists si_coupang_sales_daily_option_idx
  on si_coupang_sales_daily (user_id, option_id, sale_date);

-- ── ④ 접근 — 브라우저 키로는 닿지 못하게 (서버의 비밀 키만 통과) ──────
alter table si_coupang_sales_days    enable row level security;
alter table si_coupang_sales_options enable row level security;
alter table si_coupang_sales_daily   enable row level security;

-- ── ⑤ 하루치 넣기 — 전부 되거나 하나도 안 되거나 ─────────────────────
--   p_day  : ①의 칸 (visitors … cancel_amount, file_rows, stored_rows, downloaded_at)
--   p_rows : ③의 칸 + 옵션 정보(seller_product_id · channel · item_name · option_name · category)
--   같은 날짜를 다시 넣으면 그 날짜를 통째로 바꾼다 (쿠팡 값이 바뀌어 다시 받았을 때).
--   담은 행의 합이 p_day 와 다르면 전체를 취소한다 — 빠진 행이 있다는 뜻이다.
--   같은 계정은 한 번에 하나씩만 돈다 (pg_advisory_xact_lock).
create or replace function si_coupang_sales_day_import(
  p_user_id   uuid,
  p_sale_date date,
  p_day       jsonb,
  p_rows      jsonb
)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
  v_sum   record;
  v_day   si_coupang_sales_days%rowtype;
begin
  if p_user_id is null or p_sale_date is null then
    raise exception '계정 또는 날짜가 없습니다';
  end if;
  if p_day is null or jsonb_typeof(p_day) <> 'object' then
    raise exception '그날 합계가 없습니다';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception '옵션 행 목록이 없습니다';
  end if;

  perform pg_advisory_xact_lock(hashtext('si_coupang_sales_day_import'), hashtext(p_user_id::text));

  -- 그 날짜의 옛 값을 지운다 (③은 ①을 따라 지워진다)
  delete from si_coupang_sales_days
   where user_id = p_user_id and sale_date = p_sale_date;

  insert into si_coupang_sales_days (
    user_id, sale_date, visitors, view_count, cart_count, order_count, net_qty, net_revenue,
    gross_qty, cancel_qty, instant_cancel_qty, gross_revenue, cancel_amount,
    file_rows, stored_rows, downloaded_at
  )
  select p_user_id, p_sale_date, d.visitors, d.view_count, d.cart_count, d.order_count, d.net_qty, d.net_revenue,
         d.gross_qty, d.cancel_qty, d.instant_cancel_qty, d.gross_revenue, d.cancel_amount,
         d.file_rows, d.stored_rows, d.downloaded_at
    from jsonb_to_record(p_day) as d(
      visitors integer, view_count integer, cart_count integer, order_count integer,
      net_qty integer, net_revenue bigint,
      gross_qty integer, cancel_qty integer, instant_cancel_qty integer,
      gross_revenue bigint, cancel_amount bigint,
      file_rows integer, stored_rows integer, downloaded_at timestamptz
    )
  returning * into v_day;

  -- 옵션 정보 — 이름은 더 최근 날짜의 엑셀일 때만 바꾼다
  insert into si_coupang_sales_options as o (
    user_id, option_id, seller_product_id, channel, item_name, option_name, category, names_as_of
  )
  select p_user_id, r.option_id, r.seller_product_id, r.channel, r.item_name, r.option_name, r.category, p_sale_date
    from jsonb_to_recordset(p_rows) as r(
      option_id text, seller_product_id text, channel text,
      item_name text, option_name text, category text
    )
  on conflict (user_id, option_id) do update
     set seller_product_id = excluded.seller_product_id,
         channel           = excluded.channel,
         item_name         = excluded.item_name,
         option_name       = excluded.option_name,
         category          = excluded.category,
         names_as_of       = excluded.names_as_of,
         updated_at        = now()
   where excluded.names_as_of >= o.names_as_of
     and (o.seller_product_id, o.channel, o.item_name, o.option_name, o.category, o.names_as_of)
         is distinct from
         (excluded.seller_product_id, excluded.channel, excluded.item_name, excluded.option_name, excluded.category, excluded.names_as_of);

  insert into si_coupang_sales_daily (
    user_id, sale_date, option_id,
    gross_qty, cancel_qty, instant_cancel_qty, net_qty,
    gross_revenue, cancel_amount, net_revenue,
    order_count, visitors, view_count, cart_count, item_winner_rate
  )
  select p_user_id, p_sale_date, r.option_id,
         r.gross_qty, r.cancel_qty, r.instant_cancel_qty, r.net_qty,
         r.gross_revenue, r.cancel_amount, r.net_revenue,
         r.order_count, r.visitors, r.view_count, r.cart_count, r.item_winner_rate
    from jsonb_to_recordset(p_rows) as r(
      option_id text,
      gross_qty integer, cancel_qty integer, instant_cancel_qty integer, net_qty integer,
      gross_revenue bigint, cancel_amount bigint, net_revenue bigint,
      order_count integer, visitors integer, view_count integer, cart_count integer,
      item_winner_rate numeric
    );
  get diagnostics v_count = row_count;

  if v_count <> v_day.stored_rows then
    raise exception '% 담은 행 수가 다릅니다 (보낸 % · 합계의 %)', p_sale_date, v_count, v_day.stored_rows;
  end if;

  -- 검산 — 판매 · 취소는 담은 행에 전부 들어 있어야 한다
  select coalesce(sum(gross_qty), 0)          as gross_qty,
         coalesce(sum(cancel_qty), 0)         as cancel_qty,
         coalesce(sum(instant_cancel_qty), 0) as instant_cancel_qty,
         coalesce(sum(net_qty), 0)            as net_qty,
         coalesce(sum(gross_revenue), 0)      as gross_revenue,
         coalesce(sum(cancel_amount), 0)      as cancel_amount,
         coalesce(sum(net_revenue), 0)        as net_revenue,
         coalesce(sum(order_count), 0)        as order_count
    into v_sum
    from si_coupang_sales_daily
   where user_id = p_user_id and sale_date = p_sale_date;

  if (v_sum.gross_qty, v_sum.cancel_qty, v_sum.instant_cancel_qty, v_sum.net_qty,
      v_sum.gross_revenue, v_sum.cancel_amount, v_sum.net_revenue, v_sum.order_count)
     is distinct from
     (v_day.gross_qty::numeric, v_day.cancel_qty::numeric, v_day.instant_cancel_qty::numeric, v_day.net_qty::numeric,
      v_day.gross_revenue::numeric, v_day.cancel_amount::numeric, v_day.net_revenue::numeric, v_day.order_count::numeric) then
    raise exception '% 담은 행의 합이 그날 합계와 다릅니다', p_sale_date;
  end if;

  return v_count;
end;
$$;

-- 서버의 비밀 키로만 부른다
revoke execute on function si_coupang_sales_day_import(uuid, date, jsonb, jsonb) from public, anon, authenticated;
grant  execute on function si_coupang_sales_day_import(uuid, date, jsonb, jsonb) to service_role;
