// ═══════════════════════════════════════════════════════════════════
// 상품라벨 (/label-print — 물류 › 라벨 출력 › 상품라벨)
//   스캔 칸(바코드 스캔 또는 입력 + Enter) → 스캔 목록(최신이 맨 위) → [라벨출력]
//   - 스캔 방식: 모으기(같은 값 수량 +1) / 순서대로(스캔마다 새 줄, 순번 1번부터 인쇄) — 제목 옆 버튼
//   - 쿠팡 S바코드처럼 이 계정 상품에 있는 바코드는 스캔하면 바로 라벨 정보가 채워진다
//   - 혼용률(· 키즈 권장연령)이 없는 바코드는 그 줄 아래에서 바로 입력 · 저장한다 (ScanLabelInfoInput)
//   - 옵션 ID 로 스캔하면 그 옵션(바코드가 없으면 같은 상품 · 같은 옵션명 옵션)의 바코드로 찾고,
//     어떻게 찾았는지 스캔 칸 아래에 보여 준다 (엉뚱한 옵션의 라벨을 찍지 않게)
//   - [엑셀 저장] · [엑셀 불러오기]: 다시 열어도 다시 스캔하지 않게 목록을 엑셀로 (services/labelScanExcel.ts)
//   - 바코드로 못 찾은 값(주문번호)은 표 오른쪽 위 [주문번호 변환] 으로 바코드를 불러온다
//   - 화면 틀 · 표는 재고관리와 같은 purchase-* (PurchaseManagement.css),
//     여기에만 필요한 규칙은 LabelPrint.css (.lpr-)
//   - 상태 · 동작은 useLabelPrint, 규칙 · 조회는 services/labelScanService.ts,
//     인쇄는 상품관리 · 사입관리와 같은 LabelPrintModal
// ═══════════════════════════════════════════════════════════════════

import React, { useRef } from 'react'
import './PurchaseManagement.css'
import './LabelPrint.css'
import LabelPrintModal from '../components/label/LabelPrintModal'
import ScanLabelInfoInput from '../components/label-print/ScanLabelInfoInput'
import { useLabelPrint } from './useLabelPrint'
import { itemAudience } from '../services/labelPrintService'
import { missingLabelFields } from '../services/labelInfoRules'
import { labelItemBlockReason } from '../services/labelService'
import { LABEL_SCAN_MODES, sequenceNumberOf, type LabelScanRow } from '../services/labelScanRules'
import { describeOptionIdVia } from '../services/labelOptionIdRules'
import type { ScanExportExtras } from '../services/labelScanExcel'

// ── 스캔 목록 열 ──────────────────────────────────────────────────
//   width 를 비운 열(상품명)이 남는 폭을 가진다 (table-layout: fixed)
type ScanColumnKey =
  | 'seq' | 'scan' | 'barcode' | 'item_name' | 'option_name' | 'item_code'
  | 'audience' | 'composition' | 'recommended_age' | 'qty' | 'status'

interface ScanColumn {
  key: ScanColumnKey
  label: string
  width?: string
  isText?: boolean
}

const SCAN_COLUMNS: readonly ScanColumn[] = [
  { key: 'scan',            label: '스캔',     width: '150px' },
  { key: 'barcode',         label: '바코드',   width: '140px' },
  { key: 'item_name',       label: '상품명',   isText: true },
  { key: 'option_name',     label: '옵션명',   width: '170px', isText: true },
  { key: 'item_code',       label: '출고코드', width: '110px' },
  { key: 'audience',        label: '구분',     width: '56px' },
  { key: 'composition',     label: '혼용률',   width: '180px', isText: true },
  { key: 'recommended_age', label: '권장연령', width: '76px' },
  { key: 'qty',             label: '수량',     width: '56px' },
  { key: 'status',          label: '상태',     width: '150px' },
]

/** 순서대로 방식에서만 맨 앞에 붙는 순번 열 (1 = 가장 먼저 스캔 = 가장 먼저 인쇄) */
const SEQ_COLUMN: ScanColumn = { key: 'seq', label: '순번', width: '56px' }
const SEQ_COLUMN_TITLE = '인쇄 순서 — 1번부터 찍힙니다 (표는 최신이 위)'

const REMOVE_COLUMN_WIDTH = '44px'

// ── 칸 내용 ───────────────────────────────────────────────────────
/** 인쇄 항목의 값 (없으면 빈칸) */
const dataText = (row: LabelScanRow, key: string): string => String(row.item?.data[key] ?? '')

const cellText = (col: ScanColumn, row: LabelScanRow): string => {
  switch (col.key) {
    case 'scan': return row.scan
    case 'barcode': return row.barcode
    case 'qty': return row.qty.toLocaleString()
    case 'audience': return row.item ? (itemAudience(row.item) === 'kids' ? '키즈' : '성인') : ''
    // 라벨 data 키는 recommanded_age (label-service 와 같은 철자)
    case 'recommended_age': return dataText(row, 'recommanded_age')
    case 'status':
    case 'seq': return ''   // 줄 위치로 정한다 (렌더에서)
    default: return dataText(row, col.key)
  }
}

/** 출력 조건에 빠진 값 이름 — 상품을 찾은 줄만 (그 밖에는 빈 배열) */
function missingOf(row: LabelScanRow): string[] {
  if (row.status.kind !== 'ready' || !row.item || !labelItemBlockReason(row.item)) return []
  return missingLabelFields(itemAudience(row.item), dataText(row, 'composition'), dataText(row, 'recommanded_age'))
}

/** 상태 칸 — 문구 · 색 · 풀이(title) */
interface StatusView {
  tone: 'ok' | 'wait' | 'warn' | 'error'
  text: string
  title?: string
}

function statusView(row: LabelScanRow): StatusView {
  const { status, item } = row
  switch (status.kind) {
    case 'loading':
      return { tone: 'wait', text: '찾는 중…' }
    case 'ready': {
      if (!item) return { tone: 'error', text: '상품 없음' }
      const reason = labelItemBlockReason(item)
      if (!reason) return { tone: 'ok', text: '출력 가능' }
      return {
        tone: 'warn',
        text: `${missingOf(row).join(' · ')} 없음`,
        title: `${reason} — 이 바코드의 첫 줄 아래 칸에서 바로 입력하거나, 일반판매자 상품 화면의 [라벨] 탭에서 입력할 수 있습니다`,
      }
    }
    case 'needsConvert':
      return { tone: 'wait', text: '주문번호 변환 필요', title: '이 계정 상품에 없는 바코드입니다. 주문번호라면 [주문번호 변환] 을 누르세요' }
    case 'noProduct':
      return { tone: 'error', text: '상품 없음', title: '상품관리 · 사입관리에 없는 바코드라 라벨 정보를 알 수 없습니다' }
    case 'orderMissing':
      return { tone: 'error', text: '주문번호 없음', title: '주문 데이터에 이 주문번호가 없습니다' }
    case 'orderNoBarcode':
      return { tone: 'error', text: '주문에 바코드 없음', title: '주문은 있지만 바코드가 비어 있습니다' }
    case 'orderOptionMissing':
      return {
        tone: 'error',
        text: '옵션 ID 상품 없음',
        title: `주문에 바코드 대신 옵션 ID ${status.optionId} 만 있는데, 이 계정 상품관리 · 사입관리에 그 옵션 ID 가 없습니다`,
      }
    case 'orderAmbiguous':
      return {
        tone: 'error',
        text: '바코드 여러 개',
        title: `한 주문번호에 바코드가 여러 개입니다 (${status.barcodes.join(', ')}). 품목번호(-A01 등)나 바코드로 스캔하세요`,
      }
    case 'optionNoBarcode':
      return {
        tone: 'error',
        text: '바코드 없음',
        title: `옵션 ID 로 옵션${status.optionName ? ` '${status.optionName}'` : ''} 은(는) 찾았지만 바코드가 없고, ` +
          '같은 상품(등록상품 ID · 노출상품 ID)에 옵션명이 같은 바코드 옵션도 없습니다. 바코드로 스캔하세요',
      }
    case 'optionAmbiguous':
      return {
        tone: 'error',
        text: '바코드 여러 개',
        title: `같은 상품에 옵션명이 '${status.optionName}' 과(와) 같은 바코드 옵션이 여러 개입니다 (${status.barcodes.join(', ')}). 바코드로 스캔하세요`,
      }
    case 'error':
      return { tone: 'error', text: '조회 실패', title: status.message }
  }
}

/** 스캔 칸 — 옵션 ID 로 바코드를 정한 줄은 어떻게 정했는지 한 줄 더 */
function ScanCell({ row }: { row: LabelScanRow }) {
  if (!row.via) return <td title={row.scan}>{row.scan}</td>
  const via = describeOptionIdVia(row.via, row.barcode)
  return (
    <td title={`${row.scan}\n${via.title}`}>
      <div className="lpr-scan-value">{row.scan}</div>
      <div className={`lpr-via lpr-via-${row.via.kind}`}>{via.text}</div>
    </td>
  )
}

// ── 엑셀 저장의 참고 칸 — 표에 보이는 글자 그대로 ────────────────
const columnOf = (key: ScanColumnKey): ScanColumn => SCAN_COLUMNS.find((c) => c.key === key) ?? { key, label: key }
const exportExtrasOf = (row: LabelScanRow): ScanExportExtras => {
  const text = (key: ScanColumnKey) => cellText(columnOf(key), row)
  return {
    itemName: text('item_name'),
    optionName: text('option_name'),
    itemCode: text('item_code'),
    audience: text('audience'),
    composition: text('composition'),
    recommendedAge: text('recommended_age'),
    status: statusView(row).text,
  }
}

const LabelPrint: React.FC = () => {
  const s = useLabelPrint()
  const isSequence = s.scanMode === 'sequence'
  const columns = isSequence ? [SEQ_COLUMN, ...SCAN_COLUMNS] : SCAN_COLUMNS
  const busy = s.isConverting || s.isPreparing || s.isImporting
  const fileRef = useRef<HTMLInputElement>(null)

  // 엑셀 불러오기 — 같은 파일을 다시 골라도 change 가 나도록 값을 비운다
  const onImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void s.importList(file)
  }

  // 라벨 정보 입력 칸은 바코드마다 한 번 — 표에서 그 바코드의 첫(가장 위) 줄 아래
  const infoBarcodes = new Set<string>()

  // Enter (한글 조합 중 Enter 는 글자 확정이라 넘긴다)
  const onScanKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) s.submitScan()
  }

  return (
    <div className="purchase-container">
      {/* ── 상단: 타이틀 | 목록 비우기 · 라벨출력 ─────────────── */}
      <div className="purchase-top-actions">
        <div className="purchase-toolbar-left">
          <h1 className="purchase-title">상품라벨</h1>
          {/* ── 스캔 방식 ── */}
          <div className="lpr-mode" role="group" aria-label="스캔 방식">
            {LABEL_SCAN_MODES.map((m) => (
              <button
                key={m.key}
                type="button"
                className={`lpr-mode-btn${s.scanMode === m.key ? ' is-active' : ''}`}
                aria-pressed={s.scanMode === m.key}
                title={m.title}
                disabled={busy}
                onClick={() => s.setScanMode(m.key)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
        <div className="purchase-toolbar-right">
          {/* ── 엑셀 저장 · 불러오기 (다시 열어도 다시 스캔하지 않게) ── */}
          <button
            className="purchase-btn"
            onClick={() => s.exportList(exportExtrasOf)}
            disabled={s.rows.length === 0 || busy}
            title="지금 목록(스캔 값 · 바코드 · 수량 + 상품 정보)을 엑셀로 내려받습니다"
          >
            엑셀 저장
          </button>
          <button
            className="purchase-btn"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            title="저장한 엑셀(또는 바코드 · 수량 열이 있는 엑셀)을 목록에 넣고 상품을 다시 찾습니다"
          >
            {s.isImporting ? '불러오는 중...' : '엑셀 불러오기'}
          </button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls" hidden onChange={onImportFile} />
          <button
            className="purchase-btn"
            onClick={s.clearRows}
            disabled={s.rows.length === 0 || busy}
          >
            목록 비우기
          </button>
          <button
            className="purchase-btn lpr-print-btn"
            onClick={() => void s.openPrint()}
            disabled={busy || s.summary.printable === 0}
            title="출력 가능한 줄의 라벨을 찍습니다 — 장수는 다음 창에서 고칠 수 있습니다"
          >
            {s.isPreparing ? '준비 중...' : `라벨출력${s.summary.printable > 0 ? ` (${s.summary.printable.toLocaleString()})` : ''}`}
          </button>
        </div>
      </div>

      {/* ── 스캔 칸 ───────────────────────────────────────────── */}
      <input
        ref={s.scanRef}
        className="lpr-input"
        type="text"
        placeholder={isSequence ? '바코드 · 옵션 ID 스캔 또는 입력 후 Enter — 순서대로: 스캔할 때마다 새 줄' : '바코드 · 옵션 ID 스캔 또는 입력 후 Enter'}
        value={s.scanInput}
        onChange={(e) => s.setScanInput(e.target.value)}
        onKeyDown={onScanKeyDown}
        autoComplete="off"
        spellCheck={false}
        aria-label="바코드 스캔"
      />

      {/* ── 안내: 변환 · 출력 준비 결과 ───────────────────────── */}
      {s.notice && (
        <div className={`lpr-notice lpr-notice-${s.notice.tone}`} role="status">
          {s.notice.text}
        </div>
      )}

      {/* ── 스캔 목록 (최신이 맨 위 — 순서대로 방식은 순번 1번부터 인쇄) ── */}
      <div className="purchase-table-area">
        <div className="purchase-table-toolbar">
          <div className="purchase-toolbar-left">
            <span className="purchase-filter-count">
              {s.summary.lines.toLocaleString()}줄 · 수량 {s.summary.qty.toLocaleString()} · 출력 가능 {s.summary.printable.toLocaleString()}줄
            </span>
            <span className="lpr-mode-hint">
              {isSequence
                ? '순서대로 — 순번 1번(맨 아래)부터 스캔한 순서로 찍습니다'
                : '모으기 — 같은 값은 한 줄, 표 위에서부터 찍습니다'}
            </span>
          </div>
          <div className="purchase-toolbar-right">
            <button
              className="purchase-btn"
              onClick={() => void s.convertOrderNos()}
              disabled={busy || s.summary.convertible === 0}
              title="바코드를 찾지 못한 줄을 주문번호로 보고, 주문 데이터에서 바코드를 불러옵니다"
            >
              {s.isConverting
                ? '변환 중...'
                : `주문번호 변환${s.summary.convertible > 0 ? ` (${s.summary.convertible.toLocaleString()})` : ''}`}
            </button>
          </div>
        </div>

        <div className="purchase-table-section">
          <div className="purchase-table-wrapper">
            <table className="purchase-table lpr-table">
              <colgroup>
                {columns.map((c) => (
                  <col key={c.key} style={c.width ? { width: c.width } : undefined} />
                ))}
                <col style={{ width: REMOVE_COLUMN_WIDTH }} />
              </colgroup>
              <thead>
                <tr>
                  {columns.map((c) => (
                    <th
                      key={c.key}
                      className={c.isText ? 'col-product' : undefined}
                      title={c.key === 'seq' ? SEQ_COLUMN_TITLE : undefined}
                    >
                      {c.label}
                    </th>
                  ))}
                  <th aria-label="줄 빼기" />
                </tr>
              </thead>
              <tbody>
                {s.rows.length === 0 ? (
                  <tr>
                    <td colSpan={columns.length + 1} className="purchase-table-empty">
                      바코드나 옵션 ID 를 스캔하세요 — 주문번호를 스캔했다면 [주문번호 변환] 으로 바코드를 불러옵니다
                    </td>
                  </tr>
                ) : (
                  s.rows.flatMap((row, index) => {
                    const view = statusView(row)
                    const missing = missingOf(row)
                    const showInfo = missing.length > 0 && !infoBarcodes.has(row.barcode)
                    if (showInfo) infoBarcodes.add(row.barcode)
                    const lines = [
                      <tr key={`row-${row.id}`}>
                        {columns.map((c) => {
                          if (c.key === 'seq') {
                            return (
                              <td key={c.key} className="lpr-col-seq">
                                {sequenceNumberOf(index, s.rows.length).toLocaleString()}
                              </td>
                            )
                          }
                          if (c.key === 'scan') return <ScanCell key={c.key} row={row} />
                          if (c.key === 'status') {
                            return (
                              <td key={c.key} title={view.title}>
                                <span className={`lpr-status lpr-status-${view.tone}`}>{view.text}</span>
                                {row.status.kind === 'error' && (
                                  <button className="lpr-retry-btn" onClick={() => s.retryRow(row.id)}>다시</button>
                                )}
                              </td>
                            )
                          }
                          const text = cellText(c, row)
                          return (
                            <td
                              key={c.key}
                              className={[c.isText ? 'col-product' : '', c.key === 'qty' ? 'lpr-col-qty' : '']
                                .filter(Boolean).join(' ') || undefined}
                              title={c.isText ? text : undefined}
                            >
                              {text}
                            </td>
                          )
                        })}
                        <td>
                          <button
                            className="lpr-remove-btn"
                            onClick={() => s.removeRow(row.id)}
                            title="이 줄을 목록에서 빼기"
                            aria-label={`${row.scan} 줄 빼기`}
                          >
                            ×
                          </button>
                        </td>
                      </tr>,
                    ]
                    // 빠진 라벨 정보 입력 — key 가 바코드라 그 바코드의 첫 줄이 바뀌어도 입력 중인 값이 남는다
                    if (showInfo) {
                      lines.push(
                        <tr key={`info-${row.barcode}`} className="lpr-info-row">
                          <td colSpan={columns.length + 1}>
                            <ScanLabelInfoInput
                              barcode={row.barcode}
                              missing={missing}
                              disabled={s.isPreparing}
                              onSave={s.saveLabelInfo}
                              onScannerInput={s.submitScanFromElsewhere}
                            />
                          </td>
                        </tr>,
                      )
                    }
                    return lines
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* ── 라벨출력 모달 (장수는 여기서 고친다) ───────────────── */}
      <LabelPrintModal
        open={s.modal.open}
        items={s.modal.items}
        onClose={s.closePrint}
        editableQty
        notice={s.modal.notice}
      />
    </div>
  )
}

export default LabelPrint
