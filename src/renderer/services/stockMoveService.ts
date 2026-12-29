// ═══════════════════════════════════════════════════════════════════
// 재고 이동 (/stock-move) — 규칙 (순수 함수)
//   보내는 위치의 재고 중 체크한 줄을 받는 위치로 옮긴다.
//   - 이 파일은 DB 를 부르지 않는다 — 조회 · 실행은 StockService
//     (getStocksByLocationStrict · moveStocks), 실제 옮기기는 DB 함수 si_stocks_move
//     (docs/sql/2026-12-12_si_stocks_move.sql — 빼기 + 더하기가 한 트랜잭션)
//   - 재고 키는 다른 재고 화면과 같다: (위치 + 바코드), 앞뒤 공백 제거 (stockKeyOf)
// ═══════════════════════════════════════════════════════════════════

import type { Stock } from '../types/stock'

// ── 타입 ──────────────────────────────────────────────────────────

/** DB 함수 si_stocks_move 가 받는 한 줄 — 이름은 SQL 과 같아야 한다 */
export interface StockMoveRequest {
  id: string
  from_location: string
  to_location: string
  qty: number
  /** 화면이 본 수량 — 그사이 바뀌었으면 DB 가 옮기지 않는다 */
  expected_qty: number
}

export interface StockMoveResult {
  movedRows: number
  movedQty: number
}

/** 체크한 줄의 이동 수량 입력값 (재고 id → 입력 글자). 키가 있으면 체크된 줄이다. */
export type StockMovePicks = Readonly<Record<string, string>>

export interface StockMovePlan {
  moves: StockMoveRequest[]
  totalQty: number
  /** 실행을 막는 사유 — 하나라도 있으면 옮기지 않는다 */
  errors: string[]
}

// ── 위치 · 수량 ───────────────────────────────────────────────────

/** 스캔 · 입력한 위치 — 앞뒤 공백만 뗀다 (안쪽 공백은 재고에 적힌 그대로 비교) */
export const normalizeLocation = (v: string): string => v.trim()

/**
 * 스캔 · 입력한 위치를 어느 글자로 읽을지 (2026-12-29 — 손으로 친 'h01' 이 'H01' 을 못 찾고,
 * 받는 위치에서는 'H01' 과 별개인 새 위치 'h01' 이 생기던 문제)
 *   found     : 재고에 있는 위치 — 그 글자 그대로 쓴다
 *   new       : 재고에 없는 위치 — 대문자로 바꿔 쓴다 (지금 재고의 위치는 전부 대문자)
 *   ambiguous : 대소문자만 다른 위치가 둘 이상인데 입력과 똑같은 것은 없다 — 고르지 않는다
 */
export type LocationResolution =
  | { kind: 'found'; location: string; rows: Stock[] }
  | { kind: 'new'; location: string }
  | { kind: 'ambiguous'; candidates: string[] }

/**
 * candidates = 입력과 대소문자만 다른 위치까지 포함한 재고 (StockService.getStocksByLocationIgnoreCase).
 *   입력과 똑같은 위치가 있으면 그 위치만 (대소문자만 다른 위치가 따로 있어도 섞지 않는다).
 */
export function resolveScannedLocation(input: string, candidates: readonly Stock[]): LocationResolution {
  const typed = normalizeLocation(input)
  const exact = candidates.filter(r => (r.location ?? '') === typed)
  if (exact.length > 0) return { kind: 'found', location: typed, rows: exact }

  const names = Array.from(new Set(candidates.map(r => r.location ?? ''))).sort()
  if (names.length === 0) return { kind: 'new', location: typed.toUpperCase() }
  if (names.length === 1) return { kind: 'found', location: names[0], rows: [...candidates] }
  return { kind: 'ambiguous', candidates: names }
}

/** 대소문자만 다른 위치가 여럿일 때의 안내 */
export const ambiguousLocationText = (input: string, candidates: readonly string[]): string =>
  `'${normalizeLocation(input)}' 와 대소문자만 다른 위치가 여러 개 있습니다 (${candidates.join(', ')}). 재고에 적힌 글자 그대로 입력하세요.`

/** 재고 행의 수량 (null → 0) */
export const stockQtyOf = (row: Stock): number => row.qty ?? 0

/** 옮길 수 있는 줄 — 수량이 1 이상 */
export const isMovable = (row: Stock): boolean => stockQtyOf(row) > 0

/**
 * 이동 수량 입력값 → 숫자. 1 이상 · 재고 이하의 정수만 받는다 (그 밖은 null).
 *   쉼표 · 공백은 뗀다 (1,000 처럼 붙여 넣은 값).
 */
export function parseMoveQty(text: string, max: number): number | null {
  const cleaned = text.replace(/[\s,]/g, '')
  if (!/^\d+$/.test(cleaned)) return null
  const n = Number(cleaned)
  if (!Number.isSafeInteger(n) || n < 1 || n > max) return null
  return n
}

// ── 체크 ──────────────────────────────────────────────────────────

/** 한 줄 체크 · 해제 — 체크하면 이동 수량은 그 줄의 재고 전부 */
export function togglePick(picks: StockMovePicks, row: Stock): StockMovePicks {
  if (row.id in picks) {
    const { [row.id]: _removed, ...rest } = picks
    return rest
  }
  if (!isMovable(row)) return picks
  return { ...picks, [row.id]: String(stockQtyOf(row)) }
}

/** 옮길 수 있는 줄이 모두 체크돼 있는가 (옮길 수 있는 줄이 없으면 false) */
export function isAllPicked(picks: StockMovePicks, rows: readonly Stock[]): boolean {
  const movable = rows.filter(isMovable)
  return movable.length > 0 && movable.every(r => r.id in picks)
}

/** 전체 체크 · 해제 — 모두 체크돼 있으면 해제, 아니면 남은 줄을 체크 (이미 고친 수량은 그대로) */
export function toggleAllPicks(picks: StockMovePicks, rows: readonly Stock[]): StockMovePicks {
  if (isAllPicked(picks, rows)) return {}
  const next: Record<string, string> = {}
  for (const row of rows) {
    if (!isMovable(row)) continue
    next[row.id] = row.id in picks ? picks[row.id] : String(stockQtyOf(row))
  }
  return next
}

/** 목록을 다시 읽은 뒤 — 사라졌거나 옮길 수 없게 된 줄의 체크를 버린다 */
export function prunePicks(picks: StockMovePicks, rows: readonly Stock[]): StockMovePicks {
  const next: Record<string, string> = {}
  for (const row of rows) {
    if (row.id in picks && isMovable(row)) next[row.id] = picks[row.id]
  }
  return next
}

// ── 계획 ──────────────────────────────────────────────────────────

/**
 * 체크한 줄 → DB 함수에 보낼 이동 목록.
 *   rows 는 보내는 위치의 재고 (화면에 보이는 그대로) — 그 수량이 expected_qty 로 간다.
 */
export function buildStockMovePlan(
  rows: readonly Stock[],
  picks: StockMovePicks,
  fromLocation: string,
  toLocation: string,
): StockMovePlan {
  const errors: string[] = []
  const moves: StockMoveRequest[] = []
  let totalQty = 0

  const from = normalizeLocation(fromLocation)
  const to = normalizeLocation(toLocation)
  if (!from) errors.push('보내는 위치를 스캔하세요.')
  if (!to) errors.push('받는 위치를 스캔하세요.')
  if (from && to && from === to) errors.push('보내는 위치와 받는 위치가 같습니다.')

  const picked = rows.filter(r => r.id in picks)
  if (picked.length === 0) errors.push('옮길 재고를 체크하세요.')

  const badQty: string[] = []
  for (const row of picked) {
    const qty = parseMoveQty(picks[row.id], stockQtyOf(row))
    if (qty == null) {
      badQty.push(row.barcode)
      continue
    }
    moves.push({ id: row.id, from_location: from, to_location: to, qty, expected_qty: stockQtyOf(row) })
    totalQty += qty
  }
  if (badQty.length > 0) {
    errors.push(`이동 수량을 확인하세요 (1 이상 · 재고 이하의 숫자): ${badQty.join(', ')}`)
  }

  return { moves, totalQty, errors }
}

// ── 받는 위치 미리 보기 ───────────────────────────────────────────

/** 받는 위치 목록의 한 줄 — 지금 재고 + 이번에 들어올 수량 */
export interface StockMoveDestRow {
  key: string
  barcode: string
  item_name: string | null
  option_name: string | null
  /** 지금 받는 위치에 있는 수량 (새로 생길 줄은 0) */
  qty: number
  /** 체크한 줄에서 들어올 수량 (없으면 0) */
  incoming: number
  /** 받는 위치에 아직 없는 바코드 — 옮기면 새로 생긴다 */
  isNew: boolean
}

const barcodeKey = (barcode: string | null | undefined) => (barcode ?? '').trim()

/**
 * 받는 위치 목록 = 지금 재고 + 체크한 줄이 들어온 모습.
 *   DB 함수와 같은 규칙: 같은 바코드 행이 있으면 그 행(여러 개면 id 가 앞선 행)에 더하고,
 *   없으면 새 줄. 수량 입력이 잘못된 줄은 넣지 않는다 (실행도 막힌다).
 *   새 줄이 위, 그 아래는 받는 위치의 재고 순서 그대로.
 */
export function buildDestinationPreview(
  toRows: readonly Stock[],
  fromRows: readonly Stock[],
  picks: StockMovePicks,
): StockMoveDestRow[] {
  // 바코드 → 들어올 수량 · 이름 (보내는 줄 순서)
  const incoming = new Map<string, { qty: number; source: Stock }>()
  for (const row of fromRows) {
    if (!(row.id in picks)) continue
    const qty = parseMoveQty(picks[row.id], stockQtyOf(row))
    if (qty == null) continue
    const key = barcodeKey(row.barcode)
    const found = incoming.get(key)
    if (found) found.qty += qty
    else incoming.set(key, { qty, source: row })
  }

  // 받는 행마다 — 같은 바코드의 첫 행(id 가 앞선 행)이 받는다
  const firstIdByBarcode = new Map<string, string>()
  for (const row of [...toRows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const key = barcodeKey(row.barcode)
    if (!firstIdByBarcode.has(key)) firstIdByBarcode.set(key, row.id)
  }

  const existing: StockMoveDestRow[] = toRows.map(row => {
    const key = barcodeKey(row.barcode)
    const receives = firstIdByBarcode.get(key) === row.id
    return {
      key: row.id,
      barcode: row.barcode,
      item_name: row.item_name,
      option_name: row.option_name,
      qty: stockQtyOf(row),
      incoming: receives ? incoming.get(key)?.qty ?? 0 : 0,
      isNew: false,
    }
  })

  const created: StockMoveDestRow[] = []
  for (const [key, { qty, source }] of incoming) {
    if (firstIdByBarcode.has(key)) continue
    created.push({
      key: `new:${key}`,
      barcode: source.barcode,
      item_name: source.item_name,
      option_name: source.option_name,
      qty: 0,
      incoming: qty,
      isNew: true,
    })
  }

  return [...created, ...existing]
}

// ── 오류 문구 ─────────────────────────────────────────────────────

const errorField = (e: unknown, key: 'code' | 'message'): string => {
  if (e && typeof e === 'object' && key in e) {
    const v = (e as Record<string, unknown>)[key]
    return typeof v === 'string' ? v : ''
  }
  return ''
}

/** 조회 · 이동 오류 → 화면 문구 */
export function moveErrorText(e: unknown): string {
  const code = errorField(e, 'code')
  // PostgREST: 함수를 찾지 못함 — docs/sql/2026-12-12_si_stocks_move.sql 을 아직 실행하지 않은 DB.
  // 작업자가 읽는 문구라 파일 이름은 넣지 않는다 (운영 DB 에는 2026-12-29 에 실행했다)
  if (code === 'PGRST202') {
    return '재고 이동 기능이 아직 준비되지 않았습니다. 관리자에게 알려 주세요.'
  }
  return errorField(e, 'message') || (e instanceof Error ? e.message : String(e))
}

/**
 * DB 가 답한 오류인가 (오류 코드가 있다) — 이동은 한 트랜잭션이라 이 경우 바뀐 것이 없다.
 *   코드가 없는 오류(연결 끊김 · 응답 없음)는 반영됐는지 알 수 없다 — 목록을 다시 읽어 확인한다.
 */
export const isDbAnswered = (e: unknown): boolean => errorField(e, 'code') !== ''
