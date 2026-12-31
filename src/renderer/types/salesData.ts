// ═══════════════════════════════════════════════════════════════════
// 판매데이터 (/sales-data) — 쿠팡 하루 판매량 조회 타입
//   DB: si_coupang_sales_days · si_coupang_sales_options · si_coupang_sales_daily
//   값 이름은 DB 함수(docs/sql/2026-12-31_si_coupang_sales_search.sql)가 돌려주는 그대로다.
//     gross_qty  총 판매수 (그날 팔린 수량)      cancel_qty 취소된 수량
//     net_qty    판매량 = 총 판매수 − 취소       net_revenue 매출 (취소 금액을 뺀 값)
// ═══════════════════════════════════════════════════════════════════

// ── 조회 조건 ─────────────────────────────────────────────────────
/** 묶는 기준 — 등록상품별 · 옵션별 */
export type SalesGroup = 'product' | 'option'

/** 판매방식 필터 — 'RG' 로켓그로스 · 'MP' 판매자배송 */
export type SalesChannelFilter = 'all' | 'RG' | 'MP'

/** 한 줄의 판매방식 — 상품별일 때 두 방식의 옵션이 섞이면 'BOTH' */
export type SalesRowChannel = 'RG' | 'MP' | 'BOTH'

/** 정렬할 수 있는 열 — DB 함수의 v_sorts 와 같아야 한다 */
export type SalesSortKey =
  | 'gross_qty' | 'cancel_qty' | 'net_qty' | 'gross_revenue' | 'net_revenue'
  | 'order_count' | 'visitors' | 'view_count' | 'cart_count'

export type SalesSortDir = 'asc' | 'desc'

export interface SalesQuery {
  /** 'yyyy-MM-dd' (포함) */
  from: string
  /** 'yyyy-MM-dd' (포함) */
  to: string
  group: SalesGroup
  channel: SalesChannelFilter
  /** 상품명 · 옵션명의 낱말(빈칸으로 여러 개) 또는 옵션 ID · 등록상품 ID */
  search: string
  sort: SalesSortKey
  sortDir: SalesSortDir
  /** 1부터 */
  page: number
}

// ── 목록 ──────────────────────────────────────────────────────────
/** 합계 칸 — 목록의 한 줄과 날짜별 값이 같이 쓴다 */
export interface SalesMetrics {
  gross_qty: number
  cancel_qty: number
  net_qty: number
  gross_revenue: number
  net_revenue: number
  visitors: number
  view_count: number
  cart_count: number
}

export interface SalesRow extends SalesMetrics {
  /** 상품별 = 등록상품 ID · 옵션별 = 옵션 ID */
  key: string
  seller_product_id: string
  /** 노출상품명 — 쿠팡 엑셀의 '상품명' */
  item_name: string
  /** 등록상품명 (상품관리 · 사입관리의 이름). 찾지 못한 상품은 null — 화면은 노출상품명으로 대신 보여 준다 */
  seller_product_name: string | null
  /** 옵션별일 때만 — 엑셀 '옵션명' 그대로 ("상품명, 옵션1, 옵션2") */
  option_name: string | null
  channel: SalesRowChannel
  /** 기간 안에 판매 · 취소가 있던 옵션 수 */
  option_count: number
  instant_cancel_qty: number
  cancel_amount: number
  order_count: number
}

/** 조건에 맞는 전체의 합 (페이지와 무관) */
export interface SalesTotals {
  option_count: number
  gross_qty: number
  cancel_qty: number
  net_qty: number
  gross_revenue: number
  cancel_amount: number
  net_revenue: number
  order_count: number
}

export interface SalesListResult {
  /** 조건에 맞는 상품(옵션) 수 */
  total: number
  totals: SalesTotals
  /** 기간 안에서 자료를 받은 날 수 */
  received_days: number
  rows: SalesRow[]
}

// ── 받은 기간 ─────────────────────────────────────────────────────
/** 이 계정이 판매 자료를 받은 범위 (si_coupang_sales_days) */
export interface SalesCoverage {
  firstDate: string
  lastDate: string
  days: number
}

// ── 날짜별 값 (상세) ──────────────────────────────────────────────
/** 자료를 받은 날 하나 — 판매가 없던 날은 0, 받지 않은 날은 목록에 없다 */
export interface SalesDayPoint extends SalesMetrics {
  /** 'yyyy-MM-dd' */
  date: string
}

/** 날짜별 값을 묶는 단위 */
export type SalesBucketUnit = 'day' | 'week' | 'month'

/** 일 · 주 · 월로 묶은 한 칸 */
export interface SalesBucket extends SalesMetrics {
  /** 묶음 안의 첫 날 · 마지막 날 (자료를 받은 날 기준) */
  start: string
  end: string
  /** 묶음에 든 날 수 */
  days: number
}
