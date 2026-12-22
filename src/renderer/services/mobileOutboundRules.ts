/* ================================================================
   모바일 출고리스트 — 화면 규칙 (순수 함수)
   - DB 를 부르지 않는다. 조회 · 저장은 outboundCartService.ts,
     화면 상태는 pages/useMobileOutbound.ts
   - 처리 상태(찾음 · 부족 · 없음)의 기준은 outboundCartRules.pickStatusOf 하나다
   ================================================================ */

import type {
  OutboundCart,
  OutboundCartItem,
  OutboundCartProgress,
  OutboundItemBox,
} from '../types/outboundCart'
import { OutboundCartNetworkError } from './outboundCartErrors'
import { compareLocation, pickStatusOf, unboxedQtyOf } from './outboundCartRules'

// ══════════════════════════════════════════════════════════════════
// 카드 순서 · 진행 집계
// ══════════════════════════════════════════════════════════════════

/** 창고를 도는 순서 — 위치 순, 같은 위치는 카트에 넣은 순서 */
export function sortItemsForPicking(items: readonly OutboundCartItem[]): OutboundCartItem[] {
  return [...items].sort((a, b) => compareLocation(a.location, b.location) || a.line_seq - b.line_seq)
}

/** 덱 하나의 진행 요약 */
export interface DeckSummary {
  total: number
  found: number
  short: number
  none: number
  /** 처리한 줄 수 (찾음 + 부족 + 없음) */
  done: number
  left: number
  /** 부족 · 없음 줄에서 못 찾은 수량 합 */
  missingQty: number
}

type PickLine = Pick<OutboundCartItem, 'pick_status' | 'picked_qty' | 'alloc_qty'>

export function summarizeDeck(items: readonly PickLine[]): DeckSummary {
  const summary: DeckSummary = {
    total: items.length, found: 0, short: 0, none: 0, done: 0, left: 0, missingQty: 0,
  }
  for (const item of items) {
    if (item.pick_status === null) continue
    if (item.pick_status === 'FOUND') summary.found += 1
    else {
      if (item.pick_status === 'SHORT') summary.short += 1
      else summary.none += 1
      summary.missingQty += item.alloc_qty - (item.picked_qty ?? 0)
    }
  }
  summary.done = summary.found + summary.short + summary.none
  summary.left = summary.total - summary.done
  return summary
}

/** 첫 미처리 카드 — 없으면 완료 카드 자리(items.length) */
export function findFirstPending(items: readonly Pick<OutboundCartItem, 'pick_status'>[]): number {
  return findNextPending(items, -1)
}

/** from 다음의 미처리 카드 — 뒤쪽에 없으면 완료 카드 자리(items.length). 앞에 남은 카드는 완료 카드가 알린다 */
export function findNextPending(
  items: readonly Pick<OutboundCartItem, 'pick_status'>[],
  from: number,
): number {
  for (let i = from + 1; i < items.length; i += 1) {
    if (items[i].pick_status === null) return i
  }
  return items.length
}

/**
 * 다시 읽은 뒤 보여 줄 카드 자리 — 보던 줄이 남아 있으면 그 줄, 없으면 같은 자리.
 *   완료 카드(prevItemId = null)를 보고 있었으면 완료 카드 그대로.
 */
export function relocateIndex(
  items: readonly Pick<OutboundCartItem, 'id'>[],
  prevItemId: string | null,
  prevIndex: number,
): number {
  if (prevItemId === null) return items.length
  const found = items.findIndex((item) => item.id === prevItemId)
  return found >= 0 ? found : Math.min(prevIndex, items.length)
}

// ══════════════════════════════════════════════════════════════════
// 카트 목록
// ══════════════════════════════════════════════════════════════════

export interface MobileCart {
  cart: OutboundCart
  progress: OutboundCartProgress
}

/** 미처리 줄 수 */
export const cartLeft = ({ progress }: MobileCart): number =>
  Math.max(progress.lineCount - progress.doneCount, 0)

/** 줄이 있고 전부 처리한 카트 */
export const isCartDone = (entry: MobileCart): boolean =>
  entry.progress.lineCount > 0 && cartLeft(entry) === 0

/** 목록에서 처음 나오는 미처리 카트 (줄이 없는 카트는 건너뛴다) */
export const findNextPendingCart = (carts: readonly MobileCart[]): MobileCart | null =>
  carts.find((entry) => cartLeft(entry) > 0) ?? null

// ══════════════════════════════════════════════════════════════════
// 출고박스
// ══════════════════════════════════════════════════════════════════

/** 박스 번호의 시작 */
export const FIRST_BOX_NO = 1

const isBoxNo = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= FIRST_BOX_NO

type BoxedLine = Pick<OutboundCartItem, 'boxes'>

/** 박스 번호 합치기 — 겹치지 않게, 번호 순 */
export const mergeBoxNos = (...lists: readonly (readonly number[])[]): number[] =>
  [...new Set(lists.flat())].sort((a, b) => a - b)

/** 줄들이 쓰고 있는 박스 번호 */
export const boxNosOf = (items: readonly BoxedLine[]): number[] =>
  mergeBoxNos(items.flatMap((item) => item.boxes.map((box) => box.box_no)))

/**
 * 지금 담는 박스 — 이 폰에 기억한 번호 → 카트의 가장 큰 박스 → 1.
 *   카트에 없는 번호여도 된다 (그 번호로 처음 처리할 때 DB 가 박스를 만든다).
 */
export function resolveCurrentBox(boxNos: readonly number[], remembered: number | undefined): number {
  if (isBoxNo(remembered)) return remembered
  return Math.max(FIRST_BOX_NO, ...boxNos)
}

/** 박스 하나에 담긴 것 (boxNo null = 찾았지만 박스에 안 담은 '미배정') */
export interface BoxContent {
  boxNo: number | null
  /** 상품 종류 수 (바코드 기준 — 같은 상품이 여러 위치에서 와도 1) */
  kindCount: number
  qty: number
}

/** 박스별 담긴 종류 · 개수 — 빈 박스도 0 으로 나온다. 미배정이 있으면 맨 끝 */
export function summarizeBoxes(
  items: readonly OutboundCartItem[],
  boxNos: readonly number[],
): BoxContent[] {
  const contentOf = (boxNo: number | null, qtyOf: (item: OutboundCartItem) => number): BoxContent => {
    const barcodes = new Set<string>()
    let qty = 0
    for (const item of items) {
      const itemQty = qtyOf(item)
      if (itemQty <= 0) continue
      barcodes.add(item.barcode)
      qty += itemQty
    }
    return { boxNo, kindCount: barcodes.size, qty }
  }
  const contents = mergeBoxNos(boxNos, boxNosOf(items)).map((boxNo) => contentOf(
    boxNo,
    (item) => item.boxes.find((box) => box.box_no === boxNo)?.qty ?? 0,
  ))
  const unboxed = contentOf(null, unboxedQtyOf)
  return unboxed.qty > 0 ? [...contents, unboxed] : contents
}

/** 줄 하나가 담긴 곳 — 박스 번호 순, 미배정이 있으면 맨 끝. 대기 · 없음 줄은 비어 있다 */
export function boxPartsOf(item: OutboundCartItem): { boxNo: number | null; qty: number }[] {
  const parts: { boxNo: number | null; qty: number }[] = item.boxes.map((box) => ({ boxNo: box.box_no, qty: box.qty }))
  const unboxed = unboxedQtyOf(item)
  return unboxed > 0 ? [...parts, { boxNo: null, qty: unboxed }] : parts
}

/** 박스 이동 시트에서 고르는 곳 — 번호 · 새 박스 · 박스에서 빼기(미배정으로) */
export type BoxMoveTarget = number | 'new' | 'unbox'

/** '📦 2' · '미배정' */
export const boxText = (boxNo: number | null): string => (boxNo === null ? '미배정' : `📦 ${boxNo}`)

// ── 이 폰에 기억하는 현재 박스 (카트 id → 박스 번호) ──

export type BoxMemory = Record<string, number>

/** localStorage 글자 → 기억값. 깨진 값은 버린다 */
export function parseBoxMemory(raw: string | null): BoxMemory {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] => isBoxNo(entry[1])),
    )
  } catch {
    return {}
  }
}

/** 차감이 끝났거나 지워진 카트의 기억은 버린다 */
export function pruneBoxMemory(memory: BoxMemory, openCartIds: readonly string[]): BoxMemory {
  const open = new Set(openCartIds)
  return Object.fromEntries(Object.entries(memory).filter(([cartId]) => open.has(cartId)))
}

// ══════════════════════════════════════════════════════════════════
// 부족 키패드
// ══════════════════════════════════════════════════════════════════

/** clear = 전부 지우기 · back = 한 자리 지우기 */
export type PadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'clear' | 'back'

export const PAD_KEYS: readonly PadKey[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back']

/** 키 하나를 누른 결과 — 배정 수량을 넘는 자리는 받지 않는다(rejected) */
export function pressPadKey(value: string, key: PadKey, max: number): { value: string; rejected: boolean } {
  if (key === 'clear') return { value: '', rejected: false }
  if (key === 'back') return { value: value.slice(0, -1), rejected: false }
  const next = Number((value === '0' ? '' : value) + key)
  return next > max ? { value, rejected: true } : { value: String(next), rejected: false }
}

/** 키패드 글자 → 찾은 수량. 비었거나 0 ~ max 의 정수가 아니면 null */
export function parsePadQty(value: string, max: number): number | null {
  if (!/^\d+$/.test(value)) return null
  const qty = Number(value)
  return qty <= max ? qty : null
}

// ══════════════════════════════════════════════════════════════════
// 저장 결과 확인
// ══════════════════════════════════════════════════════════════════

/** 줄 처리 한 번의 값 (pickedQty null = 대기로 되돌림, boxNo = 지금 담는 박스) */
export interface PickMark {
  pickedQty: number | null
  boxNo: number | null
}

/**
 * 찾은 수량이 바뀐 뒤의 박스 배분 — si_outbound_cart_mark 와 같은 규칙 (한쪽만 고치지 않는다).
 *   대기 · 없음 → 모두 비움 / 담은 것이 더 많으면 번호가 큰 박스부터 줄임 /
 *   모자라면 모자란 만큼(미배정이던 것까지) 지금 담는 박스에
 */
export function rebalanceBoxes(
  boxes: readonly OutboundItemBox[],
  pickedQty: number | null,
  boxNo: number | null,
): OutboundItemBox[] {
  if (!pickedQty) return []
  const next = [...boxes].sort((a, b) => a.box_no - b.box_no).map((box) => ({ ...box }))
  const diff = pickedQty - next.reduce((sum, box) => sum + box.qty, 0)

  if (diff < 0) {
    let over = -diff
    for (let i = next.length - 1; i >= 0 && over > 0; i -= 1) {
      const take = Math.min(next[i].qty, over)
      next[i].qty -= take
      over -= take
    }
    return next.filter((box) => box.qty > 0)
  }
  if (diff > 0 && boxNo !== null) {
    const target = next.find((box) => box.box_no === boxNo)
    if (target) target.qty += diff
    else next.push({ box_no: boxNo, qty: diff })
    next.sort((a, b) => a.box_no - b.box_no)
  }
  return next
}

/** 처리한 모습의 줄 — 저장이 끝나기 전에 화면에 먼저 보여 준다 (si_outbound_cart_mark 의 결과와 같다) */
export function applyMark(
  item: OutboundCartItem,
  mark: PickMark,
  by: string | null,
  at: string,
): OutboundCartItem {
  const status = pickStatusOf(mark.pickedQty, item.alloc_qty)
  const boxes = rebalanceBoxes(item.boxes, mark.pickedQty, mark.boxNo)
  return status === null
    ? { ...item, pick_status: null, picked_qty: null, picked_by: null, picked_at: null, boxes }
    : { ...item, pick_status: status, picked_qty: mark.pickedQty, picked_by: by, picked_at: at, boxes }
}

type PickedLine = Pick<OutboundCartItem, 'alloc_qty' | 'pick_status' | 'picked_qty' | 'boxes'>

/** 두 줄의 처리 값 · 박스 배분이 같은가 — 응답을 못 받은 저장이 실제로 반영됐는지 볼 때 */
export function isSamePick(a: PickedLine, b: PickedLine): boolean {
  return a.alloc_qty === b.alloc_qty
    && a.pick_status === b.pick_status
    && a.picked_qty === b.picked_qty
    && a.boxes.length === b.boxes.length
    && a.boxes.every((box) => b.boxes.some((other) => other.box_no === box.box_no && other.qty === box.qty))
}

/**
 * 서버에 닿지 못한 오류인가 (연결 끊김 · 응답 없음) — 같은 값으로 다시 보내도 되는 오류.
 *   서비스가 종류로 알려 준다 (OutboundCartNetworkError — 문구로 가르지 않는다).
 *   TypeError 는 supabase 가 잡지 못하고 그대로 올라온 fetch 실패.
 */
export const isNetworkError = (e: unknown): boolean =>
  e instanceof OutboundCartNetworkError || e instanceof TypeError

// ══════════════════════════════════════════════════════════════════
// 표시
// ══════════════════════════════════════════════════════════════════

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 'MM-DD HH:mm' (이 폰의 시각). 값이 없거나 읽지 못하면 빈 글자 */
export function formatPickedAt(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 카트를 만든 날 'YYYY-MM-DD' (이 폰의 날짜) */
export function formatCartDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 처리 띠 · 완료 카드의 문구 */
export function pickLabel(item: PickLine): string {
  if (item.pick_status === 'FOUND') return `찾음 ${item.alloc_qty}`
  if (item.pick_status === 'SHORT') return `부족 ${item.picked_qty ?? 0}/${item.alloc_qty}`
  return item.pick_status === 'NONE' ? '없음' : '대기'
}

/** 위치 칩 글자 (위치 없는 재고는 '') */
export const locationText = (location: string): string => location || '위치 없음'
