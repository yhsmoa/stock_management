import React, { useMemo } from 'react'
import Button from '../common/Button'
import OutboundBoxBar from './OutboundBoxBar'
import OutboundBoxDialog from './OutboundBoxDialog'
import OutboundBoxMoveBar from './OutboundBoxMoveBar'
import OutboundCartTable, { type OutboundCartTableActions } from './OutboundCartTable'
import type { ShipmentCartState } from '../../pages/useShipmentCart'
import { theme } from '../../styles/theme'

/* ================================================================
   출고리스트 › 출고 카트 보기 — 드롭다운 · 안내 줄 · 요약 + 박스 줄 + 표
   상태와 동작은 pages/useShipmentCart.ts · useShipmentCartBoxes.ts
   ================================================================ */

interface CartProps {
  cart: ShipmentCartState
}

// ══════════════════════════════════════════════════════════════════
// [출고카트 선택] 드롭다운
// ══════════════════════════════════════════════════════════════════

export const OutboundCartSelect: React.FC<CartProps & {
  onSelect: (cartId: string | null) => void
}> = ({ cart, onSelect }) => {
  const isEmpty = !cart.cartsLoading && !cart.cartsError && cart.options.length === 0
  return (
    <select
      aria-label="출고카트 선택"
      title={isEmpty ? '담아 둔 출고 카트가 없습니다 — 사입 화면 [처리] › 출고 로 담습니다' : '출고카트 선택'}
      value={cart.selectedId ?? ''}
      onChange={(e) => onSelect(e.target.value || null)}
      disabled={cart.busy !== null}
      style={{ ...theme.input, maxWidth: '340px', cursor: 'pointer' }}
    >
      <option value="">직접 리스트</option>
      {cart.options.map((option) => (
        <option key={option.id} value={option.id}>{option.label}</option>
      ))}
    </select>
  )
}

// ══════════════════════════════════════════════════════════════════
// 안내 줄 (작업 결과 · 카트 목록 조회 실패) — 직접 리스트에서도 보인다
// ══════════════════════════════════════════════════════════════════

const MessageBar: React.FC<{
  tone: 'info' | 'error'
  text: string
  details?: string[]
  action: React.ReactNode
}> = ({ tone, text, details, action }) => (
  <div
    role={tone === 'error' ? 'alert' : 'status'}
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '12px',
      padding: '10px 14px',
      marginBottom: '12px',
      borderRadius: theme.radius.md,
      fontSize: theme.fontSize.base,
      backgroundColor: tone === 'error' ? theme.colors.dangerLight : theme.colors.primaryLight,
      color: tone === 'error' ? theme.colors.dangerHover : theme.colors.primaryHover,
    }}
  >
    <div style={{ minWidth: 0 }}>
      {text}
      {details && details.length > 0 && (
        <ul style={{ margin: '6px 0 0', paddingLeft: '18px', maxHeight: '200px', overflowY: 'auto', fontSize: theme.fontSize.sm }}>
          {details.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      )}
    </div>
    {action}
  </div>
)

const smallButton: React.CSSProperties = { padding: '6px 14px', whiteSpace: 'nowrap' }

export const OutboundCartMessages: React.FC<CartProps> = ({ cart }) => (
  <>
    {cart.notice && (
      <MessageBar
        tone={cart.notice.tone}
        text={cart.notice.text}
        details={cart.notice.details}
        action={<Button variant="default" onClick={cart.dismissNotice} style={smallButton}>닫기</Button>}
      />
    )}
    {cart.cartsError && (
      <MessageBar
        tone="error"
        text={`출고 카트 목록을 불러오지 못했습니다 — ${cart.cartsError}`}
        action={(
          <Button
            variant="default"
            onClick={cart.refresh}
            disabled={cart.isLoading || cart.busy !== null}
            style={smallButton}
          >
            다시 시도
          </Button>
        )}
      />
    )}
  </>
)

// ══════════════════════════════════════════════════════════════════
// 요약 + 버튼 + 박스 + 표
// ══════════════════════════════════════════════════════════════════

const OutboundCartBoard: React.FC<CartProps> = ({ cart }) => {
  const { items, summary, selectedCart, isDone, isLoading, busy, shortages, stockError, boxes, notice } = cart
  const isLocked = isLoading || busy !== null

  // ── 표의 조작 (차감이 끝난 카트는 보기만) — 표를 불필요하게 다시 그리지 않게 묶어 둔다 ──
  const { checkedIds, checkedCount, rows, toggleRow, toggleAll, openEditor } = boxes
  const { removeItem } = cart
  const tableActions = useMemo<OutboundCartTableActions | undefined>(() => (isDone ? undefined : {
    disabled: isLocked,
    checkedIds,
    allChecked: rows.length > 0 && checkedCount === rows.length,
    onToggle: toggleRow,
    onToggleAll: toggleAll,
    onEditBoxes: openEditor,
    onDelete: removeItem,
  }), [isDone, isLocked, checkedIds, checkedCount, rows, toggleRow, toggleAll, openEditor, removeItem])

  // ── 요약 문구 ───────────────────────────────────────────────────
  const summaryParts = summary ? [
    `${summary.lineCount.toLocaleString()}줄`,
    `배정 ${summary.allocQty.toLocaleString()}개`,
    `찾음 ${summary.found.toLocaleString()}줄`,
    `부족 ${summary.short.toLocaleString()}줄`,
    `없음 ${summary.none.toLocaleString()}줄`,
    `대기 ${summary.waiting.toLocaleString()}줄`,
  ] : []

  return (
    <>
      {/* ── 요약 · 버튼 ─────────────────────────────────────────── */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '12px',
        marginBottom: '12px',
      }}>
        <div style={{ fontSize: theme.fontSize.base, color: theme.colors.textSecondary }}>
          {summaryParts.join(' · ')}
          {summary && !isDone && (
            <strong style={{ marginLeft: '12px', color: theme.colors.textPrimary }}>
              차감 예정 {summary.deductQty.toLocaleString()}개
            </strong>
          )}
          {shortages.size > 0 && (
            <strong style={{ marginLeft: '12px', color: theme.colors.danger }}>
              재고 부족 {shortages.size.toLocaleString()}줄
            </strong>
          )}
          {isDone && (
            <strong style={{ marginLeft: '12px', color: theme.colors.primary }}>
              {[
                '재고 차감 완료',
                selectedCart?.deducted_at && new Date(selectedCart.deducted_at).toLocaleString('ko-KR'),
                selectedCart?.deducted_by,
              ].filter(Boolean).join(' · ')}
            </strong>
          )}
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <Button variant="default" onClick={cart.refresh} disabled={isLocked} style={smallButton}>
            {isLoading ? '불러오는 중...' : '새로고침'}
          </Button>
          {selectedCart && (
            <Button variant="danger" onClick={cart.removeCart} disabled={isLocked} style={smallButton}>
              {busy === 'deleteCart' ? '삭제 중...' : '카트 삭제'}
            </Button>
          )}
        </div>
      </div>

      {/* ── 재고 조회만 실패 — 차감은 막지 않는다 (DB 가 최종 판정) ── */}
      {stockError && (
        <MessageBar
          tone="error"
          text={`재고를 읽지 못해 재고 부족 줄을 표시할 수 없습니다 — ${stockError}`}
          action={<Button variant="default" onClick={cart.refresh} disabled={isLocked} style={smallButton}>다시 시도</Button>}
        />
      )}

      {/* ── 줄 표 (조회 실패는 빈 표로 보이지 않게 사유를 보여 준다) ── */}
      {cart.itemsError ? (
        <div style={{ ...theme.card, padding: '40px', textAlign: 'center', color: theme.colors.danger }}>
          <div style={{ marginBottom: '12px' }}>카트의 줄을 불러오지 못했습니다 — {cart.itemsError}</div>
          <Button variant="default" onClick={cart.refresh} disabled={isLocked} style={smallButton}>다시 시도</Button>
        </div>
      ) : items ? (
        <>
          <OutboundBoxBar
            overview={boxes.overview}
            view={boxes.view}
            onSelect={boxes.selectView}
            onCreate={isDone ? undefined : boxes.createBox}
            onDelete={isDone ? undefined : boxes.deleteBox}
            disabled={isLocked}
          />
          {!isDone && checkedCount > 0 && (
            <OutboundBoxMoveBar
              boxes={boxes.overview.boxes}
              view={boxes.view}
              checkedCount={checkedCount}
              disabled={isLocked}
              onMove={boxes.moveChecked}
            />
          )}
          <OutboundCartTable
            rows={rows}
            view={boxes.view}
            shortages={shortages}
            actions={tableActions}
          />
          {!isDone && boxes.editingItem && (
            <OutboundBoxDialog
              key={JSON.stringify([boxes.editingItem.id, boxes.editingItem.picked_qty, boxes.editingItem.boxes])}
              item={boxes.editingItem}
              boxes={boxes.overview.boxes}
              busy={isLocked}
              error={notice?.tone === 'error' ? notice.text : null}
              onCreateBox={boxes.createBox}
              onSave={boxes.saveItemBoxes}
              onClose={boxes.closeEditor}
            />
          )}
        </>
      ) : (
        <div style={{ textAlign: 'center', padding: '40px', color: theme.colors.textMuted }}>
          데이터 불러오는 중...
        </div>
      )}
    </>
  )
}

export default OutboundCartBoard
