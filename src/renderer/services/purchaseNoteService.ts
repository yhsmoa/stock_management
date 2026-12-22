/* ================================================================
   사입관리 비고 3종 (si_rg_items) — 규칙(순수 함수) + DB
   - 💌 주문요청(order_note) · 📌 사입요청(note) · 🚀 출고요청(ship_note)
   - 공유(*_shared = true) = 같은 등록상품(seller_product_id)의 모든 옵션 행에 같은 글이 들어 있다.
     행마다 값을 가지므로 읽는 쪽은 그 행의 칼럼만 보면 된다.
   - 칼럼 정의: docs/sql/2026-12-22_outbound_boxes_and_notes.sql ①
   - 저장 함수는 실패하면 throw 한다 (응답 error · 0행 수정 모두 실패)
   ================================================================ */

import { supabase } from './supabase'
import type { RgItem } from '../types/purchase'

// ══════════════════════════════════════════════════════════════════
// 종류 표 — 화면 · 필터 · 말풍선 · 저장이 같이 쓴다 (배열 순서 = 화면 순서)
// ══════════════════════════════════════════════════════════════════

export type PurchaseNoteKind = 'order' | 'purchase' | 'ship'

export interface PurchaseNoteDef {
  kind: PurchaseNoteKind
  textColumn: 'order_note' | 'note' | 'ship_note'
  sharedColumn: 'order_note_shared' | 'note_shared' | 'ship_note_shared'
  emoji: string
  label: string
  /** 상세 패널의 작은 설명 */
  hint: string | null
}

export const PURCHASE_NOTES: readonly PurchaseNoteDef[] = [
  { kind: 'order',    textColumn: 'order_note', sharedColumn: 'order_note_shared', emoji: '💌', label: '주문요청', hint: '장바구니의 요청사항으로 전송' },
  { kind: 'purchase', textColumn: 'note',       sharedColumn: 'note_shared',       emoji: '📌', label: '사입요청', hint: null },
  { kind: 'ship',     textColumn: 'ship_note',  sharedColumn: 'ship_note_shared',  emoji: '🚀', label: '출고요청', hint: '출고리스트에 표시' },
]

const defOf = (kind: PurchaseNoteKind): PurchaseNoteDef => PURCHASE_NOTES.find((d) => d.kind === kind)!

/** 비고 칼럼만 있는 행 */
export type PurchaseNoteFields = Pick<RgItem, PurchaseNoteDef['textColumn'] | PurchaseNoteDef['sharedColumn']>
type NoteRow = PurchaseNoteFields & { id: string }

/** 한 행의 한 종류 비고 */
export interface PurchaseNoteState {
  id: string
  text: string | null
  shared: boolean
}

/** 비고를 고칠 행 */
export type PurchaseNoteTarget = Pick<RgItem, 'seller_product_id'> & { id: string }

// ══════════════════════════════════════════════════════════════════
// 규칙 (순수 함수)
// ══════════════════════════════════════════════════════════════════

/** 저장 모양 — 앞뒤 공백을 떼고, 비면 null */
export const normalizeNote = (text: string | null | undefined): string | null => (text ?? '').trim() || null

export const noteTextOf = (row: Partial<PurchaseNoteFields>, kind: PurchaseNoteKind): string | null =>
  normalizeNote(row[defOf(kind).textColumn])

export const isNoteShared = (row: Partial<PurchaseNoteFields>, kind: PurchaseNoteKind): boolean =>
  row[defOf(kind).sharedColumn] ?? false

/** 보여 줄 비고 — 값이 있는 종류만 💌 📌 🚀 순 */
export const visibleNotes = (row: Partial<PurchaseNoteFields>): PurchaseNoteDef[] =>
  PURCHASE_NOTES.filter((def) => noteTextOf(row, def.kind) !== null)

/** 노트검색 — 세 비고 어느 것에든 들어 있으면 일치 (대소문자 무시) */
export function matchesAnyNote(row: Partial<PurchaseNoteFields>, token: string): boolean {
  const q = token.toLowerCase()
  return PURCHASE_NOTES.some((def) => noteTextOf(row, def.kind)?.toLowerCase().includes(q))
}

/** 충돌 — 같은 상품의 다른 옵션에 비어 있지 않은 다른 글이 있다 (앞뒤 공백 무시) */
export function hasNoteConflict(
  rows: readonly PurchaseNoteState[],
  ownId: string,
  text: string | null,
): boolean {
  const own = normalizeNote(text)
  return rows.some((row) => {
    const other = normalizeNote(row.text)
    return row.id !== ownId && other !== null && other !== own
  })
}

/**
 * 글을 고친 뒤의 옵션 행들.
 *   공유 중이면 모든 행이 같은 글(비우면 공유도 꺼짐), 아니면 그 행만.
 */
export function applyNoteText(
  rows: readonly PurchaseNoteState[],
  ownId: string,
  text: string | null,
): PurchaseNoteState[] {
  const next = normalizeNote(text)
  const isShared = rows.some((row) => row.id === ownId && row.shared)
  return rows.map((row) => {
    if (isShared) return { id: row.id, text: next, shared: next !== null }
    return row.id === ownId ? { ...row, text: next } : row
  })
}

/** 같은 비고 묶음(상품)의 행들 — 등록상품 ID 가 없으면 그 행만 */
export function noteGroupRows<T extends { id?: string; seller_product_id: string }>(
  items: readonly T[],
  target: PurchaseNoteTarget,
): T[] {
  return items.filter((item) => (
    target.seller_product_id ? item.seller_product_id === target.seller_product_id : item.id === target.id
  ))
}

/** 행 → 한 종류의 비고 상태 */
export const toNoteState = (row: Partial<PurchaseNoteFields> & { id: string }, kind: PurchaseNoteKind): PurchaseNoteState =>
  ({ id: row.id, text: noteTextOf(row, kind), shared: isNoteShared(row, kind) })

/** 비고 상태 → 그 종류의 칼럼 값 */
export const toNoteColumns = (kind: PurchaseNoteKind, state: Omit<PurchaseNoteState, 'id'>): Partial<PurchaseNoteFields> => {
  const def = defOf(kind)
  return { [def.textColumn]: state.text, [def.sharedColumn]: state.shared }
}

/** 새로 들어온 옵션에 채울 공유 비고 한 건 (상품 × 종류) */
export interface SharedNoteFill {
  kind: PurchaseNoteKind
  sellerProductId: string
  text: string
  ids: string[]
}

/** 새 행 중 비고가 빈 행에 채울 공유 비고를 고른다 — 원래 있던 행의 공유 비고가 출처 */
export function planSharedNoteFills(
  rows: readonly (NoteRow & { seller_product_id: string })[],
  existingIds: ReadonlySet<string>,
): SharedNoteFill[] {
  const byProduct = new Map<string, (NoteRow & { seller_product_id: string })[]>()
  for (const row of rows) {
    if (!row.seller_product_id) continue
    const group = byProduct.get(row.seller_product_id)
    if (group) group.push(row)
    else byProduct.set(row.seller_product_id, [row])
  }

  const fills: SharedNoteFill[] = []
  for (const [sellerProductId, group] of byProduct) {
    for (const { kind } of PURCHASE_NOTES) {
      const source = group.find((r) => existingIds.has(r.id) && isNoteShared(r, kind) && noteTextOf(r, kind))
      const text = source && noteTextOf(source, kind)
      if (!text) continue
      const ids = group
        .filter((r) => !existingIds.has(r.id) && !isNoteShared(r, kind) && noteTextOf(r, kind) === null)
        .map((r) => r.id)
      if (ids.length > 0) fills.push({ kind, sellerProductId, text, ids })
    }
  }
  return fills
}

// ══════════════════════════════════════════════════════════════════
// DB — 조회
// ══════════════════════════════════════════════════════════════════

const TABLE = 'si_rg_items'
/** PostgREST 한 번 요청의 최대 행 수 */
const PAGE_SIZE = 1000
/** .in() 한 번에 넣을 ID 수 (URL 길이 보호) */
const ID_CHUNK = 100
const NOTE_ROW_COLUMNS = ['id', 'seller_product_id', ...PURCHASE_NOTES.flatMap((d) => [d.textColumn, d.sharedColumn])].join(', ')

/** 지정한 칼럼 값에 걸리는 이 계정의 비고 행 (1000행 루프) */
async function fetchNoteRows(
  userId: string,
  column: 'id' | 'seller_product_id',
  values: readonly string[],
): Promise<(NoteRow & { seller_product_id: string })[]> {
  const all: (NoteRow & { seller_product_id: string })[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await (supabase.from(TABLE) as any)
      .select(NOTE_ROW_COLUMNS)
      .eq('user_id', userId)
      .in(column, values)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as (NoteRow & { seller_product_id: string })[]
    all.push(...rows)
    if (rows.length < PAGE_SIZE) return all
  }
}

/** 같은 상품 옵션 행들의 지금 비고 (화면 값은 오래됐을 수 있어 저장 직전에 읽는다) */
async function fetchGroupStates(
  userId: string,
  target: PurchaseNoteTarget,
  kind: PurchaseNoteKind,
): Promise<PurchaseNoteState[]> {
  const rows = target.seller_product_id
    ? await fetchNoteRows(userId, 'seller_product_id', [target.seller_product_id])
    : await fetchNoteRows(userId, 'id', [target.id])
  if (!rows.some((r) => r.id === target.id)) throw new Error('상품 행을 찾을 수 없습니다 — 화면을 새로고침해 주세요.')
  return rows.map((r) => toNoteState(r, kind))
}

// ══════════════════════════════════════════════════════════════════
// DB — 저장 (돌려주는 값 = 저장 뒤 같은 상품 옵션 행들의 비고)
// ══════════════════════════════════════════════════════════════════

/** 상품의 모든 옵션 행을 한 문장으로 고친다 */
async function updateProductRows(
  userId: string,
  sellerProductId: string,
  patch: Partial<PurchaseNoteFields>,
): Promise<void> {
  const { data, error } = await (supabase.from(TABLE) as any)
    .update(patch)
    .eq('user_id', userId)
    .eq('seller_product_id', sellerProductId)
    .select('id')
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error('고친 행이 없습니다 — 화면을 새로고침해 주세요.')
}

/** 글 저장 — 공유 중이면 모든 옵션, 아니면 그 행만. 공유 중인 글을 비우면 공유도 끈다 */
export async function savePurchaseNoteText(
  userId: string,
  target: PurchaseNoteTarget,
  kind: PurchaseNoteKind,
  text: string,
): Promise<PurchaseNoteState[]> {
  const before = await fetchGroupStates(userId, target, kind)
  const after = applyNoteText(before, target.id, text)
  const own = after.find((r) => r.id === target.id)!
  const isShared = before.some((r) => r.id === target.id && r.shared)

  if (isShared && target.seller_product_id) {
    await updateProductRows(userId, target.seller_product_id, toNoteColumns(kind, own))
    return after
  }

  // 그사이 다른 화면이 공유를 켰으면 이 행만 고치지 않는다 (옵션마다 글이 달라지므로)
  const def = defOf(kind)
  const { data, error } = await (supabase.from(TABLE) as any)
    .update({ [def.textColumn]: own.text })
    .eq('user_id', userId)
    .eq('id', target.id)
    .eq(def.sharedColumn, own.shared)
    .select('id')
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error('그사이 바뀌었습니다 — 화면을 새로고침해 주세요.')
  return after
}

export type ShareNoteResult =
  | { status: 'saved'; rows: PurchaseNoteState[] }
  | { status: 'conflict' }
  | { status: 'empty' }

/** '상품 전체' 켜기 — 충돌이 없으면 모든 옵션에 이 글을 넣고 공유 표시를 켠다 */
export async function sharePurchaseNote(
  userId: string,
  target: PurchaseNoteTarget,
  kind: PurchaseNoteKind,
  text: string,
): Promise<ShareNoteResult> {
  if (!target.seller_product_id) throw new Error('등록상품 ID 가 없는 행입니다.')
  const next = normalizeNote(text)
  if (next === null) return { status: 'empty' }

  const rows = await fetchGroupStates(userId, target, kind)
  if (hasNoteConflict(rows, target.id, next)) return { status: 'conflict' }

  await updateProductRows(userId, target.seller_product_id, toNoteColumns(kind, { text: next, shared: true }))
  return { status: 'saved', rows: rows.map((r) => ({ id: r.id, text: next, shared: true })) }
}

/** '상품 전체' 끄기 — 모든 옵션의 공유 표시만 끈다 (글은 그대로) */
export async function unsharePurchaseNote(
  userId: string,
  target: PurchaseNoteTarget,
  kind: PurchaseNoteKind,
): Promise<PurchaseNoteState[]> {
  if (!target.seller_product_id) throw new Error('등록상품 ID 가 없는 행입니다.')
  await updateProductRows(userId, target.seller_product_id, { [defOf(kind).sharedColumn]: false })
  // 다른 화면에서 고친 글이 있을 수 있어 저장 뒤의 값을 읽어 돌려준다
  return fetchGroupStates(userId, target, kind)
}

// ══════════════════════════════════════════════════════════════════
// 상품 동기화 — 새로 들어온 옵션에 공유 비고 채우기
// ══════════════════════════════════════════════════════════════════

/**
 * 이번에 새로 들어온 행에 그 상품의 공유 비고(글 + 표시)를 채운다. 비고가 빈 행에만 쓴다.
 *   existingRows  : 동기화 전에 있던 행 (새 행을 가려내고, 공유 비고가 있는 상품만 고른다)
 *   newProductIds : 새 행이 들어온 상품
 * @returns 채운 (행 × 종류) 수. 실패하면 throw
 */
export async function fillSharedNotesForNewOptions(
  userId: string,
  existingRows: readonly RgItem[],
  newProductIds: readonly string[],
): Promise<number> {
  const added = new Set(newProductIds)
  const productIds = [...new Set(
    existingRows
      .filter((r) => added.has(r.seller_product_id) && PURCHASE_NOTES.some((d) => isNoteShared(r, d.kind)))
      .map((r) => r.seller_product_id),
  )].filter(Boolean)
  if (productIds.length === 0) return 0

  const existingIds = new Set(existingRows.map((r) => r.id).filter((id): id is string => !!id))
  let filled = 0
  for (let i = 0; i < productIds.length; i += ID_CHUNK) {
    const rows = await fetchNoteRows(userId, 'seller_product_id', productIds.slice(i, i + ID_CHUNK))
    for (const fill of planSharedNoteFills(rows, existingIds)) {
      const def = defOf(fill.kind)
      for (let j = 0; j < fill.ids.length; j += ID_CHUNK) {
        // 그사이 직접 넣은 글은 덮지 않는다 — 0행이어도 실패가 아니다
        const { data, error } = await (supabase.from(TABLE) as any)
          .update(toNoteColumns(fill.kind, { text: fill.text, shared: true }))
          .eq('user_id', userId)
          .in('id', fill.ids.slice(j, j + ID_CHUNK))
          .is(def.textColumn, null)
          .eq(def.sharedColumn, false)
          .select('id')
        if (error) throw new Error(error.message)
        filled += data?.length ?? 0
      }
    }
  }
  return filled
}
