// ═══════════════════════════════════════════════════════════════════
// useLabelPrint — 상품라벨(/label-print — 라벨 출력 › 상품라벨) 화면 상태 · 동작
//   - 스캔(입력 + Enter): 목록 맨 위에 줄을 넣고 이 계정 상품에서 바코드로 찾는다
//       · 바코드로 못 찾은 옵션 ID(숫자 10~11자리)는 그 옵션 · 같은 상품의 같은 옵션명 옵션의 바코드로 찾는다
//       · 모으기(기본): 같은 값을 또 스캔하면 수량 +1 (조회 실패였던 줄은 다시 찾는다)
//       · 순서대로: 스캔할 때마다 새 줄 — 인쇄 순서 = 스캔 순서. 방식은 이 브라우저에 기억한다
//   - [주문번호 변환]: 바코드를 못 찾은 줄(주문번호로 보이는 값)을 주문 DB 에서 바코드로 바꾼 뒤 상품을 찾는다
//   - 빠진 라벨 정보(혼용률 · 키즈 권장연령) 저장: 줄에서 받아 si_item_info 에 빈칸만 쓰고 같은 바코드의 줄에 싣는다
//   - [엑셀 저장] · [엑셀 불러오기]: 목록을 엑셀로 내려받고 다시 올린다 — 올리면 상품 · 라벨 정보는 다시 찾는다
//   - [라벨출력]: 인쇄 직전에 라벨 정보를 새로 읽고, 출력 조건에 걸린 줄을 빼고 모달을 연다
//   목록은 화면 상태다 (라벨 정보 저장 말고는 DB 에 쓰지 않는다).
//   규칙은 services/labelScanRules.ts (순수 함수), 조회는 services/labelScanService.ts.
//
//   조회가 끝나기 전에 줄이 지워지거나 다시 만들어질 수 있어서, 결과는 줄 번호(id)로만 반영한다.
//   rowsRef 는 방금 반영한 목록을 바로 읽기 위한 것 — 스캔이 연달아 들어와도 같은 값을 두 줄로 만들지 않는다.
// ═══════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getOrderUserId } from '../services/supabase'
import { isOrderSupabaseConfigured } from '../services/orderSupabase'
import { itemAudience, type LabelPrintItem } from '../services/labelPrintService'
import {
  blockedLabelSummary,
  getCurrentLabelAccount,
  labelItemBlockReason,
  splitPrintableLabelItems,
} from '../services/labelService'
import { buildScanLabelItems, fetchOrderBarcodes, lookupOptionIdScan } from '../services/labelScanService'
import { isOptionIdLike } from '../services/labelOptionIdRules'
import { saveMissingLabelInfo } from '../services/productLabelInfoService'
import { fillSiblingCompositions } from '../services/compositionFillService'
import {
  buildScanListAoA,
  downloadScanList,
  readScanListFile,
  scanListFileName,
  type ScanExportExtras,
} from '../services/labelScanExcel'
import {
  DEFAULT_LABEL_SCAN_MODE,
  addScanRowInMode,
  applyOptionIdLookup,
  applyProductLookup,
  applySavedLabelInfo,
  collectScanRows,
  importScanEntries,
  isConvertible,
  isLabelScanMode,
  mergeLabelItemsByBarcode,
  normalizeScan,
  orderKeyOf,
  patchLookupResult,
  patchScanRow,
  rowsInPrintOrder,
  sumScanQty,
  type LabelInfoSaveOutcome,
  type LabelScanMode,
  type LabelScanRow,
  type SavedLabelInfo,
  type ScanImportLookup,
} from '../services/labelScanRules'

// ── 타입 ──────────────────────────────────────────────────────────
/** 입력폼 아래 안내 한 줄 */
export interface LabelPrintNotice {
  tone: 'error' | 'success'
  text: string
}

/** 라벨출력 모달에 넘기는 값 */
/** [주문번호 변환] 중 주문의 옵션 ID 조회 결과 (result null = 이 계정에 없는 옵션 ID) */
type OptionIdConvertResult =
  | { kind: 'done'; result: Awaited<ReturnType<typeof lookupOptionIdScan>> }
  | { kind: 'error'; message: string }

interface PrintModalState {
  open: boolean
  items: LabelPrintItem[]
  notice: string | null
}

const CLOSED_MODAL: PrintModalState = { open: false, items: [], notice: null }
/** 엑셀 불러오기 — 옵션 ID 조회를 한꺼번에 몇 개씩 보낼지 (줄마다 2~4번 조회한다) */
const OPTION_LOOKUP_CONCURRENCY = 4
/** 불러오기 오류 안내에 보여 줄 최대 줄 수 */
const IMPORT_ERROR_PREVIEW = 3
const LOGIN_REQUIRED = '로그인 정보가 없습니다. 다시 로그인해주세요.'

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e))

// ── 스캔 방식 기억 (이 브라우저) ──────────────────────────────────
//   계정과 무관한 작업 방식이라 사용자 구분 없이 둔다 (홈 순위 기준 home_ranking_basis 와 같은 성격)
const SCAN_MODE_STORAGE_KEY = 'label_print_scan_mode'

const readScanMode = (): LabelScanMode => {
  try {
    const saved = localStorage.getItem(SCAN_MODE_STORAGE_KEY)
    return isLabelScanMode(saved) ? saved : DEFAULT_LABEL_SCAN_MODE
  } catch {
    return DEFAULT_LABEL_SCAN_MODE
  }
}

export function useLabelPrint() {
  // ═══════════════════════════════════════════════════════════════
  // 상태
  // ═══════════════════════════════════════════════════════════════
  const [rows, setRows] = useState<LabelScanRow[]>([])
  const rowsRef = useRef<LabelScanRow[]>([])
  const nextIdRef = useRef(1)
  const [scanInput, setScanInput] = useState('')
  const [notice, setNotice] = useState<LabelPrintNotice | null>(null)
  const [isConverting, setIsConverting] = useState(false)
  const [isPreparing, setIsPreparing] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  const busyRef = useRef(false)          // 변환 · 인쇄 준비의 재진입 방지
  const [modal, setModal] = useState<PrintModalState>(CLOSED_MODAL)
  const scanRef = useRef<HTMLInputElement>(null)
  const [scanMode, setScanModeState] = useState<LabelScanMode>(readScanMode)
  const scanModeRef = useRef<LabelScanMode>(scanMode)

  /** 목록을 바꾼다 — ref 를 먼저 고쳐서 바로 다음 스캔이 새 목록을 본다 */
  const updateRows = useCallback((fn: (prev: LabelScanRow[]) => LabelScanRow[]) => {
    rowsRef.current = fn(rowsRef.current)
    setRows(rowsRef.current)
  }, [])

  // ── 처음 들어오면 스캔 칸으로 ──
  useEffect(() => { scanRef.current?.focus() }, [])

  // ═══════════════════════════════════════════════════════════════
  // 상품 찾기 (줄 하나)
  // ═══════════════════════════════════════════════════════════════

  /**
   * 그 줄의 바코드(모르면 스캔 값)로 상품을 찾아 반영한다.
   * 바코드로 못 찾았고 스캔 값 그대로가 옵션 ID 처럼 생겼으면 옵션 ID 로 바코드를 정해 찾는다
   * (못 찾으면 예전처럼 [주문번호 변환] 대상). 변환한 바코드로 찾는 줄(code ≠ 스캔 값)은 옵션 ID 로 보지 않는다.
   * 같은 스캔 값으로 조회를 기다리던 줄(순서대로 방식)에도 같은 결과를 넣는다 — patchLookupResult
   */
  const lookupRow = useCallback(async (rowId: number, code: string) => {
    const scan = rowsRef.current.find((r) => r.id === rowId)?.scan ?? code
    const account = getCurrentLabelAccount()
    if (!account) {
      updateRows((prev) => patchLookupResult(prev, rowId, scan, (r) => ({ ...r, item: null, status: { kind: 'error', message: LOGIN_REQUIRED } })))
      return
    }
    try {
      const items = await buildScanLabelItems(account.id, [code])
      const item = items.get(code)
      if (!item && code === scan && isOptionIdLike(code)) {
        const byOptionId = await lookupOptionIdScan(account.id, code)
        if (byOptionId) {
          updateRows((prev) => patchLookupResult(prev, rowId, scan, (r) => applyOptionIdLookup(r, byOptionId.match, byOptionId.item)))
          return
        }
      }
      updateRows((prev) => patchLookupResult(prev, rowId, scan, (r) => applyProductLookup(r, code, item)))
    } catch (e) {
      console.error('[useLabelPrint] 상품 조회 실패:', e)
      updateRows((prev) => patchLookupResult(prev, rowId, scan, (r) => ({ ...r, item: null, status: { kind: 'error', message: errorText(e) } })))
    }
  }, [updateRows])

  // ═══════════════════════════════════════════════════════════════
  // 입력
  // ═══════════════════════════════════════════════════════════════

  /** 스캔 값 하나를 지금 방식으로 목록에 반영하고, 조회가 필요한 줄이면 상품을 찾는다 */
  const addScan = useCallback((raw: string) => {
    const scan = normalizeScan(raw)
    if (!scan) return
    setNotice(null)
    const { rows: next, lookup } = addScanRowInMode(rowsRef.current, scan, nextIdRef.current, scanModeRef.current)
    nextIdRef.current += 1   // 새 줄을 안 만들었어도 번호는 넘긴다 (번호는 겹치지만 않으면 된다)
    updateRows(() => next)
    if (lookup) void lookupRow(lookup.rowId, lookup.code)
  }, [updateRows, lookupRow])

  /** 스캔 칸 Enter */
  const submitScan = useCallback(() => {
    if (!normalizeScan(scanInput)) return
    setScanInput('')
    addScan(scanInput)
  }, [scanInput, addScan])

  /** 라벨 정보 입력 칸에 들어온 스캐너 입력 → 스캔으로 넘기고 스캔 칸으로 돌아간다 */
  const submitScanFromElsewhere = useCallback((raw: string) => {
    addScan(raw)
    scanRef.current?.focus()
  }, [addScan])

  // ═══════════════════════════════════════════════════════════════
  // 스캔 방식 (모으기 / 순서대로)
  //   순서대로 → 모으기: 있는 줄을 모으기 규칙으로 합친다 (같은 값 수량 합산)
  //   모으기 → 순서대로: 있는 줄은 그대로, 다음 스캔부터
  // ═══════════════════════════════════════════════════════════════
  const setScanMode = useCallback((next: LabelScanMode) => {
    if (busyRef.current || next === scanModeRef.current) return
    scanModeRef.current = next
    setScanModeState(next)
    if (next === 'collect') updateRows((prev) => collectScanRows(prev))
    try {
      localStorage.setItem(SCAN_MODE_STORAGE_KEY, next)
    } catch {
      // 저장소를 못 쓰면 기억만 안 될 뿐이다
    }
    scanRef.current?.focus()
  }, [updateRows])

  /** 조회 실패 줄 다시 찾기 */
  const retryRow = useCallback((rowId: number) => {
    const row = rowsRef.current.find((r) => r.id === rowId)
    if (!row || row.status.kind !== 'error') return
    updateRows((prev) => patchScanRow(prev, rowId, (r) => ({ ...r, status: { kind: 'loading' } })))
    void lookupRow(rowId, row.barcode || row.scan)
  }, [updateRows, lookupRow])

  /** 목록에서 한 줄 빼기 */
  const removeRow = useCallback((rowId: number) => {
    updateRows((prev) => prev.filter((r) => r.id !== rowId))
    scanRef.current?.focus()
  }, [updateRows])

  /** 목록 비우기 */
  const clearRows = useCallback(() => {
    if (rowsRef.current.length === 0) return
    if (!window.confirm(`스캔 목록 ${rowsRef.current.length.toLocaleString()}줄을 모두 비울까요?`)) return
    updateRows(() => [])
    setNotice(null)
    scanRef.current?.focus()
  }, [updateRows])

  // ═══════════════════════════════════════════════════════════════
  // 빠진 라벨 정보 저장 (줄의 입력 칸)
  //   si_item_info 의 빈칸만 쓰고(productLabelInfoService.saveMissingLabelInfo), 저장 뒤의 값을
  //   같은 바코드의 모든 줄에 싣는다. 인쇄 직전 재확인은 [라벨출력] 이 그대로 한다
  // ═══════════════════════════════════════════════════════════════
  const saveLabelInfo = useCallback(async (barcode: string, values: Partial<SavedLabelInfo>): Promise<LabelInfoSaveOutcome> => {
    const account = getCurrentLabelAccount()
    if (!account) return { ok: false, message: LOGIN_REQUIRED }
    try {
      const saved = await saveMissingLabelInfo(account.id, barcode, values)
      updateRows((prev) => applySavedLabelInfo(prev, barcode, saved))
      scanRef.current?.focus()
      const notes: string[] = []
      if (saved.skipped.length > 0) notes.push(`${saved.skipped.join(' · ')} 은(는) 그사이 다른 화면에서 입력된 값을 씁니다`)

      // ── 같은 상품의 다른 옵션에도 혼용률 (빈칸만 · 권장연령은 사이즈마다 달라 그 바코드에만) ──
      //    실패해도 이 바코드의 저장은 끝났으므로 안내만 한다
      if (values.composition && saved.composition) {
        try {
          const siblings = await fillSiblingCompositions(account.id, barcode, saved.composition)
          if (siblings.length > 0) {
            updateRows((prev) => siblings.reduce(
              (rows, b) => applySavedLabelInfo(rows, b, { composition: saved.composition, recommendedAge: '' }),
              prev,
            ))
            notes.push(`같은 상품 옵션 ${siblings.length}개에도 넣었습니다`)
          }
        } catch (e) {
          console.error('[useLabelPrint] 같은 상품 옵션 혼용률 저장 실패:', e)
          notes.push(`같은 상품의 다른 옵션에는 넣지 못했습니다: ${errorText(e)}`)
        }
      }
      return { ok: true, message: notes.length > 0 ? `저장했습니다 — ${notes.join(' · ')}` : '저장했습니다' }
    } catch (e) {
      console.error('[useLabelPrint] 라벨 정보 저장 실패:', e)
      return { ok: false, message: `저장하지 못했습니다: ${errorText(e)}` }
    }
  }, [updateRows])

  // ═══════════════════════════════════════════════════════════════
  // 엑셀 저장 · 불러오기 (화면을 다시 열어도 다시 스캔하지 않게 — 규칙 services/labelScanExcel.ts)
  // ═══════════════════════════════════════════════════════════════

  /** [엑셀 저장] — 표 순서 그대로. 참고 칸(상품명 · 상태 등)의 글자는 화면이 정한다(extrasOf) */
  const exportList = useCallback((extrasOf: (row: LabelScanRow) => ScanExportExtras) => {
    const current = rowsRef.current
    if (current.length === 0) return
    try {
      downloadScanList(buildScanListAoA(current, scanModeRef.current, extrasOf), scanListFileName())
      setNotice({ tone: 'success', text: `목록 ${current.length.toLocaleString()}줄을 엑셀로 저장했습니다` })
    } catch (e) {
      console.error('[useLabelPrint] 엑셀 저장 실패:', e)
      setNotice({ tone: 'error', text: `엑셀로 저장하지 못했습니다: ${errorText(e)}` })
    }
  }, [])

  /**
   * 불러온 줄 찾기 — 스캔과 같은 길이지만 한꺼번에:
   * ① 바코드(또는 스캔 값)로 한 번에 → ② 못 찾은 옵션 ID 는 몇 개씩 lookupOptionIdScan → ③ 나머지는 '상품 없음' / '주문번호 변환 필요'.
   * 결과는 줄 번호 + 같은 스캔 값으로 '찾는 중' 인 줄에 (patchLookupResult). 조회가 실패한 줄은 [다시] 로 다시 찾는다.
   */
  const lookupImported = useCallback(async (lookups: readonly ScanImportLookup[]) => {
    if (lookups.length === 0) return
    const fail = (targets: readonly ScanImportLookup[], message: string) =>
      updateRows((prev) => targets.reduce(
        (rows, t) => patchLookupResult(rows, t.rowId, t.scan, (r) => ({ ...r, item: null, status: { kind: 'error', message } })),
        prev,
      ))
    const account = getCurrentLabelAccount()
    if (!account) { fail(lookups, LOGIN_REQUIRED); return }

    // ── ① 바코드로 한 번에 ──
    let items: Map<string, LabelPrintItem>
    try {
      items = await buildScanLabelItems(account.id, lookups.map((t) => t.code))
    } catch (e) {
      console.error('[useLabelPrint] 불러온 줄 조회 실패:', e)
      fail(lookups, errorText(e))
      return
    }
    // 바코드로 못 찾은 옵션 ID(스캔 값 그대로인 줄만 — 스캔과 같은 조건)는 ②로 넘긴다
    const isOptionTarget = (t: ScanImportLookup) => !items.has(t.code) && t.code === t.scan && isOptionIdLike(t.code)
    const byOptionId = lookups.filter(isOptionTarget)
    const settled = lookups.filter((t) => !isOptionTarget(t))
    updateRows((prev) => settled.reduce(
      (rows, t) => patchLookupResult(rows, t.rowId, t.scan, (r) => applyProductLookup(r, t.code, items.get(t.code))),
      prev,
    ))

    // ── ② 옵션 ID 는 몇 개씩 (하나가 실패해도 나머지는 반영) ──
    for (let i = 0; i < byOptionId.length; i += OPTION_LOOKUP_CONCURRENCY) {
      await Promise.all(byOptionId.slice(i, i + OPTION_LOOKUP_CONCURRENCY).map(async (t) => {
        try {
          const res = await lookupOptionIdScan(account.id, t.code)
          updateRows((prev) => patchLookupResult(prev, t.rowId, t.scan, (r) =>
            res ? applyOptionIdLookup(r, res.match, res.item) : applyProductLookup(r, t.code, undefined)))
        } catch (e) {
          console.error('[useLabelPrint] 불러온 옵션 ID 조회 실패:', t.code, e)
          fail([t], errorText(e))
        }
      }))
    }
  }, [updateRows])

  /** [엑셀 불러오기] — 지금 목록 아래에 넣고(모으기는 같은 값 수량 합침) 상품을 다시 찾는다 */
  const importList = useCallback(async (file: File) => {
    if (busyRef.current) return
    busyRef.current = true
    setIsImporting(true)
    try {
      const parsed = await readScanListFile(file)
      if (!parsed.ok) {
        const more = parsed.errors.length > IMPORT_ERROR_PREVIEW ? ` 외 ${parsed.errors.length - IMPORT_ERROR_PREVIEW}건` : ''
        setNotice({ tone: 'error', text: `엑셀을 불러오지 못했습니다 (바뀐 것 없음): ${parsed.errors.slice(0, IMPORT_ERROR_PREVIEW).join(' / ')}${more}` })
        return
      }
      const current = rowsRef.current
      if (current.length > 0 && !window.confirm(
        `지금 목록 ${current.length.toLocaleString()}줄 아래에 엑셀 ${parsed.entries.length.toLocaleString()}행을 넣습니다.` +
        (scanModeRef.current === 'collect' ? ' (모으기 — 같은 값은 수량을 더합니다)' : ''),
      )) return

      const result = importScanEntries(current, parsed.entries, nextIdRef.current, scanModeRef.current)
      nextIdRef.current = result.nextId
      updateRows(() => result.rows)
      const parts = [`엑셀 ${parsed.entries.length.toLocaleString()}행 — 새 줄 ${result.added.toLocaleString()}`]
      if (result.merged > 0) parts.push(`있던 줄에 수량 더함 ${result.merged.toLocaleString()}`)
      if (parsed.skippedBlank > 0) parts.push(`빈 행 ${parsed.skippedBlank.toLocaleString()}개 건너뜀`)
      setNotice({ tone: 'success', text: `${parts.join(' · ')}. 상품을 다시 찾고 있습니다…` })

      await lookupImported(result.lookups)
      setNotice({ tone: 'success', text: `${parts.join(' · ')}. 표의 상태를 확인하세요 (주문번호로 찍은 줄은 [주문번호 변환]).` })
    } catch (e) {
      console.error('[useLabelPrint] 엑셀 불러오기 실패:', e)
      setNotice({ tone: 'error', text: `엑셀을 불러오지 못했습니다: ${errorText(e)}` })
    } finally {
      busyRef.current = false
      setIsImporting(false)
      scanRef.current?.focus()
    }
  }, [updateRows, lookupImported])

  // ═══════════════════════════════════════════════════════════════
  // [주문번호 변환]
  // ═══════════════════════════════════════════════════════════════
  const convertOrderNos = useCallback(async () => {
    if (busyRef.current) return
    const targets = rowsRef.current.filter(isConvertible)
    if (targets.length === 0) {
      setNotice({ tone: 'error', text: '변환할 줄이 없습니다. (바코드를 찾지 못한 줄만 변환합니다)' })
      return
    }
    const account = getCurrentLabelAccount()
    if (!account) { setNotice({ tone: 'error', text: LOGIN_REQUIRED }); return }
    if (!isOrderSupabaseConfigured) {
      setNotice({ tone: 'error', text: '주문 DB 가 연결되어 있지 않아 주문번호를 변환할 수 없습니다.' })
      return
    }

    busyRef.current = true
    setIsConverting(true)
    try {
      const orderUserId = await getOrderUserId()
      if (!orderUserId) {
        setNotice({ tone: 'error', text: '이 계정에 주문 계정(order_user_id)이 연결되어 있지 않아 주문번호를 변환할 수 없습니다.' })
        return
      }

      // ── 1) 주문번호 → 바코드 ──
      const matches = await fetchOrderBarcodes(orderUserId, targets.map((r) => orderKeyOf(r.scan)))

      // ── 2) 찾은 바코드 → 상품 (실패하면 바코드만 채우고 줄마다 다시 시도할 수 있게 둔다) ──
      const barcodes = Array.from(matches.values()).flatMap((m) => (m.kind === 'found' ? [m.barcode] : []))
      let items = new Map<string, LabelPrintItem>()
      let lookupError: string | null = null
      if (barcodes.length > 0) {
        try {
          items = await buildScanLabelItems(account.id, barcodes)
        } catch (e) {
          console.error('[useLabelPrint] 변환한 바코드의 상품 조회 실패:', e)
          lookupError = errorText(e)
        }
      }

      // ── 2-1) 주문에 옵션 ID 만 있으면 → 옵션 ID 스캔과 같은 길로 바코드를 정한다 ──
      //   (그 옵션의 바코드 → 없으면 같은 상품 · 같은 옵션명의 바코드 옵션). 옵션 ID 마다 따로 — 하나가 실패해도 나머지는 반영
      const optionIds = Array.from(new Set(
        Array.from(matches.values()).flatMap((m) => (m.kind === 'optionId' ? [m.optionId] : [])),
      ))
      const optionResults = new Map<string, OptionIdConvertResult>()
      await Promise.all(optionIds.map(async (optionId) => {
        try {
          optionResults.set(optionId, { kind: 'done', result: await lookupOptionIdScan(account.id, optionId) })
        } catch (e) {
          console.error('[useLabelPrint] 주문의 옵션 ID 조회 실패:', optionId, e)
          optionResults.set(optionId, { kind: 'error', message: errorText(e) })
        }
      }))

      // ── 3) 줄에 반영 (그사이 지워진 줄 · 이미 바뀐 줄은 건드리지 않는다) ──
      //   변환 중에 같은 값을 또 스캔한 줄(순서대로 방식)도 조회한 값이면 같이 바꾼다
      const targetKeys = new Set(targets.map((r) => orderKeyOf(r.scan)))
      let converted = 0
      let missing = 0
      let needsCheck = 0
      updateRows((prev) => prev.map((row): LabelScanRow => {
        if (!isConvertible(row) || !targetKeys.has(orderKeyOf(row.scan))) return row
        const match = matches.get(orderKeyOf(row.scan))
        if (!match) { missing += 1; return { ...row, status: { kind: 'orderMissing' } } }
        if (match.kind === 'noBarcode') { needsCheck += 1; return { ...row, status: { kind: 'orderNoBarcode' } } }
        if (match.kind === 'ambiguous') {
          needsCheck += 1
          return { ...row, status: { kind: 'orderAmbiguous', barcodes: match.barcodes } }
        }
        if (match.kind === 'optionId') {
          const res = optionResults.get(match.optionId)
          if (!res || res.kind === 'error') {
            // 바코드를 모르는 채로 둔다 — 줄의 [다시] → '주문번호 변환 필요' → 다시 변환
            needsCheck += 1
            return { ...row, item: null, status: { kind: 'error', message: res?.message ?? '옵션 ID 조회 실패' } }
          }
          if (!res.result) {
            // 이 계정 상품관리 · 사입관리에 없는 옵션 ID
            needsCheck += 1
            return { ...row, item: null, status: { kind: 'orderOptionMissing', optionId: match.optionId } }
          }
          const next = applyOptionIdLookup(row, res.result.match, res.result.item)
          if (next.status.kind === 'ready') converted += 1
          else needsCheck += 1
          return next
        }
        converted += 1
        const withBarcode: LabelScanRow = { ...row, barcode: match.barcode }
        return lookupError
          ? { ...withBarcode, item: null, status: { kind: 'error', message: lookupError } }
          : applyProductLookup(withBarcode, match.barcode, items.get(match.barcode))
      }))

      const parts = [`바코드로 변환 ${converted.toLocaleString()}줄`]
      if (missing > 0) parts.push(`주문번호 없음 ${missing.toLocaleString()}줄`)
      if (needsCheck > 0) parts.push(`확인 필요 ${needsCheck.toLocaleString()}줄`)
      if (lookupError) {
        setNotice({ tone: 'error', text: `${parts.join(' · ')} — 상품 조회에 실패했습니다 (${lookupError}). 줄의 [다시] 를 눌러 주세요.` })
      } else {
        setNotice({ tone: missing + needsCheck > 0 ? 'error' : 'success', text: `주문번호 변환 — ${parts.join(' · ')}` })
      }
    } catch (e) {
      // 주문 DB 조회 실패 — 목록은 그대로
      console.error('[useLabelPrint] 주문번호 변환 실패:', e)
      setNotice({ tone: 'error', text: `주문번호를 변환하지 못했습니다 (바뀐 것 없음): ${errorText(e)}` })
    } finally {
      busyRef.current = false
      setIsConverting(false)
      scanRef.current?.focus()
    }
  }, [updateRows])

  // ═══════════════════════════════════════════════════════════════
  // [라벨출력]
  // ═══════════════════════════════════════════════════════════════
  const openPrint = useCallback(async () => {
    if (busyRef.current) return
    const current = rowsRef.current
    if (current.some((r) => r.status.kind === 'loading')) {
      setNotice({ tone: 'error', text: '상품을 찾는 중인 줄이 있습니다. 끝난 뒤 다시 눌러 주세요.' })
      return
    }
    const readyRows = current.filter((r) => r.status.kind === 'ready' && r.item)
    if (readyRows.length === 0) {
      setNotice({ tone: 'error', text: '출력할 상품이 없습니다. 바코드를 스캔하세요.' })
      return
    }
    const account = getCurrentLabelAccount()
    if (!account) { setNotice({ tone: 'error', text: LOGIN_REQUIRED }); return }

    busyRef.current = true
    setIsPreparing(true)
    try {
      // ── 인쇄 직전에 상품 · 라벨 정보를 새로 읽는다 (스캔한 뒤 다른 화면에서 고쳤을 수 있다) ──
      const fresh = await buildScanLabelItems(account.id, readyRows.map((r) => r.barcode))
      const readyIds = new Set(readyRows.map((r) => r.id))
      updateRows((prev) => prev.map((row) =>
        readyIds.has(row.id) && row.status.kind === 'ready'
          ? applyProductLookup(row, row.barcode, fresh.get(row.barcode))
          : row,
      ))

      // ── 인쇄 순서: 모으기 = 표 순서(위 → 아래), 순서대로 = 스캔 순서(아래 → 위). 장수 = 줄의 수량 ──
      const mode = scanModeRef.current
      const latest = rowsRef.current
      const candidates = rowsInPrintOrder(latest, mode).flatMap((row) =>
        readyIds.has(row.id) && row.status.kind === 'ready' && row.item ? [{ ...row.item, qty: row.qty }] : [],
      )
      const { printable: printableRows, blocked } = splitPrintableLabelItems(candidates)
      // 라벨 정보(성인 = 혼용률, 키즈 = 혼용률 + 권장연령)가 빠진 항목은 찍지 않는다
      if (blocked.length > 0) alert(blockedLabelSummary(blocked))
      if (printableRows.length === 0) {
        setNotice({ tone: 'error', text: '출력할 수 있는 상품이 없습니다. 표의 상태를 확인하세요.' })
        return
      }
      // 모으기: 같은 바코드가 여러 줄이면(바코드로 한 번 · 주문번호로 한 번) 한 항목으로 합친다 — 같은 라벨이다
      // 순서대로: 합치지 않는다 — 줄 하나가 항목 하나 (인쇄 순서를 지킨다)
      const printable = mode === 'collect' ? mergeLabelItemsByBarcode(printableRows) : printableRows

      const excluded = latest.length - printableRows.length
      const missingCode = printable.filter((it) => !String(it.data.item_code ?? '').trim()).length
      const notes: string[] = []
      // 성인 · 키즈는 양식(템플릿)이 달라 인쇄 작업이 나뉜다 — 양식 안에서만 스캔 순서가 지켜진다
      if (mode === 'sequence' && new Set(printable.map(itemAudience)).size > 1) {
        notes.push('성인 · 키즈 상품이 섞여 있어 양식별로 나뉘어 찍힙니다 (양식 안에서는 스캔 순서).')
      }
      if (excluded > 0) notes.push(`목록 ${latest.length.toLocaleString()}줄 중 ${excluded.toLocaleString()}줄은 출력하지 않습니다 (표의 상태 참고).`)
      if (missingCode > 0) {
        notes.push(`출고코드가 없는 상품 ${missingCode.toLocaleString()}개 — 라벨의 출고코드·QR 이 비어 나옵니다. (상품관리에 없거나 출고코드가 비어 있는 상품)`)
      }
      setNotice(null)
      setModal({ open: true, items: printable, notice: notes.length > 0 ? notes.join(' ') : null })
    } catch (e) {
      console.error('[useLabelPrint] 라벨 준비 실패:', e)
      setNotice({ tone: 'error', text: `라벨을 준비하지 못했습니다: ${errorText(e)}` })
    } finally {
      busyRef.current = false
      setIsPreparing(false)
    }
  }, [updateRows])

  const closePrint = useCallback(() => {
    setModal((prev) => ({ ...prev, open: false }))
    scanRef.current?.focus()
  }, [])

  // ═══════════════════════════════════════════════════════════════
  // 파생값
  // ═══════════════════════════════════════════════════════════════
  const summary = useMemo(() => {
    let printable = 0
    let convertible = 0
    for (const row of rows) {
      if (isConvertible(row)) convertible += 1
      if (row.status.kind === 'ready' && row.item && !labelItemBlockReason(row.item)) printable += 1
    }
    return { lines: rows.length, qty: sumScanQty(rows), printable, convertible }
  }, [rows])

  return {
    // 입력
    scanInput,
    setScanInput,
    scanRef,
    submitScan,
    submitScanFromElsewhere,
    // 스캔 방식
    scanMode,
    setScanMode,
    // 목록
    rows,
    summary,
    removeRow,
    retryRow,
    clearRows,
    notice,
    // 라벨 정보 저장
    saveLabelInfo,
    // 엑셀 저장 · 불러오기
    exportList,
    importList,
    isImporting,
    // 주문번호 변환
    isConverting,
    convertOrderNos,
    // 라벨출력
    isPreparing,
    openPrint,
    closePrint,
    modal,
  }
}
