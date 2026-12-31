-- ═══════════════════════════════════════════════════════════════════
-- 쿠팡 하루 판매량 — 화면 조회용 함수 (2026-12-31)
--   실행 위치: **메인 DB** (si_* 가 있는 DB). 여러 번 실행해도 된다.
--   먼저 있어야 하는 것: docs/sql/2026-12-30_si_coupang_sales_daily.sql (표 3개)
--
--   쓰는 곳: 쿠팡관리 › 판매데이터 (/sales-data) — services/salesDataService.ts
--     ⓪ si_coupang_sales_options.seller_product_name (등록상품명) + 채우는 함수
--     ① si_coupang_sales_list   기간 안의 판매를 상품별 · 옵션별로 합쳐 한 페이지
--     ② si_coupang_sales_series 상품 · 옵션 하나의 날짜별 값
--
--   왜 함수인가
--     한 계정의 판매 행이 1년에 15만 행이다. 화면이 1000행씩 받아서 더하면 요청이
--     150번을 넘는다 → DB 가 더해서 결과만 준다. 둘 다 jsonb 하나를 돌려주므로
--     PostgREST 의 1000행 한계와 무관하다.
--
--   되돌리기
--     drop function if exists si_coupang_sales_list(uuid, date, date, text, text, text, text, text, integer, integer, text);
--     drop function if exists si_coupang_sales_series(uuid, date, date, text, text, text);
--     drop function if exists si_coupang_sales_fill_seller_names(uuid);
--     alter table si_coupang_sales_options drop column if exists seller_product_name;
--     (①②는 읽기만 하는 함수라 지워도 데이터는 그대로다. ⓪의 칸은 다시 채울 수 있는 값이다)
-- ═══════════════════════════════════════════════════════════════════

-- ── ⓪ 등록상품명 — 판매 옵션 표에 적어 둔다 ─────────────────────────
--   쿠팡 엑셀의 '상품명' 은 노출상품명이다. 화면은 등록상품명(상품관리 · 사입관리에서 쓰는 이름)으로
--   보여 주고 검색한다. 조회할 때마다 상품관리 표(si_coupang_items — 행이 굵다)를 훑으면 캐시가
--   식었을 때 19초가 걸려(2026-12-31 실측) 옵션 표에 적어 두고 읽는다. 상품관리에서 지워진 상품도
--   지난 판매의 이름은 남는다.
--     null = 찾지 못함 → 화면은 노출상품명(item_name)으로 대신 보여 준다.
--   채우기: si_coupang_sales_fill_seller_names(계정) — 등록상품 ID 로 ① 상품관리 item_name
--     ② 없으면 사입관리 seller_product_name. 원본에 이름이 있을 때만 쓰고(지우지 않는다), 다른 값만 고친다.
--     scripts/coupang-daily-sales/import.mjs 가 넣기를 마칠 때마다 부른다. 그사이 상품관리에서 이름을
--     고쳤거나 새로 받은 상품은 다음에 넣을 때(또는 이 함수를 직접 부를 때) 반영된다.
alter table si_coupang_sales_options add column if not exists seller_product_name text;

comment on column si_coupang_sales_options.seller_product_name is
  '등록상품명 (상품관리 si_coupang_items.item_name → 사입관리 si_rg_items.seller_product_name 에서 등록상품 ID 로 가져온 값). null = 찾지 못함 — 화면은 노출상품명(item_name)으로 대신 보여 준다.';

create or replace function si_coupang_sales_fill_seller_names(p_user_id uuid)
returns integer
language plpgsql
set search_path = public
set statement_timeout = '120s'
as $$
declare
  v_count integer;
begin
  if p_user_id is null then
    raise exception '계정이 없습니다';
  end if;

  -- 하루치 넣기와 같은 잠금 — 넣는 도중에 끼어들지 않는다
  perform pg_advisory_xact_lock(hashtext('si_coupang_sales_day_import'), hashtext(p_user_id::text));

  with prods as (
    select distinct o.seller_product_id
      from si_coupang_sales_options o
     where o.user_id = p_user_id
  ),
  rg as (
    select r.seller_product_id, min(btrim(r.seller_product_name)) as name
      from si_rg_items r
     where r.user_id = p_user_id
       and btrim(coalesce(r.seller_product_name, '')) <> ''
     group by r.seller_product_id
  ),
  src as (
    -- 상품관리는 상품마다 (계정, 등록상품 ID) 인덱스로 한 번씩만 읽는다 (표 전체를 훑지 않는다)
    select p.seller_product_id,
           coalesce(
             (select btrim(ci.item_name)
                from si_coupang_items ci
               where ci.user_id = p_user_id
                 and ci.item_id = p.seller_product_id
                 and btrim(coalesce(ci.item_name, '')) <> ''
               order by ci.option_id
               limit 1),
             rg.name
           ) as name
      from prods p
      left join rg on rg.seller_product_id = p.seller_product_id
  )
  update si_coupang_sales_options o
     set seller_product_name = s.name,
         updated_at = now()
    from src s
   where o.user_id = p_user_id
     and o.seller_product_id = s.seller_product_id
     and s.name is not null
     and o.seller_product_name is distinct from s.name;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function si_coupang_sales_fill_seller_names(uuid) from public, anon, authenticated;
grant  execute on function si_coupang_sales_fill_seller_names(uuid) to service_role;

-- ── ① 목록 — 기간 합계 (상품별 · 옵션별) ────────────────────────────
--   p_group   : 'product' 등록상품별 · 'option' 옵션별
--   p_channel : 'all' · 'RG' 로켓그로스 · 'MP' 판매자배송 — 그 판매방식의 옵션만 더한다
--   p_search  : 빈칸으로 나눈 낱말이 등록상품명 + 옵션명("노출상품명, 옵션1, 옵션2")에 **모두** 들어 있거나,
--               옵션 ID · 등록상품 ID 와 똑같은 옵션. 대소문자 무시.
--               상품별일 때는 맞는 옵션이 하나라도 있는 상품의 **옵션 전체**를 더한다
--               (사입관리 [상품기준] 과 같은 생각 — 아래 ②가 같은 범위를 더한다).
--   p_product_id : 비어 있지 않으면 그 등록상품의 옵션만 본다 (상세 창의 '옵션별 판매' — 검색어와 따로)
--   p_sort    : 아래 v_sorts 중 하나, p_sort_dir : 'asc' · 'desc'. 같은 값이면 ID 순.
--   돌려주는 값
--     total         조건에 맞는 상품(옵션) 수 — 기간 안에 판매 · 취소가 있는 것만
--     totals        조건에 맞는 전체의 합 (페이지와 무관)
--     received_days 기간 안에서 자료를 받은 날 수 (si_coupang_sales_days)
--     rows          한 페이지
create or replace function si_coupang_sales_list(
  p_user_id  uuid,
  p_from     date,
  p_to       date,
  p_group    text    default 'product',
  p_channel  text    default 'all',
  p_search   text    default '',
  p_sort     text    default 'gross_qty',
  p_sort_dir text    default 'desc',
  p_limit    integer default 100,
  p_offset   integer default 0,
  p_product_id text  default ''
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_sorts    constant text[] := array[
    'gross_qty', 'cancel_qty', 'net_qty', 'gross_revenue', 'net_revenue',
    'order_count', 'visitors', 'view_count', 'cart_count'
  ];
  v_search   text := btrim(coalesce(p_search, ''));
  v_patterns text[];
  v_result   jsonb;
begin
  if p_user_id is null or p_from is null or p_to is null then
    raise exception '계정 또는 기간이 없습니다';
  end if;
  if p_from > p_to then
    raise exception '시작일이 종료일보다 늦습니다';
  end if;
  if p_group not in ('product', 'option') then
    raise exception '묶는 기준이 이상합니다: %', p_group;
  end if;
  if p_channel not in ('all', 'RG', 'MP') then
    raise exception '판매방식이 이상합니다: %', p_channel;
  end if;
  if not (p_sort = any (v_sorts)) or p_sort_dir not in ('asc', 'desc') then
    raise exception '정렬 기준이 이상합니다: % %', p_sort, p_sort_dir;
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 500 or p_offset is null or p_offset < 0 then
    raise exception '페이지 범위가 이상합니다';
  end if;

  -- 낱말마다 '%낱말%' — 검색어의 % · _ · \ 는 글자 그대로 찾는다
  if v_search <> '' then
    select array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%')
      into v_patterns
      from unnest(regexp_split_to_array(v_search, '\s+')) as w
     where w <> '';
  end if;

  with matched as (
    select o.option_id, o.seller_product_id
      from si_coupang_sales_options o
     where o.user_id = p_user_id
       and (p_channel = 'all' or o.channel = p_channel)
       and (coalesce(p_product_id, '') = '' or o.seller_product_id = p_product_id)
       and (v_patterns is null
            or o.option_id = v_search
            or o.seller_product_id = v_search
            or (coalesce(o.seller_product_name, '') || ' ' || o.option_name) ilike all (v_patterns))
  ),
  opts as (
    select o.option_id, o.seller_product_id, o.channel, o.item_name, o.option_name, o.names_as_of, o.seller_product_name
      from si_coupang_sales_options o
     where o.user_id = p_user_id
       and (p_channel = 'all' or o.channel = p_channel)
       and case
             when p_group = 'product'
               then o.seller_product_id in (select m.seller_product_id from matched m)
             else o.option_id in (select m.option_id from matched m)
           end
  ),
  per_option as (
    select d.option_id,
           sum(d.gross_qty)::bigint          as gross_qty,
           sum(d.cancel_qty)::bigint         as cancel_qty,
           sum(d.instant_cancel_qty)::bigint as instant_cancel_qty,
           sum(d.net_qty)::bigint            as net_qty,
           sum(d.gross_revenue)::bigint      as gross_revenue,
           sum(d.cancel_amount)::bigint      as cancel_amount,
           sum(d.net_revenue)::bigint        as net_revenue,
           sum(d.order_count)::bigint        as order_count,
           sum(d.visitors)::bigint           as visitors,
           sum(d.view_count)::bigint         as view_count,
           sum(d.cart_count)::bigint         as cart_count
      from si_coupang_sales_daily d
     where d.user_id = p_user_id
       and d.sale_date between p_from and p_to
       and d.option_id in (select o.option_id from opts o)
     group by d.option_id
  ),
  grouped as (
    select case when p_group = 'product' then o.seller_product_id else o.option_id end as key,
           min(o.seller_product_id)                                                    as seller_product_id,
           -- 이름은 가장 최근 엑셀의 것 (같은 상품이라도 옵션마다 받은 날짜가 다르다)
           (array_agg(o.item_name   order by o.names_as_of desc, o.option_id))[1]      as item_name,
           (array_agg(o.option_name order by o.names_as_of desc, o.option_id))[1]      as option_name,
           -- 등록상품명 — 같은 상품이면 같은 값이다 (없는 옵션이 섞이면 있는 값을 쓴다)
           min(o.seller_product_name)                                                  as seller_product_name,
           case when count(distinct o.channel) > 1 then 'BOTH' else min(o.channel) end as channel,
           count(*)::integer                 as option_count,
           sum(s.gross_qty)::bigint          as gross_qty,
           sum(s.cancel_qty)::bigint         as cancel_qty,
           sum(s.instant_cancel_qty)::bigint as instant_cancel_qty,
           sum(s.net_qty)::bigint            as net_qty,
           sum(s.gross_revenue)::bigint      as gross_revenue,
           sum(s.cancel_amount)::bigint      as cancel_amount,
           sum(s.net_revenue)::bigint        as net_revenue,
           sum(s.order_count)::bigint        as order_count,
           sum(s.visitors)::bigint           as visitors,
           sum(s.view_count)::bigint         as view_count,
           sum(s.cart_count)::bigint         as cart_count
      from per_option s
      join opts o on o.option_id = s.option_id
     group by 1
  ),
  page as (
    select g.*
      from grouped g
     order by (case p_sort
                 when 'gross_qty'     then g.gross_qty
                 when 'cancel_qty'    then g.cancel_qty
                 when 'net_qty'       then g.net_qty
                 when 'gross_revenue' then g.gross_revenue
                 when 'net_revenue'   then g.net_revenue
                 when 'order_count'   then g.order_count
                 when 'visitors'      then g.visitors
                 when 'view_count'    then g.view_count
                 when 'cart_count'    then g.cart_count
               end) * (case when p_sort_dir = 'asc' then 1 else -1 end),
              g.key
     limit p_limit offset p_offset
  )
  select jsonb_build_object(
           'total', (select count(*) from grouped),
           'totals', (
             select jsonb_build_object(
                      'option_count',  coalesce(sum(g.option_count), 0),
                      'gross_qty',     coalesce(sum(g.gross_qty), 0),
                      'cancel_qty',    coalesce(sum(g.cancel_qty), 0),
                      'net_qty',       coalesce(sum(g.net_qty), 0),
                      'gross_revenue', coalesce(sum(g.gross_revenue), 0),
                      'cancel_amount', coalesce(sum(g.cancel_amount), 0),
                      'net_revenue',   coalesce(sum(g.net_revenue), 0),
                      'order_count',   coalesce(sum(g.order_count), 0)
                    )
               from grouped g
           ),
           'received_days', (
             select count(*)
               from si_coupang_sales_days dy
              where dy.user_id = p_user_id and dy.sale_date between p_from and p_to
           ),
           'rows', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'key',                p.key,
                      'seller_product_id',  p.seller_product_id,
                      'item_name',          p.item_name,
                      'seller_product_name', p.seller_product_name,
                      'option_name',        case when p_group = 'option' then p.option_name end,
                      'channel',            p.channel,
                      'option_count',       p.option_count,
                      'gross_qty',          p.gross_qty,
                      'cancel_qty',         p.cancel_qty,
                      'instant_cancel_qty', p.instant_cancel_qty,
                      'net_qty',            p.net_qty,
                      'gross_revenue',      p.gross_revenue,
                      'cancel_amount',      p.cancel_amount,
                      'net_revenue',        p.net_revenue,
                      'order_count',        p.order_count,
                      'visitors',           p.visitors,
                      'view_count',         p.view_count,
                      'cart_count',         p.cart_count
                    )
                    order by (case p_sort
                                when 'gross_qty'     then p.gross_qty
                                when 'cancel_qty'    then p.cancel_qty
                                when 'net_qty'       then p.net_qty
                                when 'gross_revenue' then p.gross_revenue
                                when 'net_revenue'   then p.net_revenue
                                when 'order_count'   then p.order_count
                                when 'visitors'      then p.visitors
                                when 'view_count'    then p.view_count
                                when 'cart_count'    then p.cart_count
                              end) * (case when p_sort_dir = 'asc' then 1 else -1 end),
                             p.key)
               from page p
           ), '[]'::jsonb)
         )
    into v_result;

  return v_result;
end;
$$;

-- ── ② 날짜별 값 — 상품 · 옵션 하나 ──────────────────────────────────
--   p_group : 'product' 면 p_id = 등록상품 ID (그 상품의 옵션을 모두 더한다) · 'option' 이면 옵션 ID
--   p_channel : ①과 같은 값을 넘긴다 — 상품별 목록의 한 줄과 같은 범위를 더하도록
--   자료를 받은 날(si_coupang_sales_days)마다 1행 — 판매가 없던 날은 0 으로 나오고,
--   아직 받지 않은 날은 행이 없다 ('안 팔림' 과 '안 받음' 을 가르기 위해서다).
create or replace function si_coupang_sales_series(
  p_user_id uuid,
  p_from    date,
  p_to      date,
  p_group   text,
  p_id      text,
  p_channel text default 'all'
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_result jsonb;
begin
  if p_user_id is null or p_from is null or p_to is null or coalesce(p_id, '') = '' then
    raise exception '계정 · 기간 · 대상이 없습니다';
  end if;
  if p_from > p_to then
    raise exception '시작일이 종료일보다 늦습니다';
  end if;
  if p_group not in ('product', 'option') then
    raise exception '묶는 기준이 이상합니다: %', p_group;
  end if;
  if p_channel not in ('all', 'RG', 'MP') then
    raise exception '판매방식이 이상합니다: %', p_channel;
  end if;

  with ids as (
    select o.option_id
      from si_coupang_sales_options o
     where o.user_id = p_user_id
       and (p_channel = 'all' or o.channel = p_channel)
       and case when p_group = 'product' then o.seller_product_id = p_id else o.option_id = p_id end
  ),
  sales as (
    select d.sale_date,
           sum(d.gross_qty)::bigint     as gross_qty,
           sum(d.cancel_qty)::bigint    as cancel_qty,
           sum(d.net_qty)::bigint       as net_qty,
           sum(d.gross_revenue)::bigint as gross_revenue,
           sum(d.net_revenue)::bigint   as net_revenue,
           sum(d.visitors)::bigint      as visitors,
           sum(d.view_count)::bigint    as view_count,
           sum(d.cart_count)::bigint    as cart_count
      from si_coupang_sales_daily d
     where d.user_id = p_user_id
       and d.option_id in (select i.option_id from ids i)
       and d.sale_date between p_from and p_to
     group by d.sale_date
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'date',          dy.sale_date,
           'gross_qty',     coalesce(s.gross_qty, 0),
           'cancel_qty',    coalesce(s.cancel_qty, 0),
           'net_qty',       coalesce(s.net_qty, 0),
           'gross_revenue', coalesce(s.gross_revenue, 0),
           'net_revenue',   coalesce(s.net_revenue, 0),
           'visitors',      coalesce(s.visitors, 0),
           'view_count',    coalesce(s.view_count, 0),
           'cart_count',    coalesce(s.cart_count, 0)
         ) order by dy.sale_date), '[]'::jsonb)
    into v_result
    from si_coupang_sales_days dy
    left join sales s on s.sale_date = dy.sale_date
   where dy.user_id = p_user_id
     and dy.sale_date between p_from and p_to;

  return v_result;
end;
$$;

-- ── ③ 접근 — 서버의 비밀 키로만 부른다 (표와 같은 규칙) ───────────────
revoke execute on function si_coupang_sales_list(uuid, date, date, text, text, text, text, text, integer, integer, text)
  from public, anon, authenticated;
grant  execute on function si_coupang_sales_list(uuid, date, date, text, text, text, text, text, integer, integer, text)
  to service_role;

revoke execute on function si_coupang_sales_series(uuid, date, date, text, text, text)
  from public, anon, authenticated;
grant  execute on function si_coupang_sales_series(uuid, date, date, text, text, text)
  to service_role;
