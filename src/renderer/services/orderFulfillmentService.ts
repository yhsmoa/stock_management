/* ================================================================
   주문 프로젝트 Fulfillment 서비스 — 화면 쪽
   - orderSupabase (purchase_agent DB) 를 통해 fulfillment 데이터 조회
   - 테이블: ft_order_items, ft_fulfillment_inbounds/outbounds,
             ft_cancel_details
   - 상태 판정 · 집계 조회의 본체는 src/shared/orderFulfillmentCore.ts (서버 자동 주문과 같이 쓴다).
     이 파일은 그 본체에 화면의 주문 DB 연결을 넘긴다.
   ================================================================ */

import { orderSupabase, isOrderSupabaseConfigured } from './orderSupabase'
import { kstDaysAgo } from '../utils/kstDate'
import {
  batchInWith,
  fetchFulfillmentDataWith,
  fetchOrderCartKeysWith,
  fetchOrderCartQtyWith,
  type FulfillmentAgg,
  type OrderItemDetail,
} from '../../shared/orderFulfillmentCore'

// ── 본체의 규칙 · 타입을 그대로 내보낸다 (이 파일에서 가져다 쓰는 화면 코드가 많다) ──
export {
  EMPTY_AGG,
  makeFulfillmentKey,
  deriveFulfillmentStatus,
  deriveFulfillmentState,
  PENDING_CART_STATUSES,
} from '../../shared/orderFulfillmentCore'
export type {
  FulfillmentAgg,
  OrderItemDetail,
  FulfillmentStatus,
  FulfillmentMaps,
  FulfillmentState,
} from '../../shared/orderFulfillmentCore'

// ── 상수 ──────────────────────────────────────────────────────────
const BATCH_SIZE = 100   // .in() URL 길이 제한 대응
const PAGE_SIZE = 1000   // 페이지네이션 루프 단위 (Supabase 기본 limit 과 동일)

/** FulfillmentDrawer 이력 행 */
export interface FulfillmentRow {
  id: string
  created_at: string
  type: string | null
  quantity: number | null
  note: string | null
  shipment_no: string | null
  cancel_reason?: string | null
}

// ══════════════════════════════════════════════════════════════════
// 본체에 화면의 주문 DB 연결을 넘기는 얇은 함수들
// ══════════════════════════════════════════════════════════════════

/** .in() 배치 조회 (100개 단위 · 배치마다 1000행 루프) — 본체 batchInWith */
function batchIn<T>(
  table: string,
  select: string,
  column: string,
  ids: string[],
  userId?: string,
): Promise<T[]> {
  return batchInWith<T>(orderSupabase, table, select, column, ids, userId)
}

/**
 * 주문번호(order_id) 목록으로 fulfillment 집계 + orderItem 매핑 조회
 * (매칭 키 · 반환값 설명은 본체 fetchFulfillmentDataWith)
 */
export async function fetchFulfillmentData(
  orderIds: string[],
  orderUserId: string,
): Promise<{
  aggMap: Map<string, FulfillmentAgg>
  itemAggMap: Map<string, FulfillmentAgg>
  orderItemsMap: Map<string, OrderItemDetail[]>
  reorderCountMap: Map<string, number>
}> {
  return fetchFulfillmentDataWith(orderSupabase, orderIds, orderUserId)
}

/**
 * 지정한 상태의 카트에 담긴 개인주문 행의 복합 키 집합 (기본 ['ORDER']=주문대기)
 * (본체 fetchOrderCartKeysWith — 주문 DB 가 꺼져 있으면 빈 집합)
 */
export async function fetchOrderCartKeys(
  orderIds: string[],
  orderUserId: string,
  statuses: readonly string[] = ['ORDER'],
): Promise<Set<string>> {
  if (!isOrderSupabaseConfigured) return new Set<string>()
  return fetchOrderCartKeysWith(orderSupabase, orderIds, orderUserId, statuses)
}

/**
 * 지정한 상태의 카트에 담긴 개인주문 행 — 복합 키 → 담긴 수량 (세트는 대표행 수량만)
 * (본체 fetchOrderCartQtyWith — 주문 DB 가 꺼져 있으면 빈 Map)
 */
export async function fetchOrderCartQty(
  orderIds: string[],
  orderUserId: string,
  statuses: readonly string[] = ['ORDER'],
): Promise<Map<string, number>> {
  if (!isOrderSupabaseConfigured) return new Map<string, number>()
  return fetchOrderCartQtyWith(orderSupabase, orderIds, orderUserId, statuses)
}

// ══════════════════════════════════════════════════════════════════
// 카트 목록 / 카트 수량 합계 (사입관리 '주문' 모달 — cart_qty 산출)
//   - ft_carts.status ∈ (NEW=장바구니, ORDER=주문대기)
//   - 선택 카트의 ft_cart_items.order_qty 를 barcode 기준 합산
//   - ft_order_items 의 barcode 매칭 로직과 동일한 흐름
// ══════════════════════════════════════════════════════════════════

/** 사입관리 주문 모달의 카트 체크리스트용 행 */
export interface UserCart {
  id: string
  cart_name: string
  status: string | null   // 'NEW'(장바구니) | 'ORDER'(주문대기)
}

/** 사용자의 NEW/ORDER 카트 목록 조회 (created_at 내림차순, 전 구간 페이지네이션) */
export async function fetchUserCarts(orderUserId: string): Promise<UserCart[]> {
  const out: UserCart[] = []
  if (!isOrderSupabaseConfigured || !orderUserId) return out

  let from = 0
  while (true) {
    const { data, error } = await (orderSupabase.from('ft_carts') as any)
      .select('id, cart_name, status')
      .eq('user_id', orderUserId)
      .in('status', ['NEW', 'ORDER'])
      .order('created_at', { ascending: false })
      .range(from, from + PAGE_SIZE - 1)
    if (error) {
      console.error('[fetchUserCarts]', error)
      throw error
    }
    const rows = (data ?? []) as UserCart[]
    out.push(...rows)
    if (rows.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }
  return out
}

/**
 * 선택 카트들의 ft_cart_items.order_qty 를 barcode 기준 합산
 * @param cartIds      선택된 ft_carts.id 배열
 * @param orderUserId  ft_users.id (격리)
 * @returns Map<barcode, Σ order_qty>
 */
export async function fetchCartQtyByBarcode(
  cartIds: string[],
  orderUserId: string,
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (!isOrderSupabaseConfigured || !orderUserId || cartIds.length === 0) return map

  // cart_id 인덱스 활용: BATCH_SIZE(100) 단위 .in() + 페이지네이션 루프
  for (let i = 0; i < cartIds.length; i += BATCH_SIZE) {
    const chunk = cartIds.slice(i, i + BATCH_SIZE)
    let from = 0
    while (true) {
      const { data, error } = await (orderSupabase.from('ft_cart_items') as any)
        .select('barcode, order_qty, set_seq')
        .eq('user_id', orderUserId)
        .in('cart_id', chunk)
        .range(from, from + PAGE_SIZE - 1)
      if (error) {
        console.error('[fetchCartQtyByBarcode]', error)
        throw error
      }
      const rows = (data ?? []) as {
        barcode: string | null
        order_qty: number | null
        set_seq: number | null
      }[]
      for (const r of rows) {
        if (!r.barcode) continue
        // 세트상품 보정: 대표행(set_seq=1 또는 null)만 합산 — 구성품 중복 합산 방지
        // (ft_order_items 주문 집계와 동일 로직)
        if (r.set_seq != null && r.set_seq !== 1) continue
        map.set(r.barcode, (map.get(r.barcode) ?? 0) + (r.order_qty ?? 0))
      }
      if (rows.length < PAGE_SIZE) break
      from += PAGE_SIZE
    }
  }
  return map
}

// ══════════════════════════════════════════════════════════════════
// 출고준비 — ft_shipments / ft_shipment_details
//   - 개인주문 [출고준비]에서 shipment 선택 → 상세 입고분을 주문에 할당 (재고 배정은 outboundPrepService)
// ══════════════════════════════════════════════════════════════════

/** 출고준비 모달용 shipment 옵션 */
export interface ShipmentPickerOption {
  id: string
  shipment_no: string | null
  /** 출고일 'yyyy-MM-dd' = 출고번호 끝 6자리 (1688-invoice supabase/shipment/006_shipment_date_from_no.sql) */
  date: string
}

/** ft_shipment_details 행 (할당 + 엑셀용) */
export interface ShipmentDetailRow {
  box_code: string | null
  barcode: string | null
  quantity: number | null
  shipment_no: string | null
  product_no: string | null
  item_name: string | null
  option_name: string | null
  china_option1: string | null
  china_option2: string | null
  price_cny: number | null
  shipment_size: string | null
  composition: string | null
  order_item_id: string | null
  shipment_type: string | null   // order_item_id → ft_order_items.shipment_type 조인 결과
}

/**
 * 최근 N일(출고일 기준, 한국 날짜) 이내 shipment 목록 (출고일 내림차순)
 *   출고일 = ft_shipments.date (출고번호 끝 6자리) — 1688-invoice · 구매 사이트와 같은 기준
 *   같은 출고일 안에서는 [출고] 를 누른 순서(created_at) 최근 것부터, 마지막에 id 로 순서를 고정한다
 */
export async function fetchShipmentsWithin(
  orderUserId: string,
  days = 31,
): Promise<ShipmentPickerOption[]> {
  if (!isOrderSupabaseConfigured || !orderUserId) return []
  const since = kstDaysAgo(days)

  const out: ShipmentPickerOption[] = []
  let from = 0
  while (true) {
    const { data, error } = await (orderSupabase.from('ft_shipments') as any)
      .select('id, shipment_no, date')
      .eq('user_id', orderUserId)
      .gte('date', since)
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) {
      console.error('[fetchShipmentsWithin]', error)
      throw error
    }
    const rows = (data ?? []) as ShipmentPickerOption[]
    out.push(...rows)
    if (rows.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }
  return out
}

/**
 * shipment_id 의 상세 전체 조회 (전 구간 페이지네이션 — 누락 금지)
 * + order_item_id → ft_order_items.shipment_type 조인 (PERSONAL/DIRECT 구분용)
 */
export async function fetchShipmentDetails(
  shipmentId: string,
  orderUserId: string,
): Promise<ShipmentDetailRow[]> {
  if (!isOrderSupabaseConfigured || !orderUserId || !shipmentId) return []

  const out: ShipmentDetailRow[] = []
  let from = 0
  while (true) {
    const { data, error } = await (orderSupabase.from('ft_shipment_details') as any)
      .select('box_code, barcode, quantity, shipment_no, product_no, item_name, option_name, china_option1, china_option2, price_cny, shipment_size, composition, order_item_id')
      .eq('user_id', orderUserId)
      .eq('shipment_id', shipmentId)
      .range(from, from + PAGE_SIZE - 1)
    if (error) {
      console.error('[fetchShipmentDetails]', error)
      throw error
    }
    const rows = (data ?? []) as ShipmentDetailRow[]
    out.push(...rows)
    if (rows.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }

  // ── order_item_id → ft_order_items.shipment_type 조인 ──
  const itemIds = Array.from(
    new Set(out.map((d) => d.order_item_id).filter((v): v is string => !!v)),
  )
  if (itemIds.length > 0) {
    const oi = await batchIn<{ id: string; shipment_type: string | null }>(
      'ft_order_items',
      'id, shipment_type',
      'id',
      itemIds,
    )
    const typeMap = new Map<string, string | null>()
    for (const r of oi) typeMap.set(r.id, r.shipment_type)
    for (const d of out) {
      d.shipment_type = d.order_item_id ? (typeMap.get(d.order_item_id) ?? null) : null
    }
  }

  return out
}

// ══════════════════════════════════════════════════════════════════
// 드로어: Fulfillment 이력 조회
// ══════════════════════════════════════════════════════════════════

/**
 * 여러 order_item의 fulfillment 이력 조회 (드로어 표시용)
 * - itemIds 전체의 inbound/outbound/cancel 이벤트를 시간순으로 평탄화
 *
 * @param itemIds      - ft_order_items.id 배열 (재주문 등 여러 건 가능)
 * @param orderUserId  - ft_users.id
 * @returns FulfillmentRow[] (created_at 오름차순)
 */
export async function fetchFulfillmentHistory(
  itemIds: string[],
  orderUserId: string,
): Promise<FulfillmentRow[]> {
  if (itemIds.length === 0 || !orderUserId) return []

  // ── inbound + outbound + cancel_details 병렬 조회 (itemIds 전체) ─
  const [inbounds, outbounds, cancels] = await Promise.all([
    batchIn<{
      id: string
      created_at: string
      type: string | null
      quantity: number | null
      note: string | null
      order_item_id: string
    }>(
      'ft_fulfillment_inbounds',
      'id, created_at, type, quantity, note, order_item_id',
      'order_item_id',
      itemIds,
    ),
    batchIn<{
      id: string
      created_at: string
      type: string | null
      quantity: number | null
      note: string | null
      shipment_no: string | null
      order_item_id: string
    }>(
      'ft_fulfillment_outbounds',
      'id, created_at, type, quantity, note, shipment_no, order_item_id',
      'order_item_id',
      itemIds,
    ),
    batchIn<{
      order_items_id: string
      cancel_reason: string | null
    }>(
      'ft_cancel_details',
      'order_items_id, cancel_reason',
      'order_items_id',
      itemIds,
    ),
  ])

  // ── 취소사유: order_item_id 별 FIFO 큐 ────────────────────────
  const cancelReasonQueue = new Map<string, string[]>()
  for (const c of cancels) {
    if (!c.cancel_reason) continue
    const arr = cancelReasonQueue.get(c.order_items_id) ?? []
    arr.push(c.cancel_reason)
    cancelReasonQueue.set(c.order_items_id, arr)
  }

  const inboundRows: FulfillmentRow[] = inbounds.map((r) => {
    let reason: string | null = null
    if (r.type === 'CANCEL' || r.type === 'RETURN') {
      const q = cancelReasonQueue.get(r.order_item_id)
      reason = q?.shift() ?? null
    }
    return {
      id: r.id,
      created_at: r.created_at,
      type: r.type,
      quantity: r.quantity,
      note: r.note,
      shipment_no: null,
      cancel_reason: reason,
    }
  })

  const outboundRows: FulfillmentRow[] = outbounds.map((r) => ({
    id: r.id,
    created_at: r.created_at,
    type: r.type,
    quantity: r.quantity,
    note: r.note,
    shipment_no: r.shipment_no,
  }))

  // ── created_at 기준 오름차순 병합 (여러 itemIds 평탄화) ─────────
  return [...inboundRows, ...outboundRows].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  )
}

// ══════════════════════════════════════════════════════════════════
// 주문 델타 (주문 - 취소 - 출고) 조회
//   - 사입관리 '주문' 열 표시용
//   - product_id 기준으로 rg_items 와 매칭
// ══════════════════════════════════════════════════════════════════

// ── 타입 정의 ──────────────────────────────────────────────────────

/** shipment_type 드롭박스 옵션 */
export type ShipmentType = 'COUPANG' | 'DIRECT' | 'PERSONAL'

/** 모든 주문 유형 — 주문 모달 선택지 · 분석관리(유형 구분 없이 전체) */
export const ALL_SHIPMENT_TYPES: readonly ShipmentType[] = ['COUPANG', 'DIRECT', 'PERSONAL']

/** ft_shipments 행 (주문 모달 옵션용) */
export interface ShipmentOption {
  id: string
  user_id: string
  date: string
  shipment_no: string | null
}

/** 주문 델타 (product_id 기준 합계) */
export interface OrderDelta {
  order: number      // 주문수량 합계
  cancel: number     // 취소수량 합계
  outbound: number   // 출고수량 합계
  net: number        // order - cancel - outbound
}

// ── 최근 출고일 N개 조회 ──────────────────────────────────────────

/**
 * ft_shipments 에서 현재 사용자의 최근 N개 출고일 조회 (date DESC)
 *
 * @param orderUserId - ft_users.id (= si_users.order_user_id) — 필수
 * @param limit       - 조회 건수 (기본 2)
 * @returns ShipmentOption[]
 */
export async function fetchRecentShipments(
  orderUserId: string,
  limit = 2,
): Promise<ShipmentOption[]> {
  if (!isOrderSupabaseConfigured || !orderUserId) return []

  const { data, error } = await (orderSupabase.from('ft_shipments') as any)
    .select('id, user_id, date, shipment_no')
    .eq('user_id', orderUserId)
    // 같은 출고일이면 나중에 만든 쉽먼트가 먼저 — '최근 N건' 이 매번 같도록 id 까지
    .order('date', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: true })
    .limit(limit)

  if (error) {
    console.error('[fetchRecentShipments]', error)
    throw error
  }
  return (data ?? []) as ShipmentOption[]
}

// ══════════════════════════════════════════════════════════════════
// 주문 델타 일괄 조회
//   '현재 주문되어 들어올 수량' = 사입관리 '주문' 열
//
//   공식:
//     net = Σ ft_order_items.order_qty
//               WHERE status='PROCESSING'
//                 AND shipment_type ∈ includeTypes (모달 선택)
//                 AND set_seq=1 OR set_seq IS NULL (세트 중복 방지)
//         - Σ ft_fulfillment_inbounds.quantity (type=CANCEL|RETURN)
//         - Σ ft_fulfillment_outbounds.quantity (type=PACKED AND shipment_id IS NOT NULL)
//               EXCLUDING: shipment_id ∈ excludeShipmentIds (모달 미체크 출고일)
//           ※ shipment_id=NULL 인 PACKED 는 출고 batch 미배정 → '출고' 로 인정 안 함
// ══════════════════════════════════════════════════════════════════

/**
 * barcode 기준으로 '주문 - 취소 - (일부)출고' 합계 조회
 * - si_rg_items.barcode ↔ ft_order_items.barcode 매칭
 * - 모든 쿼리는 `orderUserId` 로 격리 (ft_users.id = si_users.order_user_id)
 *
 * @param barcodes                - rg_items 에서 추출한 barcode 배열.
 *                                  null = 바코드로 거르지 않고 이 계정의 진행 중 주문 전부
 *                                  (분석관리 — 바코드가 수만 개라 100개씩 나눠 묻는 것보다
 *                                   진행 중 주문 수백 줄을 한 번에 받는 편이 훨씬 적은 요청이다)
 * @param includeTypes            - 포함할 shipment_type (모달에서 체크된 항목)
 * @param excludeShipmentIds      - 차감 제외할 출고 ID (모달에서 미체크된 출고일)
 * @param orderUserId             - ft_users.id — 필수
 * @returns Map<barcode, OrderDelta>
 */
export async function fetchOrderDelta(
  barcodes: readonly string[] | null,
  includeTypes: ShipmentType[],
  excludeShipmentIds: string[],
  orderUserId: string,
): Promise<Map<string, OrderDelta>> {
  const result = new Map<string, OrderDelta>()
  if (!isOrderSupabaseConfigured || !orderUserId || barcodes?.length === 0) return result

  // ════════════════════════════════════════════════════════════════
  // (A) ft_order_items — PROCESSING + includeTypes 조회
  //     - user_id 격리
  //     - status = 'PROCESSING'
  //     - shipment_type ∈ includeTypes (모달에서 선택한 유형)
  //     - barcode ∈ chunk  (si_rg_items.barcode ↔ ft_order_items.barcode)
  //       barcodes 가 null 이면 바코드 조건 없이 한 번에 (chunk = null)
  // ════════════════════════════════════════════════════════════════
  type OrderItemRow = {
    id: string
    barcode: string | null
    order_qty: number | null
    set_seq: number | null
  }
  const orderItems: OrderItemRow[] = []
  // PostgREST `or` 문법: 선택된 타입을 OR 로 묶음 (대소문자 무시 정확 매칭)
  if (includeTypes.length === 0) return result // 선택된 유형 없으면 결과 없음
  const baseTypeOr = includeTypes
    .map((t) => `shipment_type.ilike.${t}`)
    .join(',')

  const barcodeChunks: (readonly string[] | null)[] = []
  if (barcodes === null) barcodeChunks.push(null)
  else for (let i = 0; i < barcodes.length; i += BATCH_SIZE) barcodeChunks.push(barcodes.slice(i, i + BATCH_SIZE))

  for (const chunk of barcodeChunks) {
    let from = 0
    while (true) {
      let query = (orderSupabase.from('ft_order_items') as any)
        .select('id, barcode, order_qty, set_seq')
        .eq('user_id', orderUserId)
        .eq('status', 'PROCESSING')
        .or(baseTypeOr)
      if (chunk) query = query.in('barcode', chunk)
      // 페이지를 넘겨 읽으므로 순서를 고정한다 (순서가 없으면 페이지 사이에 행이 겹치거나 빠질 수 있다)
      const { data, error } = await query
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1)
      if (error) {
        console.error('[fetchOrderDelta:ft_order_items]', error)
        throw error
      }
      if (data) orderItems.push(...(data as OrderItemRow[]))
      if (!data || data.length < PAGE_SIZE) break
      from += PAGE_SIZE
    }
  }

  // ── 집계 + 매핑 ────────────────────────────────────────────────
  //   orderMap      : barcode → 주문수량 합
  //   itemToBarcode : order_item_id → barcode (역매핑)
  const orderMap = new Map<string, number>()
  const itemToBarcode = new Map<string, string>()
  for (const oi of orderItems) {
    if (!oi.barcode) continue
    // ── 세트상품 보정: set_seq=1만 카운트 (비세트=null 포함) ──
    if (oi.set_seq != null && oi.set_seq !== 1) continue
    itemToBarcode.set(oi.id, oi.barcode)
    orderMap.set(oi.barcode, (orderMap.get(oi.barcode) ?? 0) + (oi.order_qty ?? 0))
  }

  const itemIds = Array.from(itemToBarcode.keys())
  if (itemIds.length === 0) {
    // base 가 비었으면 취소/출고 조회할 필요 없음
    for (const pid of orderMap.keys()) {
      result.set(pid, { order: orderMap.get(pid) ?? 0, cancel: 0, outbound: 0, net: orderMap.get(pid) ?? 0 })
    }
    return result
  }

  // ════════════════════════════════════════════════════════════════
  // (B) ft_fulfillment_inbounds (CANCEL) + (C) ft_fulfillment_outbounds (PACKED)
  //     두 쿼리를 병렬 실행 (각각 BATCH_SIZE chunk)
  // ════════════════════════════════════════════════════════════════
  const [cancelRows, outboundRows] = await Promise.all([
    // ── (B) 취소 — 전부 차감 ─────────────────────────────────────
    (async () => {
      type InboundRow = { order_item_id: string; quantity: number | null }
      const rows: InboundRow[] = []
      for (let i = 0; i < itemIds.length; i += BATCH_SIZE) {
        const chunk = itemIds.slice(i, i + BATCH_SIZE)
        let from = 0
        while (true) {
          const { data, error } = await (orderSupabase.from('ft_fulfillment_inbounds') as any)
            .select('order_item_id, quantity')
            .eq('user_id', orderUserId)
            .in('type', ['CANCEL', 'RETURN'])
            .in('order_item_id', chunk)
            .range(from, from + PAGE_SIZE - 1)
          if (error) {
            console.error('[fetchOrderDelta:ft_fulfillment_inbounds]', error)
            throw error
          }
          if (data) rows.push(...(data as InboundRow[]))
          if (!data || data.length < PAGE_SIZE) break
          from += PAGE_SIZE
        }
      }
      return rows
    })(),

    // ── (C) 출고 — PACKED + shipment_id NOT NULL 조회 후 excludeShipmentIds 로 제외 ──
    //   * shipment_id 있는 PACKED 만 차감 대상 (= 출고 batch 배정된 것만 '출고' 로 인정)
    //   * shipment_id NULL 인 PACKED 는 아직 출고 미배정으로 보고 차감하지 않음
    //   * 이후 excludeShipmentIds 에 해당하는 건만 추가 제외
    (async () => {
      type OutboundRow = {
        order_item_id: string
        quantity: number | null
        shipment_id: string | null
      }
      const rows: OutboundRow[] = []
      for (let i = 0; i < itemIds.length; i += BATCH_SIZE) {
        const chunk = itemIds.slice(i, i + BATCH_SIZE)
        let from = 0
        while (true) {
          const { data, error } = await (orderSupabase.from('ft_fulfillment_outbounds') as any)
            .select('order_item_id, quantity, shipment_id')
            .eq('user_id', orderUserId)
            .eq('type', 'PACKED')
            .not('shipment_id', 'is', null)   // ← '출고' 정의: shipment_id 배정된 것만
            .in('order_item_id', chunk)
            .range(from, from + PAGE_SIZE - 1)
          if (error) {
            console.error('[fetchOrderDelta:ft_fulfillment_outbounds]', error)
            throw error
          }
          if (data) rows.push(...(data as OutboundRow[]))
          if (!data || data.length < PAGE_SIZE) break
          from += PAGE_SIZE
        }
      }
      return rows
    })(),
  ])

  // ════════════════════════════════════════════════════════════════
  // 취소 집계 — order_item_id → product_id 역매핑 후 합산 (전부 차감)
  // ════════════════════════════════════════════════════════════════
  const cancelMap = new Map<string, number>()
  for (const r of cancelRows) {
    const pid = itemToBarcode.get(r.order_item_id)
    if (!pid) continue
    cancelMap.set(pid, (cancelMap.get(pid) ?? 0) + (r.quantity ?? 0))
  }

  // ════════════════════════════════════════════════════════════════
  // 출고 집계 — excludeShipmentIds 에 해당하는 출고건은 차감하지 않음
  // ════════════════════════════════════════════════════════════════
  const excludeSet = new Set(excludeShipmentIds)

  const outboundMap = new Map<string, number>()
  for (const r of outboundRows) {
    const pid = itemToBarcode.get(r.order_item_id)
    if (!pid) continue

    // 모달에서 미체크(제외) 된 출고건은 차감하지 않음
    if (excludeSet.size > 0 && r.shipment_id != null && excludeSet.has(r.shipment_id)) {
      continue
    }

    outboundMap.set(pid, (outboundMap.get(pid) ?? 0) + (r.quantity ?? 0))
  }

  // ════════════════════════════════════════════════════════════════
  // 최종 합산 → Map<product_id, OrderDelta>
  // ════════════════════════════════════════════════════════════════
  const allPids = new Set<string>([
    ...orderMap.keys(),
    ...cancelMap.keys(),
    ...outboundMap.keys(),
  ])
  for (const pid of allPids) {
    const order = orderMap.get(pid) ?? 0
    const cancel = cancelMap.get(pid) ?? 0
    const outbound = outboundMap.get(pid) ?? 0
    result.set(pid, {
      order,
      cancel,
      outbound,
      net: order - cancel - outbound,
    })
  }

  return result
}

// ══════════════════════════════════════════════════════════════════
// 취소 메타 (취소사유 + site_url) — 전량취소 복사용
//   - itemIds 가 [복사] 대상 red 행의 ft_order_items.id 집합
//   - ft_order_items.site_url + ft_cancel_details.cancel_reason 병렬 조회
//   - itemId 별로 합쳐 Map 반환
// ══════════════════════════════════════════════════════════════════

/** 행별 취소사유(여러 건 가능) + site_url */
export interface CancelMeta {
  siteUrl: string | null
  cancelReasons: string[]
}

/**
 * 전량취소 상태 복사 시 Q열에 들어갈 메타 조회
 *
 * @param itemIds      - ft_order_items.id 목록 (red 행의 모든 item 평탄화)
 * @param orderUserId  - ft_users.id — 필수 (격리)
 * @returns Map<itemId, CancelMeta>
 */
export async function fetchCancelMetaForItems(
  itemIds: string[],
  orderUserId: string,
): Promise<Map<string, CancelMeta>> {
  const result = new Map<string, CancelMeta>()
  if (itemIds.length === 0 || !orderUserId) return result

  // ── 1) ft_order_items.site_url + 2) ft_cancel_details.cancel_reason 병렬 ──
  const [items, cancels] = await Promise.all([
    batchIn<{ id: string; site_url: string | null }>(
      'ft_order_items',
      'id, site_url',
      'id',
      itemIds,
    ),
    batchIn<{ order_items_id: string; cancel_reason: string | null }>(
      'ft_cancel_details',
      'order_items_id, cancel_reason',
      'order_items_id',
      itemIds,
    ),
  ])

  // ── itemId → entry 초기화 ──
  for (const id of itemIds) {
    result.set(id, { siteUrl: null, cancelReasons: [] })
  }

  // ── site_url 매핑 ──
  for (const it of items) {
    const entry = result.get(it.id)
    if (entry) entry.siteUrl = it.site_url
  }

  // ── 취소사유 매핑 (같은 item 에 여러 건이면 모두 보존) ──
  for (const c of cancels) {
    const entry = result.get(c.order_items_id)
    if (entry && c.cancel_reason) entry.cancelReasons.push(c.cancel_reason)
  }

  return result
}
