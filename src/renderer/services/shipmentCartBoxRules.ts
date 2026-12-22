/* ================================================================
   출고리스트(PC) › 출고박스 — 보기 · 일괄 이동 규칙 (순수 함수)
   - 한 줄의 배분 계산은 outboundCartRules.planBoxMove 하나를 쓴다
   - DB 를 부르지 않는다. 상태 · 저장은 pages/useShipmentCartBoxes.ts
   ================================================================ */

import type { OutboundCartBox, OutboundCartItem, OutboundItemBoxesEntry } from '../types/outboundCart'
import { planBoxMove, unboxedQtyOf } from './outboundCartRules'

// ══════════════════════════════════════════════════════════════════
// 보는 범위
// ══════════════════════════════════════════════════════════════════

/** 전체 · 미배정(찾았지만 박스에 없는 수량) · 박스 번호 */
export type BoxView = 'all' | 'unboxed' | number

/** 표의 한 줄 — qty 는 보는 범위의 수량 (전체 = 찾은 수량, 대기면 null) */
export interface BoxViewRow {
  item: OutboundCartItem
  qty: number | null
}

const qtyInBox = (item: OutboundCartItem, boxNo: number): number =>
  item.boxes.find((box) => box.box_no === boxNo)?.qty ?? 0

/** 보는 범위의 줄 (박스 · 미배정이면 그 수량이 있는 줄만) */
export function rowsInView(items: readonly OutboundCartItem[], view: BoxView): BoxViewRow[] {
  if (view === 'all') return items.map((item) => ({ item, qty: item.picked_qty }))
  return items
    .map((item) => ({ item, qty: view === 'unboxed' ? unboxedQtyOf(item) : qtyInBox(item, view) }))
    .filter((row) => row.qty > 0)
}

// ══════════════════════════════════════════════════════════════════
// 박스 줄 요약
// ══════════════════════════════════════════════════════════════════

export interface BoxSummary {
  boxNo: number
  /** 상품 종류 수 (바코드 기준 — 같은 상품이 두 위치에서 와도 1종) */
  kindCount: number
  qty: number
}

export interface BoxOverview {
  boxes: BoxSummary[]
  unboxedQty: number
}

/** 박스마다 담긴 종류 · 수량 (번호 순, 빈 박스는 0) + 미배정 수량 */
export function summarizeBoxes(
  boxes: readonly OutboundCartBox[],
  items: readonly OutboundCartItem[],
): BoxOverview {
  const byBox = new Map(boxes.map((box) => [box.box_no, { barcodes: new Set<string>(), qty: 0 }]))
  let unboxedQty = 0
  for (const item of items) {
    unboxedQty += unboxedQtyOf(item)
    for (const { box_no: boxNo, qty } of item.boxes) {
      // 박스 목록보다 줄을 늦게 읽었으면 목록에 없는 번호가 있을 수 있다
      const entry = byBox.get(boxNo) ?? { barcodes: new Set<string>(), qty: 0 }
      entry.barcodes.add(item.barcode)
      entry.qty += qty
      byBox.set(boxNo, entry)
    }
  }
  return {
    boxes: [...byBox]
      .map(([boxNo, { barcodes, qty }]) => ({ boxNo, kindCount: barcodes.size, qty }))
      .sort((a, b) => a.boxNo - b.boxNo),
    unboxedQty,
  }
}

// ══════════════════════════════════════════════════════════════════
// 여러 줄 한꺼번에 옮기기
// ══════════════════════════════════════════════════════════════════

export interface BulkBoxMovePlan {
  entries: OutboundItemBoxesEntry[]
  /** 찾은 수량이 없어(대기 · 없음) 건너뛴 줄 수 */
  skippedNotPicked: number
  /** 이미 그 박스에 다 있어 바꿀 것이 없는 줄 수 */
  skippedSame: number
}

/**
 * 고른 줄들을 toBox 로 — 옮기는 수량은 보는 범위에 따라 다르다.
 *   전체 = 찾은 수량 전부 (다른 박스에 있던 것도) · 미배정 = 미배정 수량 · 박스 A = A 의 수량 전부
 */
export function planBulkBoxMove(
  items: readonly OutboundCartItem[],
  view: BoxView,
  toBox: number,
): BulkBoxMovePlan {
  const plan: BulkBoxMovePlan = { entries: [], skippedNotPicked: 0, skippedSame: 0 }
  for (const item of items) {
    const pickedQty = item.picked_qty ?? 0
    if (pickedQty === 0) {
      plan.skippedNotPicked += 1
      continue
    }
    const movingQty = view === 'all'
      ? pickedQty - qtyInBox(item, toBox)
      : view === 'unboxed' ? unboxedQtyOf(item) : view === toBox ? 0 : qtyInBox(item, view)
    if (movingQty === 0) {
      plan.skippedSame += 1
      continue
    }
    plan.entries.push({
      itemId: item.id,
      expectedPickedQty: pickedQty,
      boxes: view === 'all'
        ? planBoxMove({ picked_qty: pickedQty, boxes: [] }, null, toBox, pickedQty)
        : planBoxMove(item, view === 'unboxed' ? null : view, toBox, movingQty),
    })
  }
  return plan
}

/** 찾은 수량과 박스 배분이 같은가 — 화면이 본 줄이 지금도 그대로인지 볼 때 */
export function isSameBoxing(
  a: Pick<OutboundCartItem, 'picked_qty' | 'boxes'>,
  b: Pick<OutboundCartItem, 'picked_qty' | 'boxes'>,
): boolean {
  return a.picked_qty === b.picked_qty
    && a.boxes.length === b.boxes.length
    && a.boxes.every((box, i) => box.box_no === b.boxes[i].box_no && box.qty === b.boxes[i].qty)
}
