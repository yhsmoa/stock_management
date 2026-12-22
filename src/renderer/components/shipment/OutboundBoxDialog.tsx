import React, { useEffect, useState } from 'react'
import Button from '../common/Button'
import type { BoxSummary } from '../../services/shipmentCartBoxRules'
import type { OutboundCartItem, OutboundItemBox } from '../../types/outboundCart'
import { theme } from '../../styles/theme'

/* ================================================================
   박스 배정 창 — 줄 하나의 찾은 수량을 박스마다 나눈다
   - 부르는 쪽이 줄 id + 배분으로 key 를 준다 → 다시 읽어 배분이 달라졌으면 입력도 새로 시작한다
     (새 박스만 생겼을 때는 입력하던 값이 남는다)
   ================================================================ */

interface OutboundBoxDialogProps {
  item: OutboundCartItem
  boxes: BoxSummary[]
  /** 저장 · 새 박스 만들기 진행 중 */
  busy: boolean
  /** 창을 연 채로 난 오류 (새 박스 만들기 실패 등) */
  error: string | null
  onCreateBox: () => void
  onSave: (item: OutboundCartItem, boxes: OutboundItemBox[]) => void
  onClose: () => void
}

/** 입력 글자 → 수량 (빈칸 = 0) */
const toQty = (text: string | undefined): number => Number(text || 0)

const smallButton: React.CSSProperties = { padding: '6px 14px', whiteSpace: 'nowrap' }

const OutboundBoxDialog: React.FC<OutboundBoxDialogProps> = ({
  item, boxes, busy, error, onCreateBox, onSave, onClose,
}) => {
  const [textByBox, setTextByBox] = useState<Record<number, string>>(
    () => Object.fromEntries(item.boxes.map((box) => [box.box_no, String(box.qty)])),
  )

  // ── 합계 ────────────────────────────────────────────────────────
  const pickedQty = item.picked_qty ?? 0
  const nextBoxes = boxes
    .map(({ boxNo }) => ({ box_no: boxNo, qty: toQty(textByBox[boxNo]) }))
    .filter((box) => box.qty > 0)
  const leftQty = pickedQty - nextBoxes.reduce((sum, box) => sum + box.qty, 0)
  const isOver = leftQty < 0

  // ── Esc 로 닫기 (진행 중에는 닫지 않는다) ───────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const setText = (boxNo: number, text: string) => {
    if (/^\d*$/.test(text)) setTextByBox((prev) => ({ ...prev, [boxNo]: text }))
  }

  return (
    <div style={theme.modal.overlay} onClick={busy ? undefined : onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="박스 배정"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && !isOver) onSave(item, nextBoxes)
        }}
        style={{
          ...theme.modal.content,
          width: 'min(440px, 92vw)',
          maxHeight: '86vh',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}
      >
        {/* ── 상품 ──────────────────────────────────────────────── */}
        <div>
          <div style={{ fontSize: theme.fontSize.xl, fontWeight: 600, color: theme.colors.textPrimary }}>박스 배정</div>
          <div style={{ marginTop: '6px', fontSize: theme.fontSize.base, color: theme.colors.textPrimary }}>
            {[item.item_name, item.option_name].filter(Boolean).join(' · ') || item.barcode}
          </div>
          <div style={{ fontSize: theme.fontSize.sm, color: theme.colors.textSecondary }}>
            {item.barcode} · 위치 {item.location || '(위치없음)'} · 찾은 수량 {pickedQty.toLocaleString()}개
          </div>
        </div>

        {/* ── 박스마다 수량 ─────────────────────────────────────── */}
        <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {boxes.length === 0 && (
            <div style={{ fontSize: theme.fontSize.base, color: theme.colors.textSecondary }}>
              아직 박스가 없습니다. [+ 새 박스] 로 만들어 주세요.
            </div>
          )}
          {boxes.map(({ boxNo }) => (
            <label key={boxNo} style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: theme.fontSize.base }}>
              <span style={{ width: '64px', fontWeight: 600 }}>📦{boxNo}</span>
              <input
                type="text"
                inputMode="numeric"
                aria-label={`📦${boxNo} 수량`}
                value={textByBox[boxNo] ?? ''}
                placeholder="0"
                onChange={(e) => setText(boxNo, e.target.value)}
                disabled={busy}
                style={{ ...theme.input, padding: '8px 12px', width: '90px', textAlign: 'right' }}
              />
              <span>개</span>
              {leftQty > 0 && (
                <Button
                  type="button"
                  variant="default"
                  onClick={() => setText(boxNo, String(toQty(textByBox[boxNo]) + leftQty))}
                  disabled={busy}
                  style={{ ...smallButton, marginLeft: 'auto', fontSize: theme.fontSize.sm }}
                >
                  남은 {leftQty.toLocaleString()}개 담기
                </Button>
              )}
            </label>
          ))}
        </div>

        {/* ── 남는 수량 · 오류 ──────────────────────────────────── */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <strong
            role="status"
            style={{ fontSize: theme.fontSize.base, color: isOver ? theme.colors.danger : theme.colors.textPrimary }}
          >
            {isOver
              ? `찾은 수량보다 ${(-leftQty).toLocaleString()}개 많습니다`
              : `미배정 ${leftQty.toLocaleString()}개`}
          </strong>
          <Button type="button" variant="default" onClick={onCreateBox} disabled={busy} style={smallButton}>+ 새 박스</Button>
        </div>
        {error && <div role="alert" style={{ fontSize: theme.fontSize.sm, color: theme.colors.danger }}>{error}</div>}

        {/* ── 버튼 ──────────────────────────────────────────────── */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <Button type="button" variant="default" onClick={onClose} disabled={busy}>취소</Button>
          <Button type="submit" disabled={busy || isOver}>{busy ? '처리 중...' : '저장'}</Button>
        </div>
      </form>
    </div>
  )
}

export default OutboundBoxDialog
