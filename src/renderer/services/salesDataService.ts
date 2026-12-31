// ═══════════════════════════════════════════════════════════════════
// salesDataService — 판매데이터(/sales-data) DB 조회
//   표: si_coupang_sales_days(받은 날) · si_coupang_sales_options · si_coupang_sales_daily
//   합계는 DB 함수가 낸다 (docs/sql/2026-12-31_si_coupang_sales_search.sql) — 한 계정의 판매 행이
//   1년에 15만 행이라 화면이 1000행씩 받아 더하지 않는다. 함수는 jsonb 하나를 돌려주므로
//   PostgREST 의 1000행 한계와 무관하다.
//   실패하면 throw — 빈 목록으로 돌려주면 "판매 없음" 으로 읽힌다.
// ═══════════════════════════════════════════════════════════════════

import { supabase } from './supabase'
import type {
  SalesChannelFilter, SalesCoverage, SalesDayPoint, SalesGroup, SalesListResult, SalesQuery, SalesRow,
} from '../types/salesData'

// ── 상수 ──────────────────────────────────────────────────────────
const DAYS_TABLE = 'si_coupang_sales_days'
const LIST_RPC = 'si_coupang_sales_list'
const SERIES_RPC = 'si_coupang_sales_series'

/** 목록 한 페이지의 줄 수 */
export const SALES_PAGE_SIZE = 100
/** 상세 창 '옵션별 판매' 가 한 번에 받는 줄 수 — DB 함수의 p_limit 한도 */
export const PRODUCT_OPTIONS_LIMIT = 500

/** PostgREST: 그 이름 · 인자의 함수가 없음 (SQL 을 아직 실행하지 않은 DB) */
const RPC_NOT_FOUND = 'PGRST202'

/** DB 함수가 없는 DB — 다시 시도해도 같으므로 화면이 따로 안내한다 */
export class SalesFeatureMissingError extends Error {
  constructor() {
    super('판매데이터 조회 기능이 아직 준비되지 않았습니다. (DB 함수 없음)')
    this.name = 'SalesFeatureMissingError'
  }
}

interface RpcError {
  code?: string
  message?: string
}

function toError(label: string, error: RpcError): Error {
  if (error.code === RPC_NOT_FOUND) return new SalesFeatureMissingError()
  console.error(`[${label}] 오류:`, error)
  return new Error(error.message || '판매데이터를 불러오지 못했습니다.')
}

// ══════════════════════════════════════════════════════════════════
// 받은 기간
// ══════════════════════════════════════════════════════════════════

/** 이 계정이 자료를 받은 첫 날 · 마지막 날 · 날 수. 받은 것이 없으면 null */
export async function fetchSalesCoverage(userId: string): Promise<SalesCoverage | null> {
  // 계정 × 날짜 1행인 표의 양 끝 1행씩 (1000행 한계와 무관) — 날 수는 count 로 받는다
  const edge = (ascending: boolean) =>
    supabase
      .from(DAYS_TABLE)
      .select('sale_date', { count: 'exact' })
      .eq('user_id', userId)
      .order('sale_date', { ascending })
      .limit(1)

  const [first, last] = await Promise.all([edge(true), edge(false)])
  if (first.error) throw toError('fetchSalesCoverage', first.error)
  if (last.error) throw toError('fetchSalesCoverage', last.error)

  const firstDate = (first.data?.[0] as { sale_date: string } | undefined)?.sale_date
  const lastDate = (last.data?.[0] as { sale_date: string } | undefined)?.sale_date
  if (!firstDate || !lastDate) return null
  return { firstDate, lastDate, days: last.count ?? 0 }
}

// ══════════════════════════════════════════════════════════════════
// 목록 — 기간 합계 (상품별 · 옵션별)
// ══════════════════════════════════════════════════════════════════

interface ListArgs {
  from: string
  to: string
  group: SalesGroup
  channel: SalesChannelFilter
  search: string
  sort: SalesQuery['sort']
  sortDir: SalesQuery['sortDir']
  limit: number
  offset: number
  productId?: string
}

async function callList(userId: string, args: ListArgs): Promise<SalesListResult> {
  const { data, error } = await supabase.rpc(LIST_RPC, {
    p_user_id: userId,
    p_from: args.from,
    p_to: args.to,
    p_group: args.group,
    p_channel: args.channel,
    p_search: args.search.trim(),
    p_sort: args.sort,
    p_sort_dir: args.sortDir,
    p_limit: args.limit,
    p_offset: args.offset,
    p_product_id: args.productId ?? '',
  })
  if (error) throw toError('fetchSalesList', error)
  const result = data as SalesListResult | null
  if (!result || !Array.isArray(result.rows)) throw new Error('판매데이터 응답이 비어 있습니다.')
  return result
}

/** 조건에 맞는 한 페이지 + 전체 합계 */
export function fetchSalesList(userId: string, query: SalesQuery): Promise<SalesListResult> {
  return callList(userId, {
    from: query.from,
    to: query.to,
    group: query.group,
    channel: query.channel,
    search: query.search,
    sort: query.sort,
    sortDir: query.sortDir,
    limit: SALES_PAGE_SIZE,
    offset: (query.page - 1) * SALES_PAGE_SIZE,
  })
}

export interface ProductOptionSales {
  rows: SalesRow[]
  /** 기간 안에 판매 · 취소가 있던 옵션 수 — rows 보다 많으면 한도에서 잘린 것이다 */
  total: number
}

/** 등록상품 하나의 옵션별 기간 합계 (총 판매수 많은 순) */
export async function fetchProductOptionSales(
  userId: string,
  params: { from: string; to: string; channel: SalesChannelFilter; productId: string },
): Promise<ProductOptionSales> {
  const result = await callList(userId, {
    from: params.from,
    to: params.to,
    group: 'option',
    channel: params.channel,
    search: '',
    sort: 'gross_qty',
    sortDir: 'desc',
    limit: PRODUCT_OPTIONS_LIMIT,
    offset: 0,
    productId: params.productId,
  })
  return { rows: result.rows, total: result.total }
}

// ══════════════════════════════════════════════════════════════════
// 날짜별 값 — 상품 · 옵션 하나
// ══════════════════════════════════════════════════════════════════

/** 자료를 받은 날마다 1개 (날짜순). 판매가 없던 날은 0, 받지 않은 날은 없다 */
export async function fetchSalesSeries(
  userId: string,
  params: { from: string; to: string; group: SalesGroup; id: string; channel: SalesChannelFilter },
): Promise<SalesDayPoint[]> {
  const { data, error } = await supabase.rpc(SERIES_RPC, {
    p_user_id: userId,
    p_from: params.from,
    p_to: params.to,
    p_group: params.group,
    p_id: params.id,
    p_channel: params.channel,
  })
  if (error) throw toError('fetchSalesSeries', error)
  if (!Array.isArray(data)) throw new Error('날짜별 판매 응답이 비어 있습니다.')
  return data as SalesDayPoint[]
}
