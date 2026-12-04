/* ================================================================
   분석관리 (AnalysisManagement) — 데이터 집계 서비스
   - 사입관리(purchase-management) 페이지의 원본 데이터를 그대로 재사용해
     화면 컬럼별 총합을 계산한다.
   - 데이터 소스:
       주문 DB(ft_order_items 등) → 주문 — 사입관리 [주문] › [적용] 으로 저장된
                           si_rg_items.order_qty 가 아니라, 열 때마다 진행 중 주문에서 바로 계산
                           (적용을 누르지 않은 계정은 저장값이 비어 0 으로 보였다)
       si_rg_items       → 대상 아이템 · 주문 집계 대상 바코드
       si_rg_item_data   → C.in, C.재고, 7d/30d 판매량, 보관료
       si_rg_views       → 조회수 V1~V5
       si_stocks         → 창고 재고(qty)
   - 모든 조회는 1000-row 배치 루프로 전체를 처리한다.
   ================================================================ */

import { supabase, getOrderUserId } from './supabase'
import { ALL_SHIPMENT_TYPES, fetchOrderDelta } from './orderFulfillmentService'
import { isOrderSupabaseConfigured } from './orderSupabase'
import {
  fetchRgItems,
  fetchRgItemData,
  fetchViewsData,
  getRecentViewDates,
} from './purchaseService'

// ── V1~V5 개별 집계 항목 ──────────────────────────────────────────
export interface ViewDateTotal {
  date: string   // 조회 날짜 (YYYY-MM-DD)
  total: number  // 해당 날짜 전체 아이템 조회수 합
}

// ── 주문 집계 (사입관리 '주문' 열과 같은 정의 — 주문 유형 전체 · 출고 전부 차감) ──
export interface OrderQtySummary {
  order: number      // 진행 중 주문수량
  cancel: number     // 취소 · 반품
  outbound: number   // 출고 (출고 batch 배정된 포장)
  net: number        // 들어올 수량 = 주문 − 취소 − 출고
}

// ── 분석 요약 결과 ────────────────────────────────────────────────
export interface AnalysisSummary {
  /** 1. 주문 — 주문 계정이 없거나 조회에 실패하면 null (0 으로 보이지 않게), 사유는 orderError */
  orderQty: OrderQtySummary | null
  orderError: string | null
  cInTotal: number            // 2. C.in 총합 (Σ pending_inbounds)
  cStockTotal: number         // 3. C.재고 총합 (Σ orderable_qty)
  warehouseTotal: number      // 4. 창고 재고 총합 (Σ si_stocks.qty)
  sales7dTotal: number        // 5-1. 7일 판매량 총합 (Σ recent_sales_qty_7d)
  sales30dTotal: number       // 5-2. 30일 판매량 총합 (Σ recent_sales_qty_30d)
  viewDateTotals: ViewDateTotal[]  // 6. V1~V5 날짜별 총합 (오래된순, 최대 5개)
  viewGrandTotal: number      // 6. V1~V5 전체 합
  storageFeeTotal: number     // 7. 보관료 총 금액 (Σ monthly_storage_fee)
  itemCount: number           // 참고: 집계 대상 아이템 수 (si_rg_items)
}

// ── 주문 집계 ─────────────────────────────────────────────────────
//   진행 중 주문을 바코드 조건 없이 한 번에 받는다 (사입관리 바코드가 수만 개라 나눠 묻지 않는다).
//   사입관리 바코드에 해당하는 것만 더하는 일은 sumOrderQty — 다른 조회와 병렬로 돌리기 위해 나눴다.
type OrderDeltaMap = Awaited<ReturnType<typeof fetchOrderDelta>>

async function fetchAllOrderDeltas(): Promise<OrderDeltaMap> {
  if (!isOrderSupabaseConfigured) throw new Error('주문 DB 설정이 없습니다')
  const orderUserId = await getOrderUserId()
  if (!orderUserId) throw new Error('주문 계정(order_user_id)이 연결되어 있지 않습니다')
  return fetchOrderDelta(null, [...ALL_SHIPMENT_TYPES], [], orderUserId)
}

/** 사입관리 바코드마다 한 번씩 더한다 (같은 바코드의 행이 여럿이어도 중복으로 더하지 않는다) */
function sumOrderQty(deltas: OrderDeltaMap, rgBarcodes: ReadonlySet<string>): OrderQtySummary {
  const sum: OrderQtySummary = { order: 0, cancel: 0, outbound: 0, net: 0 }
  for (const [barcode, d] of deltas) {
    if (!rgBarcodes.has(barcode)) continue
    sum.order += d.order
    sum.cancel += d.cancel
    sum.outbound += d.outbound
    sum.net += d.net
  }
  return sum
}

// ── 창고 재고 총합 (barcode 무관, si_stocks.qty 전체 합, 1000행 배치) ──
async function fetchWarehouseQtyTotal(userId: string): Promise<number> {
  let total = 0
  let from = 0
  const batchSize = 1000
  while (true) {
    const { data, error } = await supabase
      .from('si_stocks')
      .select('qty')
      .eq('user_id', userId)
      .range(from, from + batchSize - 1)
    if (error) {
      console.error('[분석관리] 창고 재고 조회 오류:', error)
      break
    }
    if (!data || data.length === 0) break
    for (const row of data) total += row.qty || 0
    if (data.length < batchSize) break
    from += batchSize
  }
  return total
}

/**
 * 사입관리 데이터를 통합 집계해 요약 반환.
 * - 4개 소스를 병렬 조회 후 각 컬럼 총합을 계산한다.
 */
export async function fetchAnalysisSummary(userId: string): Promise<AnalysisSummary> {
  // 주문 조회는 실패해도 나머지 카드는 보여 주도록 결과로 받는다 (allSettled 대신 한 건만 감싼다)
  const [rgItems, rgItemData, viewsData, warehouseTotal, orderResult] = await Promise.all([
    fetchRgItems(userId),
    fetchRgItemData(userId),
    fetchViewsData(userId),
    fetchWarehouseQtyTotal(userId),
    fetchAllOrderDeltas().then(
      (deltas) => ({ deltas, error: null }),
      (err: unknown) => {
        console.error('[분석관리] 주문 집계 실패:', err)
        return { deltas: null, error: err instanceof Error ? err.message : String(err) }
      },
    ),
  ])

  // ── 1. 주문: 주문 DB 에서 바로 계산한 값 (사입관리 바코드 기준) ──
  const rgBarcodes = new Set(rgItems.map((it) => it.barcode).filter((b): b is string => !!b))
  const orderQty = orderResult.deltas ? sumOrderQty(orderResult.deltas, rgBarcodes) : null
  const orderError = orderResult.error

  // ── 2·3·5·7. si_rg_item_data 필드 합 ──
  let cInTotal = 0
  let cStockTotal = 0
  let sales7dTotal = 0
  let sales30dTotal = 0
  let storageFeeTotal = 0
  for (const d of rgItemData) {
    cInTotal += d.pending_inbounds ?? 0
    cStockTotal += d.orderable_qty ?? 0
    sales7dTotal += d.recent_sales_qty_7d ?? 0
    sales30dTotal += d.recent_sales_qty_30d ?? 0
    storageFeeTotal += d.monthly_storage_fee ?? 0
  }

  // ── 6. 조회수 V1~V5: 최근 5개 날짜별 전체 아이템 합 ──
  const recentDates = getRecentViewDates(viewsData)  // [V1(오래된)…V5(최근)]
  const dateSum = new Map<string, number>()
  for (const v of viewsData) {
    if (!dateSum.has(v.date)) dateSum.set(v.date, 0)
    dateSum.set(v.date, dateSum.get(v.date)! + (v.view ?? 0))
  }
  const viewDateTotals: ViewDateTotal[] = recentDates.map((date) => ({
    date,
    total: dateSum.get(date) ?? 0,
  }))
  const viewGrandTotal = viewDateTotals.reduce((sum, v) => sum + v.total, 0)

  return {
    orderQty,
    orderError,
    cInTotal,
    cStockTotal,
    warehouseTotal,
    sales7dTotal,
    sales30dTotal,
    viewDateTotals,
    viewGrandTotal,
    storageFeeTotal,
    itemCount: rgItems.length,
  }
}
