// ═══════════════════════════════════════════════════════════════════
// 재고 이동 (/stock-move — 물류 › 재고관리 › 재고 이동)
//   왼쪽 = 보내는 위치, 오른쪽 = 받는 위치. 쪽마다 보드 둘: 위치 스캔 칸 · 그 위치의 재고 목록.
//   왼쪽 목록에서 체크한 줄을 오른쪽 위 [이동] 으로 받는 위치에 옮긴다.
//   - 화면 틀 · 표는 재고관리와 같은 purchase-* (PurchaseManagement.css),
//     여기에만 필요한 규칙은 StockMove.css (.smv-)
//   - 상태 · 동작은 useStockMove, 규칙은 services/stockMoveService.ts
// ═══════════════════════════════════════════════════════════════════

import React from 'react'
import './PurchaseManagement.css'
import './StockMove.css'
import { useStockMove, type StockMoveSide, type StockMoveSideState } from './useStockMove'
import { isMovable, parseMoveQty, stockQtyOf } from '../services/stockMoveService'

// ── 표 열 폭 ──────────────────────────────────────────────────────
//   폭을 비운 열(상품명)이 남는 폭을 가진다 (table-layout: fixed)
const COL = {
  check: '34px',
  barcode: '150px',
  option: '130px',
  qty: '64px',
  moveQty: '76px',
  incoming: '76px',
} as const

const FROM_COLUMN_COUNT = 6
const TO_COLUMN_COUNT = 5

/** 목록 보드 머리의 요약 — 읽은 위치 · 줄 수 · 수량 */
const boardSummary = (side: StockMoveSideState, qty: number): string => {
  if (side.status === 'idle') return '위치를 스캔하세요'
  if (side.status === 'loading' && side.rows.length === 0) return `${side.location} · 불러오는 중...`
  if (side.status === 'error') return `${side.location} · 불러오지 못함`
  return `${side.location} · ${side.rows.length.toLocaleString()}줄 · 수량 ${qty.toLocaleString()}`
}

const StockMove: React.FC = () => {
  const s = useStockMove()

  // Enter (한글 조합 중 Enter 는 글자 확정이라 넘긴다)
  const onEnter = (action: () => void) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) action()
  }

  // 받는 목록은 그 위치를 읽은 뒤에만 그린다 — 읽기 전에 그리면 체크한 줄이 모두 '새 줄' 로 보인다
  // (이동 직후 다시 읽는 동안은 읽어 둔 목록을 그대로 둔다)
  const destLoaded = s.to.status === 'ready' || (s.to.status === 'loading' && s.to.rows.length > 0)
  const showDestRows = destLoaded && s.destRows.length > 0

  /** 목록이 비었을 때 표 안에 보여 줄 한 줄 (조회 실패는 [다시]) */
  const emptyRow = (side: StockMoveSide, state: StockMoveSideState, colSpan: number, readyText: string) => (
    <tr>
      <td colSpan={colSpan} className="purchase-table-empty">
        {state.status === 'idle' && (side === 'from' ? '보내는 위치를 스캔하세요' : '받는 위치를 스캔하세요')}
        {state.status === 'loading' && '불러오는 중...'}
        {state.status === 'ready' && readyText}
        {state.status === 'error' && (
          <span className="smv-load-error">
            {state.error}
            <button className="purchase-btn" onClick={() => s.retrySide(side)} disabled={s.isMoving}>다시</button>
          </span>
        )}
      </td>
    </tr>
  )

  return (
    <div className="purchase-container">
      {/* ── 상단: 타이틀 | 이동 ──────────────────────────────── */}
      <div className="purchase-top-actions">
        <div className="purchase-toolbar-left">
          <h1 className="purchase-title">재고 이동</h1>
        </div>
        <div className="purchase-toolbar-right">
          {/* [이동] 이 잠긴 이유 — 마우스를 올리지 않아도 보이게 (2026-12-29) */}
          {!s.canMove && s.moveBlockedReason && (
            <span className="smv-move-hint" role="status">{s.moveBlockedReason}</span>
          )}
          <button
            className="purchase-btn smv-move-btn"
            onClick={() => void s.move()}
            disabled={!s.canMove}
            title={s.canMove
              ? '체크한 재고를 받는 위치로 옮깁니다 — 받는 위치에 같은 바코드가 있으면 수량을 더하고, 없으면 새로 만듭니다'
              : s.moveBlockedReason}
          >
            {s.isMoving ? '옮기는 중...' : s.pickedCount > 0 ? `이동 (${s.pickedCount.toLocaleString()})` : '이동'}
          </button>
        </div>
      </div>

      {/* ── 안내: 스캔 · 이동 결과 ───────────────────────────── */}
      {s.notice && (
        <div className={`smv-notice smv-notice-${s.notice.tone}`} role="status">
          {s.notice.text}
        </div>
      )}

      {/* ── 좌우 두 쪽: 보내는 위치 | 받는 위치 ───────────────── */}
      <div className="smv-columns">
        {/* ════ 왼쪽: 보내는 위치 ════ */}
        <section className="smv-column" aria-label="보내는 위치">
          {/* ── 보드 1: 위치 스캔 ── */}
          <div className="smv-scan-board">
            <span className="smv-scan-label">보내는 위치</span>
            <input
              ref={s.fromRef}
              className="smv-input"
              type="text"
              placeholder="위치 스캔"
              value={s.fromInput}
              onChange={e => s.setFromInput(e.target.value)}
              onKeyDown={onEnter(() => void s.submitFrom())}
              onFocus={e => e.currentTarget.select()}
              disabled={s.isMoving}
              aria-label="보내는 위치"
            />
          </div>

          {/* ── 보드 2: 재고 목록 (체크 · 이동 수량) ── */}
          <div className="smv-list-board">
            <div className="smv-list-head">
              <span className="smv-list-summary" title={s.from.location}>{boardSummary(s.from, s.fromQty)}</span>
              {s.pickedCount > 0 && (
                <span className="smv-list-picked">
                  선택 {s.pickedCount.toLocaleString()}줄 · 수량 {s.plan.totalQty.toLocaleString()}
                </span>
              )}
            </div>
            <div className="purchase-table-section">
              <div className="purchase-table-wrapper">
                <table className="purchase-table smv-table">
                  <colgroup>
                    <col style={{ width: COL.check }} />
                    <col style={{ width: COL.barcode }} />
                    <col />
                    <col style={{ width: COL.option }} />
                    <col style={{ width: COL.qty }} />
                    <col style={{ width: COL.moveQty }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th className="col-checkbox">
                        <input
                          type="checkbox"
                          className="purchase-checkbox"
                          checked={s.allPicked}
                          disabled={s.isMoving || !s.from.rows.some(isMovable)}
                          onChange={s.toggleAll}
                          aria-label="전체 선택"
                        />
                      </th>
                      <th>바코드</th>
                      <th className="col-product">상품명</th>
                      <th className="col-product">옵션명</th>
                      <th>재고</th>
                      <th title="옮길 수량 — 체크하면 재고 전부가 들어가고, 일부만 옮기려면 고칩니다">이동 수량</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.from.rows.length === 0
                      ? emptyRow('from', s.from, FROM_COLUMN_COUNT, '이 위치에 재고가 없습니다')
                      : s.from.rows.map(row => {
                          const checked = row.id in s.picks
                          const movable = isMovable(row)
                          const qtyText = checked ? s.picks[row.id] : ''
                          const qtyInvalid = checked && parseMoveQty(qtyText, stockQtyOf(row)) == null
                          return (
                            <tr key={row.id} className={checked ? 'smv-row-picked' : undefined}>
                              <td>
                                <input
                                  type="checkbox"
                                  className="purchase-checkbox"
                                  checked={checked}
                                  disabled={s.isMoving || !movable}
                                  onChange={() => s.toggleRow(row)}
                                  title={movable ? undefined : '수량이 0 이라 옮길 수 없습니다'}
                                  aria-label={`${row.barcode} 선택`}
                                />
                              </td>
                              <td title={row.barcode}>{row.barcode}</td>
                              <td className="col-product" title={row.item_name ?? ''}>{row.item_name ?? ''}</td>
                              <td className="col-product" title={row.option_name ?? ''}>{row.option_name ?? ''}</td>
                              <td className="smv-col-qty">{stockQtyOf(row).toLocaleString()}</td>
                              <td>
                                {checked && (
                                  <input
                                    className={`smv-qty-input${qtyInvalid ? ' smv-qty-invalid' : ''}`}
                                    type="text"
                                    inputMode="numeric"
                                    value={qtyText}
                                    onChange={e => s.setMoveQty(row.id, e.target.value)}
                                    onFocus={e => e.currentTarget.select()}
                                    disabled={s.isMoving}
                                    title={qtyInvalid ? `1 이상 ${stockQtyOf(row).toLocaleString()} 이하의 숫자` : undefined}
                                    aria-label={`${row.barcode} 이동 수량`}
                                    aria-invalid={qtyInvalid}
                                  />
                                )}
                              </td>
                            </tr>
                          )
                        })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>

        {/* ════ 오른쪽: 받는 위치 ════ */}
        <section className="smv-column" aria-label="받는 위치">
          {/* ── 보드 1: 위치 스캔 ── */}
          <div className="smv-scan-board">
            <span className="smv-scan-label">받는 위치</span>
            <input
              ref={s.toRef}
              className="smv-input"
              type="text"
              placeholder="위치 스캔"
              value={s.toInput}
              onChange={e => s.setToInput(e.target.value)}
              onKeyDown={onEnter(() => void s.submitTo())}
              onFocus={e => e.currentTarget.select()}
              disabled={s.isMoving}
              aria-label="받는 위치"
            />
          </div>

          {/* ── 보드 2: 재고 목록 (지금 재고 + 들어올 수량) ── */}
          <div className="smv-list-board">
            <div className="smv-list-head">
              <span className="smv-list-summary" title={s.to.location}>{boardSummary(s.to, s.toQty)}</span>
              {s.to.status === 'ready' && s.to.rows.length === 0 && (
                <span className="smv-list-new">재고가 없는 위치 — 옮기면 새로 생깁니다</span>
              )}
            </div>
            <div className="purchase-table-section">
              <div className="purchase-table-wrapper">
                <table className="purchase-table smv-table">
                  <colgroup>
                    <col style={{ width: COL.barcode }} />
                    <col />
                    <col style={{ width: COL.option }} />
                    <col style={{ width: COL.qty }} />
                    <col style={{ width: COL.incoming }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>바코드</th>
                      <th className="col-product">상품명</th>
                      <th className="col-product">옵션명</th>
                      <th>재고</th>
                      <th title="왼쪽에서 체크한 줄이 옮겨지면 더해질 수량">들어올 수량</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!showDestRows
                      ? emptyRow('to', s.to, TO_COLUMN_COUNT, '이 위치에 재고가 없습니다')
                      : s.destRows.map(row => (
                          <tr key={row.key} className={row.incoming > 0 ? 'smv-row-incoming' : undefined}>
                            <td title={row.barcode}>{row.barcode}</td>
                            <td className="col-product" title={row.item_name ?? ''}>{row.item_name ?? ''}</td>
                            <td className="col-product" title={row.option_name ?? ''}>{row.option_name ?? ''}</td>
                            <td className="smv-col-qty">{row.isNew ? '새 줄' : row.qty.toLocaleString()}</td>
                            <td className="smv-col-incoming">
                              {row.incoming > 0 ? `+${row.incoming.toLocaleString()}` : ''}
                            </td>
                          </tr>
                        ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

export default StockMove
