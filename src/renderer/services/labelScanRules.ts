// ═══════════════════════════════════════════════════════════════════
// 상품라벨 스캔 목록 규칙 (/label-print — 물류 › 라벨 출력 › 상품라벨) — 순수 함수 (DB 없음)
//   조회 · 저장은 services/labelScanService.ts · labelScanInfoService.ts, 화면 상태는 pages/useLabelPrint.ts
//
//   ── 스캔 방식 (2026-12-12) ──
//     · 모으기(collect, 기본): 같은 스캔 값은 한 줄 — 수량 +1 하고 맨 위로.
//       인쇄 = 표 순서(위 → 아래), 같은 바코드의 줄은 한 항목으로 합친다 (mergeLabelItemsByBarcode)
//     · 순서대로(sequence): 스캔할 때마다 새 줄(수량 1). 같은 값 · 같은 바코드라도 합치지 않는다.
//       인쇄 = 스캔한 순서(먼저 스캔한 줄이 먼저 — 표의 아래 → 위), 줄마다 그 수량만큼
//     · 순서대로 → 모으기 로 바꾸면 지금 있는 줄을 모으기 규칙으로 합친다 (collectScanRows).
//       모으기 → 순서대로 는 있는 줄을 그대로 두고 다음 스캔부터 적용한다
//
//   ── 옵션 ID 로 스캔 (2026-12-12) ──
//     바코드로 못 찾은 옵션 ID 는 그 옵션(없으면 같은 상품 · 같은 옵션명의 옵션)의 바코드로 찾는다
//     (규칙 labelOptionIdRules.ts). 찾은 줄은 바코드가 정해진 줄이라 이후(인쇄 · 합치기 · 라벨 정보)는
//     바코드로 스캔한 줄과 같다. 어떻게 찾았는지는 줄의 via 에 남겨 표에 보여 준다 (applyOptionIdLookup)
//
//   ── 라벨 정보 저장 (2026-12-12) ──
//     줄에서 빠진 혼용률 · 권장연령을 받아 저장하면(si_item_info) 같은 바코드의 모든 줄에
//     applyLabelInfo 와 같은 규칙으로 싣는다 (applySavedLabelInfo)
// ═══════════════════════════════════════════════════════════════════

import type { LabelPrintItem } from './labelPrintService'
import { isRealComposition } from './coupangNotices'
import type { OptionIdMatch, OptionIdVia } from './labelOptionIdRules'

// ── 상수 ──────────────────────────────────────────────────────────
/** 쿠팡 S바코드 — 'S' + 숫자 (예: S0029272593586) */
const S_BARCODE = /^S\d+$/i

// ── 바코드 스캐너 입력 알아보기 (라벨 정보 입력 칸에 포커스가 있을 때 스캔한 경우) ──
//   스캐너는 글자를 사람 손보다 훨씬 빠른 간격으로 보내고 바로 Enter 를 친다.
/** 스캐너로 보는 글자 사이 최대 간격 (ms) — 사람이 빠르게 쳐도 연속 글자 간격은 보통 이보다 길다 */
export const SCANNER_KEY_GAP_MS = 30
/** 스캐너 입력으로 보는 최소 글자 수 — 바코드 · 주문번호는 이보다 짧지 않다 */
export const SCANNER_MIN_CHARS = 6
/** 스캔 값처럼 생긴 글자 — 영문 · 숫자 · '-' 만 (혼용률 · 권장연령은 한글 · % · 공백이 들어간다) */
const SCAN_CODE_LIKE = /^[A-Za-z0-9-]+$/

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 목록 한 줄의 상태 */
export type LabelScanStatus =
  | { kind: 'loading' }                              // 상품을 찾는 중
  | { kind: 'ready' }                                // 상품을 찾음 (item 이 있다)
  | { kind: 'needsConvert' }                         // 바코드로는 없음 — [주문번호 변환] 대상
  | { kind: 'noProduct' }                            // 바코드는 알지만 이 계정 상품에 없음
  | { kind: 'orderMissing' }                         // 변환: 그 주문번호가 없음
  | { kind: 'orderNoBarcode' }                       // 변환: 주문은 있는데 바코드가 비어 있음
  | { kind: 'orderAmbiguous'; barcodes: string[] }   // 변환: 한 주문번호에 바코드가 여러 개 (세트 구성품)
  | { kind: 'orderOptionMissing'; optionId: string } // 변환: 주문에 옵션 ID 만 있는데 이 계정 상품에 그 옵션 ID 가 없음
  | { kind: 'optionNoBarcode'; optionName: string }  // 옵션 ID: 옵션은 있지만 바코드도, 같은 상품의 같은 옵션도 없음
  | { kind: 'optionAmbiguous'; optionName: string; barcodes: string[] } // 옵션 ID: 같은 상품 · 같은 옵션명의 바코드가 여러 개
  | { kind: 'error'; message: string }               // 조회 실패 — 다시 시도할 수 있다

/** 스캔 목록의 한 줄 */
export interface LabelScanRow {
  /** 줄을 만들 때마다 새로 받는 번호 — 늦게 끝난 조회가 다른 줄을 고치지 않게 한다 */
  id: number
  /** 스캔한 값 (모으기 방식에서는 목록 안에서 유일, 순서대로 방식에서는 겹칠 수 있다) */
  scan: string
  /** 확정된 바코드 ('' = 아직 모름) */
  barcode: string
  /** 스캔 횟수 = 기본 장수 (모달에서 고칠 수 있다) */
  qty: number
  status: LabelScanStatus
  /** 인쇄 항목 — status 가 ready 일 때만. 장수는 qty 를 쓴다 (item.qty 는 1) */
  item: LabelPrintItem | null
  /** 옵션 ID 로 바코드를 정한 줄이면 어떻게 정했는지 (표에 보여 준다), 아니면 null */
  via: OptionIdVia | null
}

/** 스캔 방식 — 모으기 / 순서대로 */
export type LabelScanMode = 'collect' | 'sequence'

export const DEFAULT_LABEL_SCAN_MODE: LabelScanMode = 'collect'

/** 방식 고르기 버튼 (화면 순서) */
export const LABEL_SCAN_MODES: readonly { key: LabelScanMode; label: string; title: string }[] = [
  {
    key: 'collect',
    label: '모으기',
    title: '같은 값을 다시 스캔하면 수량 +1 — 인쇄할 때 같은 바코드는 한 항목으로 합칩니다',
  },
  {
    key: 'sequence',
    label: '순서대로',
    title: '스캔할 때마다 새 줄 — 스캔한 순서(순번 1번부터) 그대로 인쇄합니다',
  },
]

export const isLabelScanMode = (value: unknown): value is LabelScanMode =>
  LABEL_SCAN_MODES.some((m) => m.key === value)

/** 스캔 1회 반영 결과 — lookup 이 있으면 호출하는 쪽이 그 줄의 상품 조회를 시작한다 */
export interface ScanAddResult {
  rows: LabelScanRow[]
  lookup: { rowId: number; code: string } | null
}

/** 줄에 넣을 라벨 정보 (si_item_info 직접 입력값 — 빈 값은 '') */
export interface SavedLabelInfo {
  composition: string
  recommendedAge: string
}

/** 줄에서 라벨 정보를 저장한 결과 (입력 칸 옆 안내) */
export interface LabelInfoSaveOutcome {
  ok: boolean
  message: string
}

/** [주문번호 변환] 대상 상태 — 바코드를 아직 모르는 줄 (조회 중 · 조회 실패는 제외) */
const CONVERTIBLE_KINDS: ReadonlySet<LabelScanStatus['kind']> = new Set([
  'needsConvert',
  'orderMissing',
  'orderNoBarcode',
  'orderAmbiguous',
  'orderOptionMissing',
])

// ══════════════════════════════════════════════════════════════════
// 스캔 값
// ══════════════════════════════════════════════════════════════════

export const isSBarcode = (value: string): boolean => S_BARCODE.test(value)

/** 입력값 → 스캔 값 (앞뒤 공백 제거, S바코드는 대문자로 — DB 의 S바코드는 모두 대문자) */
export function normalizeScan(raw: string): string {
  const value = raw.trim()
  return isSBarcode(value) ? value.toUpperCase() : value
}

/** 주문 DB 조회 키 — 주문번호 · 품목번호는 모두 대문자다 (예: BZ-261211-0001, BZ-261211-0001-A01) */
export const orderKeyOf = (scan: string): string => scan.trim().toUpperCase()

// ══════════════════════════════════════════════════════════════════
// 줄 상태
// ══════════════════════════════════════════════════════════════════

/** [주문번호 변환] 대상인지 */
export const isConvertible = (row: LabelScanRow): boolean =>
  row.barcode === '' && CONVERTIBLE_KINDS.has(row.status.kind)

/** 조회가 끝나 결과가 정해진 줄인지 (조회 중 · 조회 실패가 아님) */
const isSettled = (row: LabelScanRow): boolean => row.status.kind !== 'loading' && row.status.kind !== 'error'

/** 새 줄 — '찾는 중' (S바코드는 스캔 값이 곧 바코드다) */
const newLoadingRow = (scan: string, id: number): LabelScanRow => ({
  id,
  scan,
  barcode: isSBarcode(scan) ? scan : '',
  qty: 1,
  status: { kind: 'loading' },
  item: null,
  via: null,
})

/** 인쇄 항목 복사 — data 까지 새 객체 (줄마다 따로 고쳐도 서로 번지지 않게) */
const cloneItem = (item: LabelPrintItem | null): LabelPrintItem | null =>
  item ? { ...item, data: { ...item.data } } : null

/** id 가 같은 줄만 고친다 (그사이 지워졌으면 아무 일도 없다) */
export function patchScanRow(
  rows: readonly LabelScanRow[],
  id: number,
  patch: (row: LabelScanRow) => LabelScanRow,
): LabelScanRow[] {
  return rows.map((r) => (r.id === id ? patch(r) : r))
}

/**
 * 상품 조회 결과를 줄에 반영한다
 * - 찾았으면 ready
 * - 못 찾았으면: 바코드를 아는 줄(S바코드 · 변환된 줄) = '상품 없음', 모르는 줄 = [주문번호 변환] 대상
 */
export function applyProductLookup(row: LabelScanRow, barcode: string, item: LabelPrintItem | undefined): LabelScanRow {
  if (item) return { ...row, barcode, item, status: { kind: 'ready' } }
  return row.barcode
    ? { ...row, item: null, status: { kind: 'noProduct' } }
    : { ...row, item: null, status: { kind: 'needsConvert' } }
}

/**
 * 옵션 ID 조회 결과를 줄에 반영한다 (바코드로는 못 찾은 줄)
 * - 바코드를 정했으면 그 바코드로 찾은 상품을 바코드 스캔과 같은 규칙으로 (applyProductLookup — 없으면 '상품 없음')
 * - 정하지 못했으면 그 사유 (바코드 없음 · 바코드 여러 개) — 주문번호 변환 대상이 아니다
 */
export function applyOptionIdLookup(row: LabelScanRow, match: OptionIdMatch, item: LabelPrintItem | undefined): LabelScanRow {
  switch (match.kind) {
    case 'found':
      return applyProductLookup({ ...row, barcode: match.barcode, via: match.via }, match.barcode, item)
    case 'noBarcode':
      return { ...row, item: null, via: null, status: { kind: 'optionNoBarcode', optionName: match.optionName } }
    case 'ambiguous':
      return {
        ...row,
        item: null,
        via: null,
        status: { kind: 'optionAmbiguous', optionName: match.optionName, barcodes: match.barcodes },
      }
  }
}

/** 목록의 수량 합 */
export const sumScanQty = (rows: readonly LabelScanRow[]): number => rows.reduce((sum, r) => sum + r.qty, 0)

// ══════════════════════════════════════════════════════════════════
// 스캔 1회 반영 — 방식별 (최신이 맨 위)
// ══════════════════════════════════════════════════════════════════

/**
 * 모으기: 같은 스캔 값의 줄이 있으면 수량 +1 하고 맨 위로 (found = 그 줄), 없으면 '찾는 중' 인 새 줄을 맨 위에.
 * scan 은 normalizeScan 을 거친 값이어야 한다.
 */
export function addScanRow(
  rows: readonly LabelScanRow[],
  scan: string,
  newId: number,
): { rows: LabelScanRow[]; found: LabelScanRow | null } {
  const found = rows.find((r) => r.scan === scan) ?? null
  if (found) {
    const top: LabelScanRow = { ...found, qty: found.qty + 1 }
    return { rows: [top, ...rows.filter((r) => r.id !== found.id)], found: top }
  }
  const top = newLoadingRow(scan, newId)
  return { rows: [top, ...rows], found: null }
}

/**
 * 순서대로: 항상 새 줄(수량 1)을 맨 위에. 같은 값을 수십 번 스캔해도 조회는 한 번만 한다:
 * - 같은 스캔 값으로 조회가 끝난 줄이 있으면 그 결과(바코드 · 상태 · 인쇄 항목)를 그대로 쓴다
 * - 같은 값을 찾는 중인 줄이 있으면 '찾는 중' 으로만 넣는다 — 그 조회 결과가 같이 들어온다 (patchLookupResult)
 * - 둘 다 없으면(처음 · 조회 실패만 있음) 새로 조회한다
 */
export function addSequenceScanRow(rows: readonly LabelScanRow[], scan: string, newId: number): ScanAddResult {
  const settled = rows.find((r) => r.scan === scan && isSettled(r))
  if (settled) {
    const top: LabelScanRow = { ...settled, id: newId, qty: 1, item: cloneItem(settled.item) }
    return { rows: [top, ...rows], lookup: null }
  }
  const top = newLoadingRow(scan, newId)
  const pending = rows.some((r) => r.scan === scan && r.status.kind === 'loading')
  return { rows: [top, ...rows], lookup: pending ? null : { rowId: newId, code: scan } }
}

/**
 * 상품 조회 결과 반영 — 조회를 시작한 줄(id) + 같은 스캔 값으로 '찾는 중' 인 줄
 * (순서대로 방식에서 조회를 기다리며 들어온 줄. 모으기 방식에서는 같은 값의 줄이 하나뿐이라 id 줄만 해당)
 */
export function patchLookupResult(
  rows: readonly LabelScanRow[],
  rowId: number,
  scan: string,
  patch: (row: LabelScanRow) => LabelScanRow,
): LabelScanRow[] {
  return rows.map((r) => (r.id === rowId || (r.scan === scan && r.status.kind === 'loading') ? patch(r) : r))
}

/** 방식에 맞게 스캔 1회를 반영한다 — 조회가 필요한 줄을 같이 돌려준다 */
export function addScanRowInMode(
  rows: readonly LabelScanRow[],
  scan: string,
  newId: number,
  mode: LabelScanMode,
): ScanAddResult {
  if (mode === 'sequence') return addSequenceScanRow(rows, scan, newId)

  const { rows: next, found } = addScanRow(rows, scan, newId)
  if (!found) return { rows: next, lookup: { rowId: newId, code: scan } }
  // 조회 실패였던 줄은 다시 찾는다
  if (found.status.kind === 'error') {
    return {
      rows: patchScanRow(next, found.id, (r) => ({ ...r, status: { kind: 'loading' } })),
      lookup: { rowId: found.id, code: found.barcode || found.scan },
    }
  }
  return { rows: next, lookup: null }
}

// ══════════════════════════════════════════════════════════════════
// 엑셀 불러오기 — 불러온 행을 목록에 넣는다 (labelScanExcel.ts 가 읽은 행)
//   · 넣는 자리 = 지금 목록의 아래 (불러온 목록은 지금 스캔보다 먼저 한 일 — 순서대로 방식이면 먼저 찍힌다),
//     엑셀 행 순서 그대로 (엑셀 위 → 아래 = 표 위 → 아래)
//   · 모으기: 같은 스캔 값은 한 줄 — 목록에 있으면 그 줄 수량에 더하고(자리는 그대로), 파일 안의 같은 값은 합친다
//   · 순서대로: 엑셀 한 행 = 한 줄(수량은 엑셀 값)
//   · 바코드를 아는 행은 바코드로 찾는다(주문번호 · 옵션 ID 로 찍었던 줄도 다시 변환하지 않게).
//     조회는 스캔 값마다 한 번 — 같은 값으로 '찾는 중' 인 줄은 같은 결과를 받는다(patchLookupResult)
// ══════════════════════════════════════════════════════════════════

/** 불러올 한 행 (labelScanExcel.ScanImportEntry 와 같은 모양 — 규칙 파일이 엑셀 모듈을 모르게 따로 둔다) */
export interface ScanImportInput {
  scan: string
  /** 이미 아는 바코드 ('' = 모름) */
  barcode: string
  qty: number
}

/** 불러오기로 새로 찾을 줄 — code = 찾을 값(바코드를 알면 바코드, 아니면 스캔 값) */
export interface ScanImportLookup {
  rowId: number
  scan: string
  code: string
}

export interface ScanImportResult {
  rows: LabelScanRow[]
  lookups: ScanImportLookup[]
  /** 새로 만든 줄 수 · 기존 줄에 수량만 더한 줄 수 */
  added: number
  merged: number
  /** 다음 줄 번호 */
  nextId: number
}

/** 불러온 행 → '찾는 중' 인 새 줄 (바코드를 알면 그 바코드) */
const importedRow = (entry: ScanImportInput, id: number): LabelScanRow => {
  const row = newLoadingRow(entry.scan, id)
  return { ...row, barcode: entry.barcode || row.barcode, qty: entry.qty }
}

export function importScanEntries(
  rows: readonly LabelScanRow[],
  entries: readonly ScanImportInput[],
  startId: number,
  mode: LabelScanMode,
): ScanImportResult {
  let nextId = startId
  const added: LabelScanRow[] = []
  const lookups: ScanImportLookup[] = []
  const lookedUp = new Set<string>()
  const pushLookup = (row: LabelScanRow) => {
    if (lookedUp.has(row.scan)) return
    lookedUp.add(row.scan)
    lookups.push({ rowId: row.id, scan: row.scan, code: row.barcode || row.scan })
  }

  // ── 순서대로: 엑셀 한 행 = 한 줄 ──
  if (mode === 'sequence') {
    for (const entry of entries) {
      const row = importedRow(entry, nextId++)
      added.push(row)
      pushLookup(row)
    }
    return { rows: [...rows, ...added], lookups, added: added.length, merged: 0, nextId }
  }

  // ── 모으기: 파일 안의 같은 값을 먼저 합친다 (자리 = 처음 나온 행, 바코드 = 처음 나온 바코드) ──
  const byScan = new Map<string, ScanImportInput>()
  for (const entry of entries) {
    const prev = byScan.get(entry.scan)
    if (prev) byScan.set(entry.scan, { ...prev, barcode: prev.barcode || entry.barcode, qty: prev.qty + entry.qty })
    else byScan.set(entry.scan, { ...entry })
  }

  // ── 목록에 있는 값은 수량만 더한다 (조회 실패였던 줄은 다시 찾는다) ──
  let merged = 0
  const existing = new Map(rows.map((r) => [r.scan, r]))
  const next = rows.map((row) => {
    const entry = byScan.get(row.scan)
    if (!entry) return row
    merged += 1
    if (row.status.kind !== 'error') return { ...row, qty: row.qty + entry.qty }
    const retry: LabelScanRow = { ...row, qty: row.qty + entry.qty, status: { kind: 'loading' } }
    pushLookup(retry)
    return retry
  })
  for (const entry of byScan.values()) {
    if (existing.has(entry.scan)) continue
    const row = importedRow(entry, nextId++)
    added.push(row)
    pushLookup(row)
  }
  return { rows: [...next, ...added], lookups, added: added.length, merged, nextId }
}

// ══════════════════════════════════════════════════════════════════
// 방식 전환: 순서대로 → 모으기 — 같은 스캔 값의 줄을 한 줄로
//   · 자리 = 그 값의 맨 위(가장 최근) 줄 자리, 수량 = 합
//   · 남길 줄(id · 바코드 · 상태 · 인쇄 항목) = 상품을 찾은 줄 > 결과가 정해진 줄 > 조회 중 > 조회 실패,
//     같은 등급이면 위쪽 줄. 조회 중인 줄을 남기면 그 조회 결과가 id 로 들어온다
//     (빠진 줄의 늦은 결과는 patchScanRow 가 그냥 버린다)
// ══════════════════════════════════════════════════════════════════

const keepRank = (row: LabelScanRow): number => {
  switch (row.status.kind) {
    case 'ready': return 0
    case 'loading': return 2
    case 'error': return 3
    default: return 1
  }
}

export function collectScanRows(rows: readonly LabelScanRow[]): LabelScanRow[] {
  const groups = new Map<string, LabelScanRow[]>()
  for (const row of rows) {
    const group = groups.get(row.scan)
    if (group) group.push(row)
    else groups.set(row.scan, [row])
  }
  // Map 은 넣은 순서를 지킨다 → 각 값의 맨 위 줄 자리 순서
  return Array.from(groups.values(), (group) => {
    if (group.length === 1) return group[0]
    const keep = group.reduce((best, row) => (keepRank(row) < keepRank(best) ? row : best))
    return { ...keep, qty: sumScanQty(group) }
  })
}

// ══════════════════════════════════════════════════════════════════
// 인쇄 순서
// ══════════════════════════════════════════════════════════════════

/**
 * 인쇄할 순서의 줄 목록
 * - 모으기: 표 순서 그대로(위 → 아래 = 최근에 스캔한 값부터)
 * - 순서대로: 스캔한 순서(표의 아래 → 위 = 먼저 스캔한 줄부터)
 */
export function rowsInPrintOrder(rows: readonly LabelScanRow[], mode: LabelScanMode): LabelScanRow[] {
  return mode === 'sequence' ? [...rows].reverse() : [...rows]
}

/** 순서대로 방식의 줄 순번 (1 = 가장 먼저 스캔 = 가장 먼저 인쇄) — 표는 최신이 위라서 아래부터 센다 */
export const sequenceNumberOf = (index: number, total: number): number => total - index

/**
 * 같은 바코드의 인쇄 항목을 하나로 합친다 (장수는 더하고, 순서는 처음 나온 자리) — 모으기 방식만
 * - 한 상품을 바코드로도 주문번호로도 스캔하면 줄은 둘이지만 라벨은 같다
 */
export function mergeLabelItemsByBarcode(items: readonly LabelPrintItem[]): LabelPrintItem[] {
  const merged = new Map<string, LabelPrintItem>()
  for (const item of items) {
    const barcode = String(item.data.barcode ?? '')
    const prev = merged.get(barcode)
    if (prev) prev.qty += item.qty
    else merged.set(barcode, { ...item })
  }
  return Array.from(merged.values())
}

// ══════════════════════════════════════════════════════════════════
// 라벨 정보 — 이 화면에서 받은 혼용률 · 권장연령
// ══════════════════════════════════════════════════════════════════

/** 입력 칸에서 받는 값의 이름 (labelInfoRules.missingLabelFields 의 이름과 같다) */
export const LABEL_INFO_FIELD = { composition: '혼용률', recommendedAge: '권장연령' } as const

/** 바코드 · 주문번호처럼 생긴 값인지 (숫자가 있고 영문 · 숫자 · '-' 만, SCANNER_MIN_CHARS 글자 이상) */
export function looksLikeScanCode(value: string): boolean {
  const v = value.trim()
  return v.length >= SCANNER_MIN_CHARS && SCAN_CODE_LIKE.test(v) && /\d/.test(v)
}

/**
 * Enter 직전에 스캐너처럼 빠르게 이어 들어온 글자 수 (아니면 0)
 * @param keyTimes 글자 키를 누른 시각들 (글자가 아닌 키를 누르면 호출하는 쪽이 비운다)
 * 끝에서부터 글자 사이 간격이 모두 SCANNER_KEY_GAP_MS 안인 글자가 SCANNER_MIN_CHARS 개 이상이면 스캐너 입력으로 본다.
 * 마지막 글자 → Enter 간격은 보지 않는다 — 그런 연속 입력 자체가 사람 손으로는 나오지 않고,
 * Enter 를 붙이지 않는 스캐너로 찍은 뒤 사람이 Enter 를 쳐도 스캔으로 넘기는 편이 맞다.
 */
export function scannerBurstLength(keyTimes: readonly number[]): number {
  if (keyTimes.length === 0) return 0
  let count = 1
  for (let i = keyTimes.length - 1; i > 0; i--) {
    if (keyTimes[i] - keyTimes[i - 1] > SCANNER_KEY_GAP_MS) break
    count += 1
  }
  return count >= SCANNER_MIN_CHARS ? count : 0
}

/** 빠진 값 입력 → 저장할 값 · 안내. 빈 칸은 건너뛰고(나머지만 저장), 하나도 없으면 안내 */
export function validateLabelInfoInput(
  missing: readonly string[],
  draft: { composition: string; recommendedAge: string },
): { ok: true; values: Partial<SavedLabelInfo> } | { ok: false; message: string } {
  const values: Partial<SavedLabelInfo> = {}
  if (missing.includes(LABEL_INFO_FIELD.composition)) {
    const composition = draft.composition.trim()
    if (looksLikeScanCode(composition)) return { ok: false, message: `'${composition}' 은(는) 바코드처럼 보여 혼용률로 저장하지 않습니다` }
    if (composition && !isRealComposition(composition)) {
      return { ok: false, message: `'${composition}' 은(는) 혼용률이 아니라 안내 문구라 저장할 수 없습니다. 실제 소재를 입력하세요 (예: 면 95%, 폴리우레탄 5%)` }
    }
    if (composition) values.composition = composition
  }
  if (missing.includes(LABEL_INFO_FIELD.recommendedAge)) {
    const age = draft.recommendedAge.trim()
    if (looksLikeScanCode(age)) return { ok: false, message: `'${age}' 은(는) 바코드처럼 보여 권장연령으로 저장하지 않습니다` }
    if (age) values.recommendedAge = age
  }
  if (Object.keys(values).length === 0) return { ok: false, message: `${missing.join(' · ')} 값을 입력하세요` }
  return { ok: true, values }
}

/**
 * 저장한 라벨 정보를 같은 바코드의 모든 줄(상품을 찾은 줄)에 싣는다 — labelService.applyLabelInfo 와 같은 규칙
 * (직접 입력 혼용률은 실제 값일 때만 쿠팡 값보다 우선, 권장연령은 있으면 싣는다)
 */
export function applySavedLabelInfo(
  rows: readonly LabelScanRow[],
  barcode: string,
  info: SavedLabelInfo,
): LabelScanRow[] {
  const composition = info.composition.trim()
  const age = info.recommendedAge.trim()
  return rows.map((row) => {
    if (row.status.kind !== 'ready' || !row.item || row.barcode !== barcode) return row
    const data = { ...row.item.data }
    if (isRealComposition(composition)) data.composition = composition
    if (age) data.recommanded_age = age
    return { ...row, item: { ...row.item, data } }
  })
}
