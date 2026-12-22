/* ================================================================
   출고 카트 — 규칙 (순수 함수)
   - DB 를 부르지 않는다. 조회 · 저장은 outboundCartService.ts
   - 예약 · 차감 규칙은 docs/sql/2026-12-22_si_outbound_carts.sql 의
     si_outbound_cart_add · si_outbound_cart_deduct 와 같아야 한다 (한쪽만 고치지 않는다)
   - 재고 키는 다른 재고 화면과 같다: (위치 + 바코드), 앞뒤 공백 제거 (stockKeyOf)
   ================================================================ */

import type { RgItem } from '../types/purchase'
import type {
  OutboundAllocation,
  OutboundAllocationLine,
  OutboundAllocationPlan,
  OutboundCart,
  OutboundCartItem,
  OutboundCartLineInput,
  OutboundExcludedRow,
  OutboundItemBox,
  OutboundPickStatus,
  OutboundQtyLine,
  OutboundRequest,
  OutboundRgUpdate,
  OutboundStockCheckLine,
  OutboundStockInput,
  OutboundStockShortage,
} from '../types/outboundCart'
import { stockKeyOf } from './stockImportService'

/** 서로 다른 출고요청을 잇는 글자 — si_outbound_cart_add 와 같다 */
const SHIP_NOTE_SEPARATOR = ' / '

// ══════════════════════════════════════════════════════════════════
// 줄의 수량 · 상태
// ══════════════════════════════════════════════════════════════════

/**
 * 재고에서 뺄 수량 = 배정 수량 그대로 (찾음 · 부족 · 없음 · 대기 모두).
 *   처리 상태와 찾은 수량은 기록일 뿐이다 — 배정했는데 못 찾은 상품은 그 위치에 없는 것이므로
 *   재고에서도 빠져야 한다. si_outbound_cart_deduct 의 v_need 와 같은 식.
 */
export const deductQtyOf = (line: OutboundQtyLine): number => line.alloc_qty

/** 차감 전 줄이 잡아 둔(예약) 수량 — si_outbound_cart_add 의 v_reserved 와 같은 식 (차감 수량과 같다) */
export const reservedQtyOf = (line: OutboundQtyLine): number => deductQtyOf(line)

/**
 * 찾은 수량 → 처리 상태 (DB 제약 si_outbound_cart_items_pick_check 와 같다).
 *   null → null(대기) · 배정 수량 → FOUND · 0 → NONE · 그 사이 → SHORT
 *   0 ~ 배정 수량의 정수가 아니면 throw — DB 가 거절할 값을 보내지 않는다.
 */
export function pickStatusOf(pickedQty: number | null, allocQty: number): OutboundPickStatus | null {
  if (pickedQty === null) return null
  if (!Number.isInteger(pickedQty) || pickedQty < 0 || pickedQty > allocQty) {
    throw new RangeError(`찾은 수량은 0 ~ ${allocQty} 사이의 정수여야 합니다 (입력 ${pickedQty})`)
  }
  if (pickedQty === allocQty) return 'FOUND'
  return pickedQty === 0 ? 'NONE' : 'SHORT'
}

// ══════════════════════════════════════════════════════════════════
// 박스 배분 (한 줄의 찾은 수량을 여러 박스에 나눠 담는다)
// ══════════════════════════════════════════════════════════════════

/** 박스에 담은 수량 합 */
export const boxedQtyOf = (item: Pick<OutboundCartItem, 'boxes'>): number =>
  item.boxes.reduce((sum, box) => sum + box.qty, 0)

/** 미배정 수량 = 찾은 수량 − 박스 수량 합 (0 이상) */
export const unboxedQtyOf = (item: Pick<OutboundCartItem, 'picked_qty' | 'boxes'>): number =>
  Math.max((item.picked_qty ?? 0) - boxedQtyOf(item), 0)

/**
 * 수량을 옮긴 뒤 이 줄의 새 배분 전체 (box_no 오름차순, 0개인 박스는 뺀다).
 *   fromBox null = 미배정에서 · toBox null = 박스에서 빼서 미배정으로. 같은 곳으로 옮기면 그대로다.
 *   qty 가 1 이상의 정수가 아니거나 옮길 수 있는 수량을 넘으면 RangeError.
 */
export function planBoxMove(
  item: Pick<OutboundCartItem, 'picked_qty' | 'boxes'>,
  fromBox: number | null,
  toBox: number | null,
  qty: number,
): OutboundItemBox[] {
  if (toBox !== null && (!Number.isInteger(toBox) || toBox < 1)) {
    throw new RangeError('박스 번호는 1 이상의 정수여야 합니다')
  }
  const qtyByBox = new Map(item.boxes.map((box) => [box.box_no, box.qty]))
  const movable = fromBox === null ? unboxedQtyOf(item) : qtyByBox.get(fromBox) ?? 0
  if (!Number.isInteger(qty) || qty < 1 || qty > movable) {
    throw new RangeError(`옮길 수 있는 수량은 ${movable}개까지입니다 (입력 ${qty})`)
  }

  if (fromBox !== null) qtyByBox.set(fromBox, movable - qty)
  if (toBox !== null) qtyByBox.set(toBox, (qtyByBox.get(toBox) ?? 0) + qty)
  return [...qtyByBox]
    .filter(([, boxQty]) => boxQty > 0)
    .map(([box_no, boxQty]) => ({ box_no, qty: boxQty }))
    .sort((a, b) => a.box_no - b.box_no)
}

// ══════════════════════════════════════════════════════════════════
// 차감 전 재고 확인
// ══════════════════════════════════════════════════════════════════

/**
 * 지금 차감하면 재고가 모자란 줄 — 줄 id → { 필요 수량, 그 차례에 남은 재고 }.
 *   si_outbound_cart_deduct 와 같은 판정: line_seq 순으로 (위치 + 바코드) 재고에서 차례로 뺀다.
 *   다른 카트의 예약은 보지 않는다 (DB 도 차감할 때는 보지 않는다).
 *   DB 는 첫 부족 줄에서 멈추지만 여기는 끝까지 본다 — 모자란 줄은 남은 재고를 다 쓴 것으로 친다.
 *   stockByKey: stockKeyOf(위치, 바코드) → 재고 합
 */
export function findStockShortages(
  lines: readonly OutboundStockCheckLine[],
  stockByKey: ReadonlyMap<string, number>,
): Map<string, OutboundStockShortage> {
  const leftByKey = new Map<string, number>()
  const shortages = new Map<string, OutboundStockShortage>()

  for (const line of [...lines].sort((a, b) => a.line_seq - b.line_seq)) {
    const neededQty = deductQtyOf(line)
    if (line.deducted_at !== null || neededQty <= 0) continue
    const key = stockKeyOf(line.location, line.barcode)
    const availableQty = leftByKey.get(key) ?? Math.max(stockByKey.get(key) ?? 0, 0)
    if (availableQty < neededQty) shortages.set(line.id, { neededQty, availableQty })
    leftByKey.set(key, Math.max(availableQty - neededQty, 0))
  }
  return shortages
}

// ══════════════════════════════════════════════════════════════════
// 출고 요청 모으기 (사입 화면 행 → 바코드 묶음)
// ══════════════════════════════════════════════════════════════════

/** 출고요청 잇기 — 빈 글 · 이미 있는 글은 더하지 않는다 */
function joinShipNote(current: string | null, note: string | null | undefined): string | null {
  const added = (note ?? '').trim()
  if (!added) return current
  if (!current) return added
  return current.split(SHIP_NOTE_SEPARATOR).includes(added) ? current : current + SHIP_NOTE_SEPARATOR + added
}

/** 출고 수량이 있는 행인가 (화면 '출고' 열 = in_qty) */
export const hasOutboundQty = (item: RgItem): boolean => (item.in_qty ?? 0) > 0

/**
 * 출고 수량이 있는 행을 바코드 단위로 묶는다 (순서 = 화면 순서, 첫 행 기준).
 *   sizeByOptionId: 옵션 ID → 쿠팡사이즈 (없으면 null 로 둔다)
 */
export function collectOutboundRequests(
  items: readonly RgItem[],
  sizeByOptionId: ReadonlyMap<string, string> = new Map(),
): { requests: OutboundRequest[]; excluded: OutboundExcludedRow[] } {
  const byBarcode = new Map<string, OutboundRequest>()
  const excluded: OutboundExcludedRow[] = []

  for (const item of items) {
    if (!hasOutboundQty(item)) continue
    const qty = item.in_qty ?? 0
    const barcode = (item.barcode ?? '').trim()

    // ── 담을 수 없는 행 ──
    if (!barcode || !item.id) {
      excluded.push({
        rgItemId: item.id ?? null,
        itemName: item.seller_product_name,
        optionName: item.option_name,
        qty,
        reason: barcode ? '행 번호 없음' : '바코드 없음',
      })
      continue
    }

    // ── 같은 바코드는 한 요청으로 ──
    const found = byBarcode.get(barcode)
    if (found) {
      found.qty += qty
      found.sources.push({ rgItemId: item.id, qty })
      found.shipNote = joinShipNote(found.shipNote, item.ship_note)
      continue
    }
    byBarcode.set(barcode, {
      barcode,
      qty,
      sources: [{ rgItemId: item.id, qty }],
      itemName: item.seller_product_name,
      optionName: item.option_name,
      imgUrl: item.img_url,
      vendorItemId: item.vendor_item_id,
      coupangShipmentSize: item.vendor_item_id ? sizeByOptionId.get(item.vendor_item_id) ?? null : null,
      shipNote: joinShipNote(null, item.ship_note),
    })
  }

  return { requests: [...byBarcode.values()], excluded }
}

// ══════════════════════════════════════════════════════════════════
// 배정
// ══════════════════════════════════════════════════════════════════

/** 위치 순 — 숫자는 크기대로 (A-2 < A-10). 같다고 나오면(A-1 · A-01) 글자 순으로 고정 */
export function compareLocation(a: string, b: string): number {
  return a.localeCompare(b, 'ko', { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0)
}

/**
 * 요청마다 그 바코드의 재고를 위치 순으로 채운다.
 *   출고 가능 = 재고(같은 위치 + 바코드 행의 합) − 예약 − 이번 계산에서 이미 쓴 수량
 */
export function allocateOutbound(
  requests: readonly OutboundRequest[],
  stocks: readonly OutboundStockInput[],
  reservedByKey: ReadonlyMap<string, number>,
): OutboundAllocationPlan {
  // ── 재고 색인: 바코드 → 위치 → 수량 합 ──
  const stockByBarcode = new Map<string, Map<string, number>>()
  for (const stock of stocks) {
    const barcode = (stock.barcode ?? '').trim()
    if (!barcode) continue
    const location = (stock.location ?? '').trim()
    const byLocation = stockByBarcode.get(barcode) ?? new Map<string, number>()
    byLocation.set(location, (byLocation.get(location) ?? 0) + (stock.qty ?? 0))
    stockByBarcode.set(barcode, byLocation)
  }

  // ── 요청 순서대로 배정 ──
  const usedByKey = new Map<string, number>()
  const plan: OutboundAllocationPlan = { allocations: [], requestedQty: 0, allocatedQty: 0, shortageQty: 0 }

  for (const request of requests) {
    const locations = [...(stockByBarcode.get(request.barcode) ?? new Map<string, number>())]
      .sort(([a], [b]) => compareLocation(a, b))

    const lines: OutboundAllocationLine[] = []
    let left = request.qty
    let totalStockQty = 0
    let totalReservedQty = 0

    for (const [location, stockQty] of locations) {
      const key = stockKeyOf(location, request.barcode)
      const reservedQty = reservedByKey.get(key) ?? 0
      const used = usedByKey.get(key) ?? 0
      totalStockQty += stockQty
      totalReservedQty += reservedQty

      const allocQty = Math.min(left, Math.max(stockQty - reservedQty - used, 0))
      if (allocQty <= 0) continue
      lines.push({ location, stockQty, reservedQty, allocQty })
      usedByKey.set(key, used + allocQty)
      left -= allocQty
    }

    const allocated = request.qty - left
    plan.allocations.push({ request, lines, allocated, shortage: left, totalStockQty, totalReservedQty })
    plan.requestedQty += request.qty
    plan.allocatedQty += allocated
    plan.shortageQty += left
  }

  return plan
}

// ══════════════════════════════════════════════════════════════════
// 배정 계획 → DB 함수에 보낼 값
// ══════════════════════════════════════════════════════════════════

/** si_outbound_cart_add 의 p_lines — 위치 순 → 바코드 순 (창고를 도는 순서) */
export function buildCartLines(plan: OutboundAllocationPlan): OutboundCartLineInput[] {
  return plan.allocations
    .flatMap(({ request, lines }) => lines.map((line): OutboundCartLineInput => ({
      barcode: request.barcode,
      location: line.location,
      qty: line.allocQty,
      item_name: request.itemName,
      option_name: request.optionName,
      img_url: request.imgUrl,
      vendor_item_id: request.vendorItemId,
      coupang_shipment_size: request.coupangShipmentSize,
      ship_note: request.shipNote,
    })))
    .sort((a, b) => compareLocation(a.location, b.location) || compareLocation(a.barcode, b.barcode))
}

/** 요청 하나 — 배정 수량을 출처 행 순서대로 채우고, 각 행에 남길 출고 수량을 정한다 */
function rgUpdatesOf({ request, allocated }: OutboundAllocation): OutboundRgUpdate[] {
  const updates: OutboundRgUpdate[] = []
  let left = allocated
  for (const source of request.sources) {
    const taken = Math.min(left, source.qty)
    if (taken <= 0) break   // 하나도 못 채운 행은 그대로 둔다
    updates.push({ id: source.rgItemId, in_qty: taken === source.qty ? null : source.qty - taken })
    left -= taken
  }
  return updates
}

/** si_outbound_cart_add 의 p_rg_updates — 전부 채운 행 null · 일부만 채운 행 남은 수량 */
export const buildRgUpdates = (plan: OutboundAllocationPlan): OutboundRgUpdate[] =>
  plan.allocations.flatMap(rgUpdatesOf)

// ══════════════════════════════════════════════════════════════════
// 표시
// ══════════════════════════════════════════════════════════════════

/** 카트 표시명 — 이름 · 만든 날 (이 PC 의 날짜) */
export function outboundCartLabel(cart: Pick<OutboundCart, 'cart_name' | 'created_at'>): string {
  const d = new Date(cart.created_at)
  if (Number.isNaN(d.getTime())) return cart.cart_name
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${cart.cart_name} · ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
