// ═══════════════════════════════════════════════════════════════════
// 상품라벨 스캔 목록 — 엑셀 저장 · 불러오기 (/label-print, 2026-12-12)
//   화면을 새로 열 때마다(배포 · 새로고침) 다시 스캔하지 않도록, 목록을 엑셀로 내려받았다가 다시 올린다.
//
//   ── 저장 ──
//     표 순서 그대로(위 → 아래) 한 줄 = 엑셀 한 행. 스캔 값 · 바코드 · 수량이 다시 불러올 때 쓰는 칸이고,
//     상품명 · 혼용률 · 상태 같은 나머지 칸은 사람이 보는 참고값이다(불러올 때 읽지 않는다 — DB 에서 새로 찾는다).
//
//   ── 불러오기 ──
//     머리글 행(앞쪽 10행 안)에서 '스캔' · '바코드' · '수량' 열을 이름으로 찾는다. 이 화면이 저장한 파일이 아니어도
//     바코드 열만 있으면 된다(수량 열이 없거나 칸이 비면 1). 엑셀 행 순서 = 표 순서(위 → 아래).
//     한 행이라도 읽지 못하면(바코드 · 스캔 값이 둘 다 빔은 건너뜀, 수량이 양의 정수가 아님, 숫자 셀 자릿수 손실)
//     아무것도 넣지 않는다 — 일부만 들어간 목록으로 라벨을 찍지 않게.
//     줄 반영 규칙은 labelScanRules.importScanEntries, 상품 찾기는 useLabelPrint(스캔과 같은 길).
// ═══════════════════════════════════════════════════════════════════

import * as XLSX from 'xlsx'
import { readExcelIdCell } from '../utils/excelCell'
import { normalizeScan, type LabelScanMode, type LabelScanRow } from './labelScanRules'

// ── 상수 ──────────────────────────────────────────────────────────
const SHEET_NAME = '상품라벨'
/** 머리글을 찾는 범위 (앞쪽 행 수) */
const HEADER_SEARCH_ROWS = 10
/** 한 번에 불러오는 최대 행 수 — 줄마다 상품을 다시 찾으므로 너무 크면 조회가 길어진다 */
export const SCAN_IMPORT_LIMIT = 2000

/** 머리글 이름 (저장 = 첫 이름, 불러오기 = 이름들 중 하나와 같으면) — 공백 · 대소문자 무시 */
const HEADER_ALIASES = {
  scan: ['스캔', '스캔값', '스캔 값'],
  barcode: ['바코드', 'barcode', '상품바코드'],
  qty: ['수량', '장수', 'qty'],
} as const

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 불러온 한 행 */
export interface ScanImportEntry {
  /** 스캔 값 (스캔 열이 없거나 비면 바코드) */
  scan: string
  /** 이미 정해진 바코드 ('' = 모름 — 스캔 값으로 찾는다) */
  barcode: string
  qty: number
}

export type ScanImportParse =
  | { ok: true; entries: ScanImportEntry[]; skippedBlank: number }
  | { ok: false; errors: string[] }

/** 표의 참고 칸 — 화면(LabelPrint.tsx)이 보여 주는 값과 같은 글자로 저장한다 */
export interface ScanExportExtras {
  itemName: string
  optionName: string
  itemCode: string
  audience: string
  composition: string
  recommendedAge: string
  status: string
}

// ══════════════════════════════════════════════════════════════════
// 저장
// ══════════════════════════════════════════════════════════════════

const EXPORT_HEADERS = [
  '순번', HEADER_ALIASES.scan[0], HEADER_ALIASES.barcode[0], '상품명', '옵션명', '출고코드',
  '구분', '혼용률', '권장연령', HEADER_ALIASES.qty[0], '상태',
] as const

/**
 * 표 → 엑셀 행 (머리글 포함). 순번은 순서대로 방식에서만 채운다(인쇄 순서 — 1 = 맨 아래 줄).
 * 바코드 · 스캔 값은 글자로 넣는다(숫자 셀이 되면 엑셀이 자릿수를 깎을 수 있다).
 */
export function buildScanListAoA(
  rows: readonly LabelScanRow[],
  mode: LabelScanMode,
  extrasOf: (row: LabelScanRow) => ScanExportExtras,
): (string | number)[][] {
  const body = rows.map((row, index) => {
    const x = extrasOf(row)
    return [
      mode === 'sequence' ? rows.length - index : '',
      row.scan, row.barcode, x.itemName, x.optionName, x.itemCode,
      x.audience, x.composition, x.recommendedAge, row.qty, x.status,
    ]
  })
  return [[...EXPORT_HEADERS], ...body]
}

/** 파일 이름 — 상품라벨_목록_20261212_1705.xlsx (이 PC 시각) */
export function scanListFileName(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `상품라벨_목록_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}.xlsx`
}

/** 내려받기 (브라우저) */
export function downloadScanList(aoa: (string | number)[][], fileName: string): void {
  const sheet = XLSX.utils.aoa_to_sheet(aoa)
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, SHEET_NAME)
  XLSX.writeFile(book, fileName)
}

// ══════════════════════════════════════════════════════════════════
// 불러오기
// ══════════════════════════════════════════════════════════════════

const headerKey = (v: unknown): string => String(v ?? '').replace(/\s+/g, '').toLowerCase()
const ALIAS_KEYS = {
  scan: HEADER_ALIASES.scan.map(headerKey),
  barcode: HEADER_ALIASES.barcode.map(headerKey),
  qty: HEADER_ALIASES.qty.map(headerKey),
}

/** 머리글 행 → 열 위치 (-1 = 없음) */
function findColumns(header: readonly unknown[]): { scan: number; barcode: number; qty: number } {
  const keys = header.map(headerKey)
  const find = (aliases: readonly string[]) => keys.findIndex((k) => aliases.includes(k))
  return { scan: find(ALIAS_KEYS.scan), barcode: find(ALIAS_KEYS.barcode), qty: find(ALIAS_KEYS.qty) }
}

/** 수량 칸 — 빈칸 = 1, 아니면 양의 정수만 (글자는 쉼표 · 공백을 뗀다) */
function readQty(v: unknown): number | null {
  if (v == null || (typeof v === 'string' && v.trim() === '')) return 1
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, ''))
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * 시트 행(raw) → 불러올 행. 순수 함수.
 * @param aoa sheet_to_json({ header: 1, raw: true }) 결과
 */
export function parseScanListAoA(aoa: readonly (readonly unknown[])[]): ScanImportParse {
  // ── 머리글: 앞쪽 행 중 바코드 또는 스캔 열이 있는 첫 행 ──
  let headerIndex = -1
  let cols = { scan: -1, barcode: -1, qty: -1 }
  for (let i = 0; i < Math.min(aoa.length, HEADER_SEARCH_ROWS); i++) {
    const found = findColumns(aoa[i] ?? [])
    if (found.scan >= 0 || found.barcode >= 0) { headerIndex = i; cols = found; break }
  }
  if (headerIndex < 0) {
    return { ok: false, errors: [`머리글에 '${HEADER_ALIASES.barcode[0]}' 또는 '${HEADER_ALIASES.scan[0]}' 열이 없습니다 (앞쪽 ${HEADER_SEARCH_ROWS}행 안)`] }
  }

  // ── 행 ──
  const entries: ScanImportEntry[] = []
  const errors: string[] = []
  let skippedBlank = 0
  for (let i = headerIndex + 1; i < aoa.length; i++) {
    const row = aoa[i] ?? []
    const excelRow = i + 1
    const scanCell = cols.scan >= 0 ? readExcelIdCell(row[cols.scan]) : { value: '', error: null }
    const barcodeCell = cols.barcode >= 0 ? readExcelIdCell(row[cols.barcode]) : { value: '', error: null }
    if (scanCell.error || barcodeCell.error) {
      errors.push(`${excelRow}행: ${scanCell.error ?? barcodeCell.error}`)
      continue
    }
    const scan = normalizeScan(scanCell.value || barcodeCell.value)
    if (!scan) { skippedBlank += 1; continue }
    const qty = cols.qty >= 0 ? readQty(row[cols.qty]) : 1
    if (qty === null) {
      errors.push(`${excelRow}행: 수량 '${String(row[cols.qty])}' 은(는) 1 이상의 정수가 아닙니다`)
      continue
    }
    entries.push({ scan, barcode: normalizeScan(barcodeCell.value), qty })
  }

  if (errors.length > 0) return { ok: false, errors }
  if (entries.length === 0) return { ok: false, errors: ['불러올 행이 없습니다 (바코드 · 스캔 값이 모두 비어 있음)'] }
  if (entries.length > SCAN_IMPORT_LIMIT) {
    return { ok: false, errors: [`한 번에 ${SCAN_IMPORT_LIMIT.toLocaleString()}행까지 불러올 수 있습니다 (이 파일 ${entries.length.toLocaleString()}행)`] }
  }
  return { ok: true, entries, skippedBlank }
}

/** 파일 → 불러올 행 (첫 시트). 읽지 못하면 errors */
export async function readScanListFile(file: File): Promise<ScanImportParse> {
  if (!/\.(xlsx|xls)$/i.test(file.name)) return { ok: false, errors: ['엑셀 파일(.xlsx · .xls)만 불러올 수 있습니다'] }
  let wb: XLSX.WorkBook
  try {
    wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
  } catch (e) {
    console.error('[readScanListFile]', e)
    return { ok: false, errors: ['엑셀 파일을 읽지 못했습니다'] }
  }
  const sheetName = wb.SheetNames.includes(SHEET_NAME) ? SHEET_NAME : wb.SheetNames[0]
  const ws = sheetName ? wb.Sheets[sheetName] : undefined
  if (!ws) return { ok: false, errors: ['시트가 없습니다'] }
  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false })
  return parseScanListAoA(aoa)
}
