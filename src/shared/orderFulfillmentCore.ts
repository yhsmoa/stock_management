/* ================================================================
   개인주문 ↔ 중국 주문(fulfillment) 판정 — 본체 (화면 · 서버 공용)
   - 주문 DB(purchase_agent)의 ft_order_items · ft_fulfillment_inbounds/outbounds · ft_carts 로
     개인주문 줄의 상태(미주문 · 카트 · 미발송 · 포장 · 출고 · 취소 · 확인 필요)를 정한다.
   - 화면(services/orderFulfillmentService.ts)과 서버 자동 주문(src/server/autoOrder)이 같이 쓴다.
     DB 연결은 부르는 쪽이 인자로 넘긴다 — 이 파일은 브라우저 값 · DB 연결을 직접 가져오지 않는다.
   ================================================================ */

import type { SupabaseClient } from '@supabase/supabase-js'

// ── 상수 ──────────────────────────────────────────────────────────
const BATCH_SIZE = 100   // .in() URL 길이 제한 대응
const PAGE_SIZE = 1000   // 페이지네이션 루프 단위 (Supabase 기본 limit 과 동일)

// ══════════════════════════════════════════════════════════════════
// 타입 정의
// ══════════════════════════════════════════════════════════════════

/** fulfillment 집계 (테이블 컬럼용) */
export interface FulfillmentAgg {
  arrival: number
  packed: number
  cancel: number
  shipped: number
}

export const EMPTY_AGG: FulfillmentAgg = { arrival: 0, packed: 0, cancel: 0, shipped: 0 }

/** ft_order_items 상세 (드로어 열기 + 상태 판정용) */
export interface OrderItemDetail {
  id: string
  personal_order_no: string
  vendor_option_id: string | null   // 쿠팡 option_id 매칭 키
  set_seq: number | null            // 세트 구성품 순번 (비세트도 1). 재주문 시 같은 순번 행이 다시 생김
  set_total: number | null          // 세트 구성품 개수 (비세트 = 1)
  order_qty: number | null          // 해당 행의 구매 수량
  status: string | null             // PROCESSING / DONE
  item_name: string | null
  option_name: string | null
  product_no: string | null
  item_no: string | null
  order_no: string | null
  '1688_order_id': string | null
  created_at: string                // 재주문 판별용
}

/** 복합 키: `${order_id}|${option_id ?? ''}` */
export function makeFulfillmentKey(orderId: string, optionId: string | null | undefined): string {
  return `${orderId}|${optionId ?? ''}`
}

// ── fulfillment 상태 (개인주문 '상태' 열 = 색 점) ─────────────────
export type FulfillmentStatus = 'shipped' | 'green' | 'red' | 'gray' | 'multi' | 'cart' | 'none'

/** deriveFulfillmentStatus 입력 — fetchFulfillmentData + fetchOrderCartKeys(또는 fetchOrderCartQty) 결과 */
export interface FulfillmentMaps {
  aggMap: Map<string, FulfillmentAgg>          // 복합 키 → 합산 집계 (표 숫자 열용)
  itemAggMap: Map<string, FulfillmentAgg>      // ft_order_items.id → 행별 집계 (판정용)
  orderItemsMap: Map<string, OrderItemDetail[]>
  cartKeys: Set<string>
  /**
   * 카트에 담긴 수량 (복합 키 → 수량, fetchOrderCartQty). 주면 '카트' 줄의 coveredUnits 가 그 수량이 된다.
   *   자동 주문은 창고 재고만큼 빼고 담는다 — 수량 3인 줄이 "재고 1 + 카트 2" 일 수 있다.
   *   그 줄을 "카트에 있으니 3개 다 채워진다" 로 보면, 그 줄 몫의 재고 1개가 다른 줄에 또 배정된다.
   *   안 주면 예전처럼 필요 수량 전부가 담긴 것으로 본다 (색 점만 필요한 화면).
   */
  cartQtyMap?: ReadonlyMap<string, number>
}

/**
 * '카트에 담겨 있다' 로 보는 카트 상태 — 장바구니(NEW) · 주문대기(ORDER).
 *   개인주문 화면(🛒 · 미주문 필터 · 출고준비)과 서버 자동 주문이 같은 기준을 쓴다.
 *   자동 주문이 만든 카트는 사람이 [주문] 을 누를 때까지 장바구니(NEW)에 있으므로,
 *   NEW 를 빼면 방금 담은 줄이 화면에서 '미주문' 으로 보여 재고가 또 배정되거나 다시 담긴다.
 */
export const PENDING_CART_STATUSES: readonly string[] = ['NEW', 'ORDER']

/**
 * 주문행의 fulfillment 상태(색 점) 판정 — 순수 함수
 * - 개인주문 '상태' 열(usePersonalOrder.getRowStatus)과 고객문의 페이지가 공유.
 *   양쪽 표시가 어긋나지 않도록 로직을 이 함수 한 곳에 둔다.
 * - 이 상태는 '중국 발송' 축만 본다. 쿠팡 배송 상태(결제완료~배송완료)와는 독립이며,
 *   국내 재고로 발송한 건은 여기서 미주문/전량취소여도 정상이다.
 *
 * 데이터 구조 (ft_order_items):
 *   - 세트상품은 구성품마다 행이 있다 (set_seq = 1..set_total). 입고/취소는 구성품별로,
 *     포장/출고는 대표행(set_seq=1)에만 기록되는 것이 관찰된 패턴이다.
 *   - 재주문(취소 → 다시 주문)은 같은 set_seq 의 행이 한 번 더 생긴다.
 *   → 그래서 set_seq 별로 [구매 수량 − 취소 수량] = '유효 수량'을 합산하고,
 *     세트의 유효 수량은 구성품 중 최솟값, 출고 수량은 구성품 중 최댓값으로 본다.
 *
 * 판정 순서:
 *   (카트/미주문) → 확인 필요(multi) → 전량취소(red) → 출고완료(shipped) → 포장완료(green) → 미발송(gray)
 *   - multi : 세트 구성품 일부만 취소됐거나, 유효 주문 행이 2건 이상이면서 유효 수량이 필요 수량을
 *             초과할 때 (같은 건을 두 번 보낸 중복 주문, 출고 후 또 재주문, 두 번 출고 등).
 *             취소 → 재주문 → 정상 출고/취소로 끝난 이력은 여기에 걸리지 않는다.
 *   - red   : 유효 수량이 0 이하 (모든 세대가 취소 또는 출고 후 반품).
 *   - shipped : 출고 수량이 필요 수량(qty) 또는 유효 수량 중 작은 쪽 이상.
 *             (쿠팡 수량보다 적게 유효하면 — 예: 2개 중 1개 취소 + 1개 출고 — 남은 것을 다 보낸 것으로 본다)
 *   - green : 유효 행에 포장 이력이 있음.
 *
 * @param orderId       쿠팡 주문번호 (없으면 'none')
 * @param vendorItemId  옵션 ID (복합 키 구성)
 * @param qty           쿠팡 주문 수량 (shippingCount) — 필요 수량 기준
 * @param maps          fetchFulfillmentData + fetchOrderCartKeys 결과
 */
export function deriveFulfillmentStatus(
  orderId: string | null | undefined,
  vendorItemId: string | null | undefined,
  qty: number,
  maps: FulfillmentMaps,
): FulfillmentStatus {
  return deriveFulfillmentState(orderId, vendorItemId, qty, maps).status
}

/** deriveFulfillmentState 결과 — 색 점 + 주문으로 채워질 수량 */
export interface FulfillmentState {
  status: FulfillmentStatus
  /**
   * 중국 주문(ft_order_items)으로 채워지는(이미 들어왔거나 앞으로 들어올) 수량 — 0 ~ qty
   *   - 미주문(none) · 전량취소(red) = 0
   *   - 미발송 · 포장완료 · 출고완료 = 유효 수량(구매 − 취소, qty 이내) — 일부 취소면 qty 보다 작다
   *   - 카트(곧 주문됨) = 카트에 담긴 수량(cartQtyMap 을 줬을 때, qty 이내). 안 줬으면 qty
   *   - 확인 필요(multi, 판단 불가) = qty 로 본다 — 모자란 것으로 잘못 보지 않게
   *   개인주문 [출고준비] '재고 — 미주문건만' 이 qty − coveredUnits 만큼만 재고를 배정한다.
   */
  coveredUnits: number
}

/** deriveFulfillmentStatus 와 같은 판정 + coveredUnits (판정 규칙은 위 설명) */
export function deriveFulfillmentState(
  orderId: string | null | undefined,
  vendorItemId: string | null | undefined,
  qty: number,
  maps: FulfillmentMaps,
): FulfillmentState {
  const need = Math.max(qty, 0)
  const result = (status: FulfillmentStatus, coveredUnits: number): FulfillmentState =>
    ({ status, coveredUnits: Math.min(Math.max(coveredUnits, 0), need) })

  if (!orderId) return result('none', 0)
  const key = makeFulfillmentKey(orderId, vendorItemId)

  const itemsForKey = maps.orderItemsMap.get(key)
  // ft_order_items 매칭 없음 → 카트에 있으면 '카트', 아니면 '미주문'
  if (!itemsForKey || itemsForKey.length === 0) {
    if (!maps.cartKeys.has(key)) return result('none', 0)
    // 카트에 담긴 수량을 알면 그만큼만 채워지는 것으로 본다 (모자란 만큼은 재고 몫)
    return result('cart', maps.cartQtyMap?.get(key) ?? need)
  }

  // ── 구성품(set_seq)별 합산 ─────────────────────────────────────
  type SeqAgg = { ordered: number; cancel: number; shipped: number; packedLive: number; liveRows: number }
  const bySeq = new Map<number, SeqAgg>()
  for (const oi of itemsForKey) {
    const seq = oi.set_seq ?? 1
    const a = maps.itemAggMap.get(oi.id) ?? EMPTY_AGG
    const ordered = Math.max(oi.order_qty ?? 1, 0)
    const e = bySeq.get(seq) ?? { ordered: 0, cancel: 0, shipped: 0, packedLive: 0, liveRows: 0 }
    e.ordered += ordered
    e.cancel += a.cancel
    e.shipped += a.shipped
    if (a.cancel < ordered) {           // 취소로 소진되지 않은 '유효' 행
      e.liveRows += 1
      e.packedLive += a.packed
    }
    bySeq.set(seq, e)
  }
  const seqs = Array.from(bySeq.values())
  const liveOf = (s: SeqAgg) => s.ordered - s.cancel
  const liveUnits = Math.min(...seqs.map(liveOf))       // 세트: 모든 구성품이 살아 있어야 1세트
  const maxLive = Math.max(...seqs.map(liveOf))
  const shippedUnits = Math.max(...seqs.map((s) => s.shipped))
  const liveRows = Math.max(...seqs.map((s) => s.liveRows))
  const packedLive = seqs.reduce((sum, s) => sum + s.packedLive, 0)

  // 1) 세트 구성품 간 유효 수량 불일치 (일부 구성품만 취소) → 확인 필요
  if (seqs.length > 1 && liveUnits !== maxLive) return result('multi', need)
  // 2) 유효 주문 행 2건 이상 + 유효 수량이 필요 수량 초과 → 중복 주문/중복 출고 확인 필요
  //    (한 행에 여분을 더 주문한 경우는 liveRows=1 이라 걸리지 않음)
  if (qty > 0 && liveRows >= 2 && liveUnits > qty) return result('multi', need)
  // 3) 남은 유효 수량 없음 → 전량취소
  if (liveUnits <= 0) return result('red', 0)
  // 4) 필요 수량(또는 남은 유효 수량) 출고 → 출고완료
  if (qty > 0 && shippedUnits >= Math.min(qty, liveUnits)) return result('shipped', liveUnits)
  // 5) 유효 행 포장 이력 → 포장완료
  if (packedLive > 0) return result('green', liveUnits)
  return result('gray', liveUnits)                        // 미발송
}

// ══════════════════════════════════════════════════════════════════
// 유틸: 배치 조회 (.in() URL 길이 제한 대응, 100개 단위)
// - BATCH_SIZE = 100 유지 (URL 안전)
// - 여러 배치를 Promise.all 로 병렬 실행 → RTT 1회로 단축
// - 배치마다 1000행 루프 — 한 배치의 결과가 1000행을 넘어도 잘리지 않는다 (id 순)
// ══════════════════════════════════════════════════════════════════

/**
 * @param userId  지정 시 `user_id = userId` 로 격리. 쿠팡 주문번호는 고객 단위라
 *                다른 판매 계정의 구매주문과 같은 번호를 공유할 수 있으므로,
 *                personal_order_no 로 조회할 때는 반드시 넘긴다.
 */
export async function batchInWith<T>(
  db: SupabaseClient,
  table: string,
  select: string,
  column: string,
  ids: string[],
  userId?: string,
): Promise<T[]> {
  if (ids.length === 0) return []

  // 배치 분할
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    chunks.push(ids.slice(i, i + BATCH_SIZE))
  }

  // 병렬 실행 (순차 await for-loop → Promise.all)
  const results = await Promise.all(
    chunks.map(async (chunk): Promise<T[]> => {
      const rows: T[] = []
      for (let from = 0; ; from += PAGE_SIZE) {
        let q = (db.from(table) as any).select(select).in(column, chunk)
        if (userId) q = q.eq('user_id', userId)
        const { data, error } = await q.order('id', { ascending: true }).range(from, from + PAGE_SIZE - 1)
        if (error) throw error
        const page = (data ?? []) as T[]
        rows.push(...page)
        if (page.length < PAGE_SIZE) break
      }
      return rows
    }),
  )

  return results.flat()
}

// ══════════════════════════════════════════════════════════════════
// 메인: Fulfillment 집계 데이터 조회
// ══════════════════════════════════════════════════════════════════

/**
 * 주문번호(order_id) 목록으로 fulfillment 집계 + orderItem 매핑 조회
 *
 * 매칭 키: (personal_order_no, vendor_option_id) 복합 키
 * - 같은 쿠팡 주문번호 내 여러 option 주문을 구분
 * - 재주문(cancel 후 재발주)로 여러 ft_order_items 존재 시 개별 카운트
 *
 * @param orderIds     - coupang_personal_orders.order_id 배열
 * @param orderUserId  - purchase_agent ft_users.id (si_users.order_user_id)
 * @returns
 *   - aggMap        : 복합 키 → FulfillmentAgg (여러 ft_order_items 합산 — 표의 입고/포장/취소/출고 열)
 *   - itemAggMap    : ft_order_items.id → FulfillmentAgg (행별 — deriveFulfillmentStatus 판정용)
 *   - orderItemsMap : 복합 키 → OrderItemDetail[] (드로어에 전체 전달)
 *   - reorderCountMap : set_seq=1 행이 2건 이상인 키 → 차수 ('N차' 배지)
 */
export async function fetchFulfillmentDataWith(
  db: SupabaseClient,
  orderIds: string[],
  orderUserId: string,
): Promise<{
  aggMap: Map<string, FulfillmentAgg>
  itemAggMap: Map<string, FulfillmentAgg>
  orderItemsMap: Map<string, OrderItemDetail[]>
  reorderCountMap: Map<string, number>
}> {
  const aggMap = new Map<string, FulfillmentAgg>()
  const itemAggMap = new Map<string, FulfillmentAgg>()
  const orderItemsMap = new Map<string, OrderItemDetail[]>()
  const reorderCountMap = new Map<string, number>()

  if (orderIds.length === 0 || !orderUserId) {
    return { aggMap, itemAggMap, orderItemsMap, reorderCountMap }
  }

  // ── 1) ft_order_items 조회 (personal_order_no = our order_id, user_id 격리) ──
  const orderItems = await batchInWith<OrderItemDetail>(
    db,
    'ft_order_items',
    'id, personal_order_no, vendor_option_id, set_seq, set_total, order_qty, status, item_name, option_name, product_no, item_no, order_no, 1688_order_id, created_at',
    'personal_order_no',
    orderIds,
    orderUserId,
  )

  // 복합 키(order_id + option_id) 기반 매핑
  const itemToKey = new Map<string, string>() // ft_order_items.id → key
  for (const oi of orderItems) {
    const key = makeFulfillmentKey(oi.personal_order_no, oi.vendor_option_id)
    itemToKey.set(oi.id, key)

    // 동일 키에 복수 ft_order_items 누적
    const arr = orderItemsMap.get(key) ?? []
    arr.push(oi)
    orderItemsMap.set(key, arr)
  }

  // 각 키의 OrderItemDetail 배열을 created_at 오름차순 정렬
  for (const arr of orderItemsMap.values()) {
    arr.sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))
  }

  // ── 재주문 차수 계산 ('N차' 배지) ──────────────────────────────
  // - 세트 상품(set_seq=1,2,...)은 구성품이라 중복이 아님
  // - set_seq=1 (대표행) 이 N번 나오면 N차 재주문 → reorderCountMap 에 기록
  //   (중복/이력 확인 여부는 deriveFulfillmentStatus 가 행별 집계로 판정)
  for (const [key, arr] of orderItemsMap) {
    const seq1Count = arr.filter((oi) => (oi.set_seq ?? 1) === 1).length
    if (seq1Count >= 2) reorderCountMap.set(key, seq1Count)
  }

  const itemIds = orderItems.map((oi) => oi.id)
  if (itemIds.length === 0) return { aggMap, itemAggMap, orderItemsMap, reorderCountMap }

  // ── 2) inbound + outbound 병렬 조회 (user_id 격리) ─────────────
  const [inbounds, outbounds] = await Promise.all([
    batchInWith<{
      order_item_id: string
      type: string
      quantity: number | null
    }>(db, 'ft_fulfillment_inbounds', 'order_item_id, type, quantity', 'order_item_id', itemIds, orderUserId),
    batchInWith<{
      order_item_id: string
      type: string
      quantity: number | null
      shipment_no: string | null
    }>(
      db,
      'ft_fulfillment_outbounds',
      'order_item_id, type, quantity, shipment_no',
      'order_item_id',
      itemIds,
      orderUserId,
    ),
  ])

  // ── 3) 집계: 복합 키 합산(aggMap) + 행별(itemAggMap) ───────────
  const allFulfillments = [
    ...inbounds.map((f) => ({ ...f, shipment_no: null as string | null })),
    ...outbounds,
  ]

  const bump = (entry: FulfillmentAgg, f: (typeof allFulfillments)[number]) => {
    const qty = f.quantity ?? 0
    if (f.type === 'ARRIVAL') entry.arrival += qty
    if (f.type === 'PACKED') entry.packed += qty
    if (f.type === 'CANCEL' || f.type === 'RETURN') entry.cancel += qty
    if (f.shipment_no) entry.shipped += qty
  }

  for (const f of allFulfillments) {
    const key = itemToKey.get(f.order_item_id)
    if (!key) continue

    if (!aggMap.has(key)) aggMap.set(key, { ...EMPTY_AGG })
    bump(aggMap.get(key)!, f)

    if (!itemAggMap.has(f.order_item_id)) itemAggMap.set(f.order_item_id, { ...EMPTY_AGG })
    bump(itemAggMap.get(f.order_item_id)!, f)
  }

  return { aggMap, itemAggMap, orderItemsMap, reorderCountMap }
}

// ══════════════════════════════════════════════════════════════════
// 카트(ORDER) 매칭 키 조회
//   - 지정한 상태(ft_carts.status)의 카트에 담긴 ft_cart_items 를
//     fulfillment 와 동일한 복합 키(personal_order_no|vendor_option_id)로 매핑.
//   - 개인주문 행이 '미주문(none)' 이면서 이 키에 해당하면 '카트(🛒)' 로 표시.
//   - 매칭 근거: sendPersonalOrdersPre 가 personal_order_no ← order_id,
//     vendor_option_id ← vendor_item_id 로 저장 (orderSendService.ts).
// ══════════════════════════════════════════════════════════════════

/**
 * 지정한 상태의 카트에 담긴 개인주문 행 — 복합 키 → 담긴 수량
 *
 * 수량은 세트 대표행(set_seq 가 없거나 1)의 order_qty 만 더한다 — 세트는 구성품마다 행이 있고
 * 구성품 수량이 모두 같아서, 전부 더하면 구성품 수만큼 부풀려진다. 같은 줄이 여러 카트에 있으면 합친다.
 *
 * @param orderIds     - coupang_personal_orders.order_id 배열 (현재 로드된 주문)
 * @param orderUserId  - purchase_agent ft_users.id (= si_users.order_user_id)
 * @param statuses     - 대상 카트 상태 (기본 ['ORDER']=주문대기. 담긴 줄 전부는 PENDING_CART_STATUSES)
 * @returns Map<`${personal_order_no}|${vendor_option_id ?? ''}`, 수량>
 */
export async function fetchOrderCartQtyWith(
  db: SupabaseClient,
  orderIds: string[],
  orderUserId: string,
  statuses: readonly string[] = ['ORDER'],
): Promise<Map<string, number>> {
  const keys = new Map<string, number>()
  if (!orderUserId || orderIds.length === 0) return keys

  // ── 1) 대상 상태 카트 id 조회 (전 구간 페이지네이션 루프) ──
  const cartIds: string[] = []
  let from = 0
  while (true) {
    const { data, error } = await (db.from('ft_carts') as any)
      .select('id')
      .eq('user_id', orderUserId)
      .in('status', [...statuses])
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) {
      console.error('[fetchOrderCartKeys:ft_carts]', error)
      throw error
    }
    if (data) cartIds.push(...(data as { id: string }[]).map((r) => r.id))
    if (!data || data.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }
  if (cartIds.length === 0) return keys

  // ── 2) 해당 카트의 cart_items 조회 ──
  //   - cart_id 인덱스 활용 위해 BATCH_SIZE(100) 단위 .in() 분할
  //   - 각 배치마다 PAGE_SIZE 페이지네이션 루프 (대량 대응, CLAUDE.md 룰 5)
  //   - 현재 로드된 주문(orderIdSet) 에 해당하는 행만 키로 채택
  const orderIdSet = new Set(orderIds)
  for (let i = 0; i < cartIds.length; i += BATCH_SIZE) {
    const chunk = cartIds.slice(i, i + BATCH_SIZE)
    let pageFrom = 0
    while (true) {
      const { data, error } = await (db.from('ft_cart_items') as any)
        .select('personal_order_no, vendor_option_id, order_qty, set_seq')
        .eq('user_id', orderUserId)
        .in('cart_id', chunk)
        .order('id', { ascending: true })
        .range(pageFrom, pageFrom + PAGE_SIZE - 1)
      if (error) {
        console.error('[fetchOrderCartKeys:ft_cart_items]', error)
        throw error
      }
      const rows = (data ?? []) as {
        personal_order_no: string | null
        vendor_option_id: string | null
        order_qty: number | null
        set_seq: number | null
      }[]
      for (const ci of rows) {
        if (!ci.personal_order_no) continue
        if (!orderIdSet.has(ci.personal_order_no)) continue
        const key = makeFulfillmentKey(ci.personal_order_no, ci.vendor_option_id)
        // 세트 구성품(set_seq 2 이상)은 키만 잡고 수량은 더하지 않는다
        const isLeadRow = ci.set_seq == null || ci.set_seq === 1
        keys.set(key, (keys.get(key) ?? 0) + (isLeadRow ? Math.max(ci.order_qty ?? 0, 0) : 0))
      }
      if (rows.length < PAGE_SIZE) break
      pageFrom += PAGE_SIZE
    }
  }

  return keys
}

/**
 * 지정한 상태의 카트에 담긴 개인주문 행의 복합 키 집합 (수량이 필요 없을 때)
 * @returns Set<`${personal_order_no}|${vendor_option_id ?? ''}`>
 */
export async function fetchOrderCartKeysWith(
  db: SupabaseClient,
  orderIds: string[],
  orderUserId: string,
  statuses: readonly string[] = ['ORDER'],
): Promise<Set<string>> {
  return new Set((await fetchOrderCartQtyWith(db, orderIds, orderUserId, statuses)).keys())
}
