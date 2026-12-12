// ═══════════════════════════════════════════════════════════════════
// useLabelPrint — 상품라벨(/label-print — 라벨 출력 › 상품라벨) 화면 상태 · 동작
//   - 스캔(입력 + Enter): 목록 맨 위에 줄을 넣고 이 계정 상품에서 바코드로 찾는다
//       · 같은 값을 또 스캔하면 수량 +1 (조회 실패였던 줄은 다시 찾는다)
//   - [주문번호 변환]: 바코드를 못 찾은 줄(주문번호로 보이는 값)을 주문 DB 에서 바코드로 바꾼 뒤 상품을 찾는다
//   - [라벨출력]: 인쇄 직전에 라벨 정보를 새로 읽고, 출력 조건에 걸린 줄을 빼고 모달을 연다
//   목록은 화면 상태다 (DB 에 쓰지 않는다). 규칙 · 조회는 services/labelScanService.ts.
//
//   조회가 끝나기 전에 줄이 지워지거나 다시 만들어질 수 있어서, 결과는 줄 번호(id)로만 반영한다.
//   rowsRef 는 방금 반영한 목록을 바로 읽기 위한 것 — 스캔이 연달아 들어와도 같은 값을 두 줄로 만들지 않는다.
// ═══════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getOrderUserId } from '../services/supabase'
import { isOrderSupabaseConfigured } from '../services/orderSupabase'
import type { LabelPrintItem } from '../services/labelPrintService'
import {
  blockedLabelSummary,
  getCurrentLabelAccount,
  labelItemBlockReason,
  splitPrintableLabelItems,
} from '../services/labelService'
import {
  addScanRow,
  applyProductLookup,
  buildScanLabelItems,
  fetchOrderBarcodes,
  mergeLabelItemsByBarcode,
  isConvertible,
  normalizeScan,
  orderKeyOf,
  patchScanRow,
  sumScanQty,
  type LabelScanRow,
} from '../services/labelScanService'

// ── 타입 ──────────────────────────────────────────────────────────
/** 입력폼 아래 안내 한 줄 */
export interface LabelPrintNotice {
  tone: 'error' | 'success'
  text: string
}

/** 라벨출력 모달에 넘기는 값 */
interface PrintModalState {
  open: boolean
  items: LabelPrintItem[]
  notice: string | null
}

const CLOSED_MODAL: PrintModalState = { open: false, items: [], notice: null }
const LOGIN_REQUIRED = '로그인 정보가 없습니다. 다시 로그인해주세요.'

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e))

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
  const busyRef = useRef(false)          // 변환 · 인쇄 준비의 재진입 방지
  const [modal, setModal] = useState<PrintModalState>(CLOSED_MODAL)
  const scanRef = useRef<HTMLInputElement>(null)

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

  /** 그 줄의 바코드(모르면 스캔 값)로 상품을 찾아 반영한다 */
  const lookupRow = useCallback(async (rowId: number, code: string) => {
    const account = getCurrentLabelAccount()
    if (!account) {
      updateRows((prev) => patchScanRow(prev, rowId, (r) => ({ ...r, item: null, status: { kind: 'error', message: LOGIN_REQUIRED } })))
      return
    }
    try {
      const items = await buildScanLabelItems(account.id, [code])
      updateRows((prev) => patchScanRow(prev, rowId, (r) => applyProductLookup(r, code, items.get(code))))
    } catch (e) {
      console.error('[useLabelPrint] 상품 조회 실패:', e)
      updateRows((prev) => patchScanRow(prev, rowId, (r) => ({ ...r, item: null, status: { kind: 'error', message: errorText(e) } })))
    }
  }, [updateRows])

  // ═══════════════════════════════════════════════════════════════
  // 입력
  // ═══════════════════════════════════════════════════════════════

  /** Enter → 목록에 반영하고 (새 줄 · 조회 실패였던 줄이면) 상품을 찾는다 */
  const submitScan = useCallback(() => {
    const scan = normalizeScan(scanInput)
    if (!scan) return
    setScanInput('')
    setNotice(null)

    const { rows: next, found } = addScanRow(rowsRef.current, scan, nextIdRef.current)
    updateRows(() => next)
    if (!found) {
      const rowId = nextIdRef.current
      nextIdRef.current += 1
      void lookupRow(rowId, scan)
      return
    }
    if (found.status.kind === 'error') {
      updateRows((prev) => patchScanRow(prev, found.id, (r) => ({ ...r, status: { kind: 'loading' } })))
      void lookupRow(found.id, found.barcode || found.scan)
    }
  }, [scanInput, updateRows, lookupRow])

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

      // ── 3) 줄에 반영 (그사이 지워진 줄 · 이미 바뀐 줄은 건드리지 않는다) ──
      const targetIds = new Set(targets.map((r) => r.id))
      let converted = 0
      let missing = 0
      let needsCheck = 0
      updateRows((prev) => prev.map((row): LabelScanRow => {
        if (!targetIds.has(row.id) || !isConvertible(row)) return row
        const match = matches.get(orderKeyOf(row.scan))
        if (!match) { missing += 1; return { ...row, status: { kind: 'orderMissing' } } }
        if (match.kind === 'noBarcode') { needsCheck += 1; return { ...row, status: { kind: 'orderNoBarcode' } } }
        if (match.kind === 'ambiguous') {
          needsCheck += 1
          return { ...row, status: { kind: 'orderAmbiguous', barcodes: match.barcodes } }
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

      // ── 표 순서대로, 장수 = 스캔 횟수 ──
      const latest = rowsRef.current
      const candidates = latest.flatMap((row) =>
        readyIds.has(row.id) && row.status.kind === 'ready' && row.item ? [{ ...row.item, qty: row.qty }] : [],
      )
      const { printable: printableRows, blocked } = splitPrintableLabelItems(candidates)
      // 라벨 정보(성인 = 혼용률, 키즈 = 혼용률 + 권장연령)가 빠진 항목은 찍지 않는다
      if (blocked.length > 0) alert(blockedLabelSummary(blocked))
      if (printableRows.length === 0) {
        setNotice({ tone: 'error', text: '출력할 수 있는 상품이 없습니다. 표의 상태를 확인하세요.' })
        return
      }
      // 같은 바코드가 여러 줄이면(바코드로 한 번 · 주문번호로 한 번) 한 항목으로 합친다 — 같은 라벨이다
      const printable = mergeLabelItemsByBarcode(printableRows)

      const excluded = latest.length - printableRows.length
      const missingCode = printable.filter((it) => !String(it.data.item_code ?? '').trim()).length
      const notes: string[] = []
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
    // 목록
    rows,
    summary,
    removeRow,
    retryRow,
    clearRows,
    notice,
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
