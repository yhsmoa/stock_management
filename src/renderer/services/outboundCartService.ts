/* ================================================================
   출고 카트 서비스 (si_outbound_carts · _cart_items · _cart_boxes · _cart_item_boxes)
   - 사입관리 [처리] › 출고 · 출고리스트 · 모바일 출고리스트가 같이 쓴다
   - 카트에 담기 · 재고 차감 · 줄 처리 · 박스는 DB 함수 한 번 (한 트랜잭션 — 전부 되거나 하나도 안 된다)
     docs/sql/2026-12-22_si_outbound_carts.sql · 2026-12-22_outbound_boxes_and_notes.sql
   - 모든 함수는 실패하면 throw 한다 (빈 목록으로 삼키지 않는다)
     · OutboundCartChangedError        : 그사이 바뀌어 아무것도 고치지 못함 → 다시 읽기
     · OutboundCartUnknownResultError  : 담기 · 차감 · 박스 바꾸기의 응답을 못 받음 → 반영 여부를 확인
     · OutboundCartNetworkError        : 조회 · 줄 처리 · 줄 고치기가 서버에 닿지 못함 → 다시 보내도 된다
     · 그 밖의 Error                   : DB 가 거절 (바뀐 것 없음) — message 를 그대로 보여 준다
   ================================================================ */

import { supabase } from './supabase'
import type { CartTarget } from './orderSendService'
import type {
  OutboundCart,
  OutboundCartAddResult,
  OutboundCartBox,
  OutboundCartDeductResult,
  OutboundCartItem,
  OutboundCartLineInput,
  OutboundCartProgress,
  OutboundCartStatus,
  OutboundItemBox,
  OutboundItemBoxesEntry,
  OutboundQtyLine,
  OutboundRgUpdate,
  OutboundStockInput,
} from '../types/outboundCart'
import {
  OutboundCartChangedError,
  OutboundCartNetworkError,
  OutboundCartUnknownResultError,
} from './outboundCartErrors'
import { pickStatusOf, reservedQtyOf } from './outboundCartRules'
import { stockKeyOf } from './stockImportService'
import { isDbAnswered } from './stockMoveService'

// ── 상수 ──────────────────────────────────────────────────────────
/** PostgREST 한 번 요청의 최대 행 수 */
const PAGE_SIZE = 1000
/** .in() 한 번에 넣을 카트 수 (URL 길이 제한) */
const CART_ID_BATCH = 100
/** .in() 한 번에 넣을 바코드 수 (URL 길이 제한) */
const BARCODE_BATCH = 100
/** PostgREST: 관계 없음 · 함수 없음 · 표 없음 — SQL 파일을 아직 실행하지 않은 DB */
const MISSING_FEATURE_CODES = new Set(['PGRST200', 'PGRST202', 'PGRST205'])
/** DB 함수가 '그사이 바뀜' 을 알리는 SQLSTATE */
const CHANGED_CODE = 'SI001'

const CARTS = 'si_outbound_carts'
const ITEMS = 'si_outbound_cart_items'
const BOXES = 'si_outbound_cart_boxes'
const ITEM_BOXES = 'si_outbound_cart_item_boxes'
const STOCKS = 'si_stocks'

/** 줄의 칼럼 — 곧 지울 옛 칼럼(box_no)을 읽지 않도록 하나씩 적는다 */
const ITEM_COLUMNS = [
  'id', 'created_at', 'cart_id', 'user_id', 'line_seq', 'barcode', 'item_name', 'option_name', 'img_url',
  'vendor_item_id', 'coupang_shipment_size', 'location', 'alloc_qty', 'pick_status', 'picked_qty',
  'ship_note', 'memo', 'picked_by', 'picked_at', 'deducted_qty', 'deducted_at',
] as const satisfies readonly Exclude<keyof OutboundCartItem, 'boxes'>[]
/** 줄 + 박스 수량을 한 번에 — 따로 읽으면 그사이 바뀐 수량과 어긋날 수 있다 */
const ITEM_SELECT = `${ITEM_COLUMNS.join(', ')}, boxes:${ITEM_BOXES}(box_no, qty)`

// ══════════════════════════════════════════════════════════════════
// 오류
// ══════════════════════════════════════════════════════════════════

// 오류 클래스는 outboundCartErrors.ts — 규칙(순수 함수)도 종류로 가를 수 있게 따로 둔다.
// 화면은 지금처럼 이 서비스에서 가져다 쓴다.
export { OutboundCartChangedError, OutboundCartNetworkError, OutboundCartUnknownResultError }

/**
 * supabase 오류 객체 → Error
 *   - 코드가 없는 오류 = 서버에 닿지 못함 (연결 끊김 · 응답 없음) → OutboundCartNetworkError
 *   - SI001 = 그사이 바뀜 → OutboundCartChangedError
 *   - 그 밖 = DB 가 답한 문구를 그대로
 */
function toError(error: { code?: string; message?: string }): Error {
  if (!isDbAnswered(error)) {
    return new OutboundCartNetworkError(error.message || '서버에 연결하지 못했습니다')
  }
  if (error.code === CHANGED_CODE) return new OutboundCartChangedError(error.message || undefined)
  if (error.code && MISSING_FEATURE_CODES.has(error.code)) {
    return new Error('DB 에 출고 카트 기능이 아직 없습니다 (docs/sql/2026-12-22_si_outbound_carts.sql · 2026-12-22_outbound_boxes_and_notes.sql)')
  }
  return new Error(error.message || '알 수 없는 DB 오류')
}

/**
 * DB 함수 호출 — 응답 없음(반영 여부 모름)과 거절(바뀐 것 없음)을 구분해 throw.
 *   repeatable = 같은 값으로 다시 보내도 결과가 같은 함수 → 응답 없음을 OutboundCartNetworkError 로
 */
async function callRpc<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  opts: { repeatable?: boolean } = {},
): Promise<T> {
  const { data, error } = await supabase.rpc(name, args)
  if (error) {
    console.error(`[outboundCartService:${name}]`, error)
    if (opts.repeatable || isDbAnswered(error)) throw toError(error)
    throw new OutboundCartUnknownResultError(
      `서버 응답을 받지 못했습니다 — 이미 처리됐을 수 있으니 출고리스트에서 확인해 주세요. (${error.message || '연결 오류'})`,
    )
  }
  return (data ?? {}) as T
}

// ══════════════════════════════════════════════════════════════════
// 조회
// ══════════════════════════════════════════════════════════════════

type PageResult = PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>

/** 1000행씩 끝까지 읽는다 (page 는 매번 새 쿼리를 만든다) */
async function fetchAllPages<T>(label: string, page: (from: number, to: number) => PageResult): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1)
    if (error) {
      console.error(`[outboundCartService:${label}]`, error)
      throw toError(error)
    }
    const rows = (data ?? []) as T[]
    all.push(...rows)
    if (rows.length < PAGE_SIZE) return all
  }
}

/** 출고 카트 목록 (최신순). onlyOpen = 차감 전 카트만 */
export function fetchOutboundCarts(
  userId: string,
  opts: { onlyOpen?: boolean } = {},
): Promise<OutboundCart[]> {
  return fetchAllPages<OutboundCart>('fetchOutboundCarts', (from, to) => {
    let query = supabase.from(CARTS).select('*').eq('user_id', userId)
    if (opts.onlyOpen) query = query.eq('status', 'OPEN')
    return query
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to)
  })
}

/** 카트별 진행 요약 — 줄이 없는 카트도 0 으로 들어 있다 */
export async function fetchOutboundCartProgress(
  userId: string,
  cartIds: readonly string[],
): Promise<Map<string, OutboundCartProgress>> {
  const ids = [...new Set(cartIds)]
  const progress = new Map<string, OutboundCartProgress>(
    ids.map((id) => [id, { lineCount: 0, doneCount: 0, allocQty: 0 }]),
  )

  for (let i = 0; i < ids.length; i += CART_ID_BATCH) {
    const batch = ids.slice(i, i + CART_ID_BATCH)
    const rows = await fetchAllPages<Pick<OutboundCartItem, 'cart_id' | 'pick_status' | 'alloc_qty'>>(
      'fetchOutboundCartProgress',
      (from, to) => supabase
        .from(ITEMS)
        .select('cart_id, pick_status, alloc_qty')
        .eq('user_id', userId)
        .in('cart_id', batch)
        .order('id', { ascending: true })
        .range(from, to),
    )
    for (const row of rows) {
      const entry = progress.get(row.cart_id)
      if (!entry) continue
      entry.lineCount += 1
      if (row.pick_status !== null) entry.doneCount += 1
      entry.allocQty += row.alloc_qty
    }
  }
  return progress
}

/**
 * 차감 전 줄이 잡아 둔 수량 — stockKeyOf(위치, 바코드) → 예약 수량.
 *   deducted_at 이 null 인 줄 = OPEN 카트의 줄 (차감은 카트 전체를 한 트랜잭션으로 한다)
 */
export async function fetchOpenReservations(userId: string): Promise<Map<string, number>> {
  const rows = await fetchAllPages<OutboundQtyLine & Pick<OutboundCartItem, 'barcode' | 'location'>>(
    'fetchOpenReservations',
    (from, to) => supabase
      .from(ITEMS)
      .select('barcode, location, alloc_qty')
      .eq('user_id', userId)
      .is('deducted_at', null)
      .order('id', { ascending: true })
      .range(from, to),
  )
  const reserved = new Map<string, number>()
  for (const row of rows) {
    const key = stockKeyOf(row.location, row.barcode)
    reserved.set(key, (reserved.get(key) ?? 0) + reservedQtyOf(row))
  }
  return reserved
}

/** DB 가 준 줄 + 박스 수량 → 화면의 줄 (아는 칼럼만, 박스는 번호 순) */
function toCartItem(row: Record<string, unknown>, boxes: readonly OutboundItemBox[]): OutboundCartItem {
  return {
    ...Object.fromEntries(ITEM_COLUMNS.map((column) => [column, row[column] ?? null])),
    boxes: [...boxes].sort((a, b) => a.box_no - b.box_no),
  } as OutboundCartItem
}

type ItemRow = Record<string, unknown> & { boxes: OutboundItemBox[] | null }

/** 카트의 줄 (넣은 순서) — 줄마다 박스 수량(boxes)을 붙여서 */
export async function fetchOutboundCartItems(userId: string, cartId: string): Promise<OutboundCartItem[]> {
  const rows = await fetchAllPages<ItemRow>('fetchOutboundCartItems', (from, to) => supabase
    .from(ITEMS)
    .select(ITEM_SELECT)
    .eq('user_id', userId)
    .eq('cart_id', cartId)
    .order('line_seq', { ascending: true })
    .order('id', { ascending: true })
    .range(from, to))
  return rows.map((row) => toCartItem(row, row.boxes ?? []))
}

/** 카트의 박스 (번호 순, 빈 박스 포함) */
export function fetchOutboundCartBoxes(userId: string, cartId: string): Promise<OutboundCartBox[]> {
  return fetchAllPages<OutboundCartBox>('fetchOutboundCartBoxes', (from, to) => supabase
    .from(BOXES)
    .select('cart_id, box_no, created_at')
    .eq('user_id', userId)
    .eq('cart_id', cartId)
    .order('box_no', { ascending: true })
    .range(from, to))
}

/**
 * 카트 줄들의 바코드로 지금 재고 — stockKeyOf(위치, 바코드) → 수량 합 (행마다 음수는 0, DB 차감과 같다).
 *   재고에 앞뒤 공백이 섞인 바코드도 DB 함수(btrim)는 같은 상품으로 보므로 따로 읽어 합친다.
 */
export async function fetchOutboundCartStock(
  userId: string,
  lines: readonly Pick<OutboundCartItem, 'barcode'>[],
): Promise<Map<string, number>> {
  const barcodes = [...new Set(lines.map((line) => line.barcode.trim()).filter(Boolean))]
  if (barcodes.length === 0) return new Map()

  type StockRow = OutboundStockInput & { id: string }
  const selectStocks = () => supabase
    .from(STOCKS)
    .select('id, location, barcode, qty')
    .eq('user_id', userId)
  const rowsById = new Map<string, StockRow>()   // 여러 조회에 겹쳐 나온 행은 한 번만
  const collect = (rows: StockRow[]) => rows.forEach((row) => rowsById.set(row.id, row))

  // ── 바코드가 그대로 같은 행 ──
  for (let i = 0; i < barcodes.length; i += BARCODE_BATCH) {
    const batch = barcodes.slice(i, i + BARCODE_BATCH)
    collect(await fetchAllPages<StockRow>('fetchOutboundCartStock', (from, to) => selectStocks()
      .in('barcode', batch)
      .order('id', { ascending: true })
      .range(from, to)))
  }
  // ── 앞이나 뒤에 공백이 있는 바코드 행 ──
  for (const pattern of [' %', '% ']) {
    collect(await fetchAllPages<StockRow>('fetchOutboundCartStock', (from, to) => selectStocks()
      .like('barcode', pattern)
      .order('id', { ascending: true })
      .range(from, to)))
  }

  const wanted = new Set(barcodes)
  const stockByKey = new Map<string, number>()
  for (const row of rowsById.values()) {
    if (!wanted.has((row.barcode ?? '').trim())) continue
    const key = stockKeyOf(row.location, row.barcode)
    stockByKey.set(key, (stockByKey.get(key) ?? 0) + Math.max(row.qty ?? 0, 0))
  }
  return stockByKey
}

// ══════════════════════════════════════════════════════════════════
// 카트에 담기 · 재고 차감 (DB 함수)
// ══════════════════════════════════════════════════════════════════

/**
 * 배정 줄을 카트에 담고, 사입 화면의 출고 입력값(si_rg_items.in_qty)을 정리한다.
 *   그사이 재고 · 예약이 바뀌었으면 DB 가 거절한다 → 배정을 다시 계산해야 한다.
 */
export async function addToOutboundCart(
  userId: string,
  target: CartTarget,
  lines: readonly OutboundCartLineInput[],
  rgUpdates: readonly OutboundRgUpdate[],
): Promise<OutboundCartAddResult> {
  // 기존 카트인데 id 가 비면 DB 는 '새 카트' 로 읽는다 — 여기서 막는다
  if (target.mode === 'existing' && !target.cartId) throw new Error('출고 카트를 선택해 주세요.')

  const data = await callRpc('si_outbound_cart_add', {
    p_user_id: userId,
    p_cart_id: target.mode === 'existing' ? target.cartId : null,
    p_cart_name: target.mode === 'new' ? target.cartName.trim() : null,
    p_lines: lines,
    p_rg_updates: rgUpdates,
  })
  return {
    cartId: String(data.cart_id ?? ''),
    cartName: String(data.cart_name ?? ''),
    lines: Number(data.lines ?? 0),
    qty: Number(data.qty ?? 0),
  }
}

/** 카트 전체의 재고 차감 (한 번만) — 한 줄이라도 재고가 모자라면 아무것도 빼지 않고 throw */
export async function deductOutboundCart(
  userId: string,
  cartId: string,
  by: string | null,
): Promise<OutboundCartDeductResult> {
  const data = await callRpc('si_outbound_cart_deduct', { p_user_id: userId, p_cart_id: cartId, p_by: by })
  return { lines: Number(data.lines ?? 0), qty: Number(data.qty ?? 0) }
}

// ══════════════════════════════════════════════════════════════════
// 줄 고치기 (차감 전에만)
// ══════════════════════════════════════════════════════════════════

/** 출고박스 번호 검사 — null 또는 1 이상의 정수 (DB 제약과 같다) */
function assertBoxNo(boxNo: number | null): void {
  if (boxNo !== null && (!Number.isInteger(boxNo) || boxNo < 1)) {
    throw new RangeError('출고박스 번호는 1 이상의 정수여야 합니다.')
  }
}

/**
 * 줄 처리 — 찾은 수량(찾음 · 부족 · 없음)과 박스 수량을 한 번에 (si_outbound_cart_mark).
 *   pickedQty 가 null 이면 대기로 되돌린다. 대기 · 없음이면 박스 수량도 비운다.
 *   늘어난 수량은 boxNo 박스에 담고(null 이면 미배정), 줄어든 수량은 번호가 큰 박스부터 뺀다.
 *   화면이 본 배정 수량(item.alloc_qty)이 그대로일 때만 고친다 — 그사이 같은 줄에 더 담길 수 있다.
 */
export async function markOutboundCartItem(
  userId: string,
  item: Pick<OutboundCartItem, 'id' | 'alloc_qty'>,
  mark: { pickedQty: number | null; boxNo: number | null; by: string | null },
): Promise<OutboundCartItem> {
  assertBoxNo(mark.boxNo)
  pickStatusOf(mark.pickedQty, item.alloc_qty)   // 범위를 벗어난 수량은 보내지 않고 throw
  const data = await callRpc<{ item: Record<string, unknown>; boxes: OutboundItemBox[] }>(
    'si_outbound_cart_mark',
    {
      p_user_id: userId,
      p_item_id: item.id,
      p_expected_alloc: item.alloc_qty,
      p_picked_qty: mark.pickedQty,
      p_box_no: mark.boxNo,
      p_by: mark.by,
    },
    { repeatable: true },
  )
  return toCartItem(data.item, data.boxes)
}

/** 메모 저장 (빈 글자 = 비움). 고친 행이 없으면 OutboundCartChangedError */
export async function saveOutboundCartItemMemo(
  userId: string,
  itemId: string,
  memo: string | null,
): Promise<OutboundCartItem> {
  const { data, error } = await (supabase.from(ITEMS) as any)
    .update({ memo: memo?.trim() || null })
    .eq('id', itemId)
    .eq('user_id', userId)
    .is('deducted_at', null)
    .select(ITEM_SELECT)
  if (error) {
    console.error('[outboundCartService:saveOutboundCartItemMemo]', error)
    throw toError(error)
  }
  const row = (data as ItemRow[] | null)?.[0]
  if (!row) throw new OutboundCartChangedError()
  return toCartItem(row, row.boxes ?? [])
}

// ══════════════════════════════════════════════════════════════════
// 출고박스 (차감 전에만)
//   응답을 못 받으면 OutboundCartUnknownResultError — 다시 읽어 확인한다
// ══════════════════════════════════════════════════════════════════

/** 줄들의 박스 배분을 통째로 바꾼다 (전부 되거나 하나도 안 된다). 없는 번호의 박스는 만들어진다 */
export async function setOutboundCartItemBoxes(
  userId: string,
  cartId: string,
  entries: readonly OutboundItemBoxesEntry[],
): Promise<void> {
  await callRpc('si_outbound_cart_boxes_set', {
    p_user_id: userId,
    p_cart_id: cartId,
    p_items: entries.map((entry) => ({
      item_id: entry.itemId,
      expected_picked_qty: entry.expectedPickedQty,
      boxes: entry.boxes,
    })),
  })
}

/** 빈 박스 만들기 — 새 박스 번호를 돌려준다 */
export function createOutboundCartBox(userId: string, cartId: string): Promise<number> {
  return callRpc<number>('si_outbound_cart_box_create', { p_user_id: userId, p_cart_id: cartId })
}

/** 빈 박스 지우기 — 담긴 상품이 있으면 DB 가 거절한다 */
export async function deleteOutboundCartBox(userId: string, cartId: string, boxNo: number): Promise<void> {
  await callRpc('si_outbound_cart_box_delete', { p_user_id: userId, p_cart_id: cartId, p_box_no: boxNo })
}

// ══════════════════════════════════════════════════════════════════
// 삭제 — 카트는 언제든, 줄은 차감 전에만 (차감 전 것을 지우면 예약도 풀린다)
// ══════════════════════════════════════════════════════════════════

/**
 * 카트 삭제 — 줄도 함께 지워진다 (on delete cascade). 차감 완료 카트를 지워도 재고는 되돌아가지 않는다.
 *   expectedStatus = 사용자에게 확인받을 때의 상태. 그사이 달라졌으면 지우지 않고 OutboundCartChangedError
 *   (OPEN 과 DONE 은 지웠을 때의 결과가 달라 다시 물어야 한다)
 */
export async function deleteOutboundCart(
  userId: string,
  cartId: string,
  expectedStatus: OutboundCartStatus,
): Promise<void> {
  const { data, error } = await supabase
    .from(CARTS)
    .delete()
    .eq('id', cartId)
    .eq('user_id', userId)
    .eq('status', expectedStatus)
    .select('id')
  if (error) {
    console.error('[outboundCartService:deleteOutboundCart]', error)
    throw toError(error)
  }
  if (!data?.length) {
    throw new OutboundCartChangedError(expectedStatus === 'OPEN'
      ? '지울 수 없습니다 — 재고 차감이 끝났거나 이미 지워진 카트입니다.'
      : '지울 수 없습니다 — 이미 지워진 카트입니다.')
  }
}

/** 줄 하나 삭제 */
export async function deleteOutboundCartItem(userId: string, itemId: string): Promise<void> {
  const { data, error } = await supabase
    .from(ITEMS)
    .delete()
    .eq('id', itemId)
    .eq('user_id', userId)
    .is('deducted_at', null)
    .select('id')
  if (error) {
    console.error('[outboundCartService:deleteOutboundCartItem]', error)
    throw toError(error)
  }
  if (!data?.length) {
    throw new OutboundCartChangedError('지울 수 없습니다 — 이미 재고 차감이 끝났거나 지워진 줄입니다.')
  }
}
