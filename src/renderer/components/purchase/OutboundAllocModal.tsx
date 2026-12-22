/* ================================================================
   출고 배정 모달 — 사입관리 [처리] › 출고
   - 위: 출고 카트 선택(기존 / 새 이름) · 요약, 본문: 요청별 위치 배정
   - 열릴 때만 마운트한다 → 닫으면 선택 · 입력 상태가 초기화된다
   - 계산 · 저장은 useOutboundCart 가 한다
   ================================================================ */

import React, { useEffect, useRef, useState } from 'react'
import Button from '../common/Button'
import { MAX_CART_NAME_LENGTH, NEW_CART_VALUE } from '../common/CartSelectModal'
import { theme } from '../../styles/theme'
import type { CartTarget } from '../../services/orderSendService'
import type { OutboundAllocation, OutboundAllocationLine } from '../../types/outboundCart'
import { outboundCartLabel } from '../../services/outboundCartRules'
import type { OutboundDraft } from './useOutboundCart'

interface OutboundAllocModalProps {
  draft: OutboundDraft
  preparing: boolean
  saving: boolean
  error: string | null
  resultUnknown: boolean
  onReallocate: () => Promise<void>
  onSave: (target: CartTarget) => Promise<void>
  onClose: () => void
}

// ── 스타일 ────────────────────────────────────────────────────────
const fieldStyle: React.CSSProperties = { ...theme.input, padding: '8px 12px', fontSize: theme.fontSize.sm }

const thStyle: React.CSSProperties = {
  ...theme.table.th,
  padding: '8px 10px',
  position: 'sticky',
  top: 0,
  background: theme.colors.bgTableHeader,
  borderBottom: `1px solid ${theme.colors.border}`,
}

const tdStyle: React.CSSProperties = {
  padding: '8px 10px',
  fontSize: theme.fontSize.sm,
  color: theme.colors.textPrimary,
  borderBottom: `1px solid ${theme.colors.borderLight}`,
  verticalAlign: 'top',
}

const numStyle: React.CSSProperties = { textAlign: 'right', whiteSpace: 'nowrap' }

const buttonStyle: React.CSSProperties = { padding: '8px 16px', fontSize: theme.fontSize.sm }

// ══════════════════════════════════════════════════════════════════
// 작은 부품
// ══════════════════════════════════════════════════════════════════

const SummaryItem: React.FC<{ label: string; value: string; danger?: boolean }> = ({ label, value, danger }) => (
  <span style={{ fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, whiteSpace: 'nowrap' }}>
    {label}{' '}
    <strong style={{ color: danger ? theme.colors.danger : theme.colors.textPrimary }}>{value}</strong>
  </span>
)

/** 위치 배정 칩 — `위치 배정/재고` */
const LocationChip: React.FC<{ line: OutboundAllocationLine }> = ({ line }) => {
  const location = line.location || '(위치 없음)'
  return (
    <span
      title={`${location} — 배정 ${line.allocQty} · 재고 ${line.stockQty} · 다른 출고 카트 예약 ${line.reservedQty}`}
      style={{
        display: 'inline-flex', gap: 5, alignItems: 'baseline',
        padding: '2px 8px', margin: '0 4px 4px 0',
        border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.sm,
        background: theme.colors.primaryLight, whiteSpace: 'nowrap',
      }}
    >
      {location}
      <strong>{line.allocQty.toLocaleString()}/{line.stockQty.toLocaleString()}</strong>
      {line.reservedQty > 0 && (
        <span style={{ fontSize: theme.fontSize.xs, color: theme.colors.textSecondary }}>
          예약 {line.reservedQty.toLocaleString()}
        </span>
      )}
    </span>
  )
}

/** 요청 한 줄 — 부족하면 빨간 바탕 */
const AllocationRow: React.FC<{ allocation: OutboundAllocation }> = ({ allocation }) => {
  const { request, lines, allocated, shortage, totalStockQty, totalReservedQty } = allocation
  const isShort = shortage > 0
  return (
    <tr style={isShort ? { background: theme.colors.dangerLight } : undefined}>
      <td style={tdStyle}>
        {request.itemName || '-'}
        {request.shipNote && (
          <div title="출고요청" style={{ marginTop: 2, fontSize: theme.fontSize.xs, color: theme.colors.textSecondary }}>
            🚀 {request.shipNote}
          </div>
        )}
      </td>
      <td style={tdStyle}>{request.optionName || '-'}</td>
      <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{request.barcode}</td>
      <td style={{ ...tdStyle, ...numStyle }}>{request.qty.toLocaleString()}</td>
      <td style={{ ...tdStyle, ...numStyle, fontWeight: 600 }}>{allocated.toLocaleString()}</td>
      <td style={{ ...tdStyle, ...numStyle, fontWeight: 600, color: isShort ? theme.colors.danger : theme.colors.textMuted }}>
        {isShort ? shortage.toLocaleString() : ''}
      </td>
      <td style={{ ...tdStyle, paddingBottom: 4 }}>
        {lines.map((line) => <LocationChip key={line.location} line={line} />)}
        {isShort && (
          <span style={{ fontSize: theme.fontSize.xs, color: theme.colors.danger, whiteSpace: 'nowrap' }}>
            전체 재고 {totalStockQty.toLocaleString()}
            {totalReservedQty > 0 && ` · 다른 카트 예약 ${totalReservedQty.toLocaleString()}`}
          </span>
        )}
      </td>
    </tr>
  )
}

// ══════════════════════════════════════════════════════════════════
// 모달
// ══════════════════════════════════════════════════════════════════

const OutboundAllocModal: React.FC<OutboundAllocModalProps> = ({
  draft, preparing, saving, error, resultUnknown, onReallocate, onSave, onClose,
}) => {
  const { plan, excluded, carts } = draft
  const [selected, setSelected] = useState('')   // '' = 미선택
  const [cartName, setCartName] = useState('')
  const [agreed, setAgreed] = useState(false)    // 부족 · 제외 수량은 빼고 저장
  const nameRef = useRef<HTMLInputElement>(null)

  const busy = preparing || saving
  const isNew = selected === NEW_CART_VALUE

  // ── NEW 선택 시 이름 입력으로 포커스 ──────────────────────────
  useEffect(() => {
    if (isNew) nameRef.current?.focus()
  }, [isNew])

  // ── 다시 배정하면 — 확인 체크를 새로 받고, 사라진 카트 선택은 푼다 ──
  useEffect(() => {
    setAgreed(false)
    setSelected((prev) => (
      prev === NEW_CART_VALUE || draft.carts.some((c) => c.id === prev) ? prev : ''
    ))
  }, [draft])

  // ── Esc 로 닫기 ───────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  // ── 저장 조건 ─────────────────────────────────────────────────
  const trimmedName = cartName.trim()
  const needsAgreement = plan.shortageQty > 0 || excluded.length > 0
  const canSave =
    !busy
    && !resultUnknown
    && plan.allocatedQty > 0
    && (isNew ? trimmedName !== '' : selected !== '')
    && (!needsAgreement || agreed)

  const handleSave = () => {
    if (!canSave) return
    void onSave(isNew ? { mode: 'new', cartName: trimmedName } : { mode: 'existing', cartId: selected })
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content"
        role="dialog"
        aria-label="출고 배정"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(1280px, 94vw)', height: '88vh', boxSizing: 'border-box',
          display: 'flex', flexDirection: 'column', gap: 14,
        }}
      >
        {/* ── 헤더 ──────────────────────────────────────────── */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: theme.fontSize.lg, fontWeight: 600, color: theme.colors.textPrimary }}>
            출고 배정
          </span>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="닫기"
            style={{
              border: 'none', background: 'none', fontSize: 18, lineHeight: 1, padding: 2,
              color: theme.colors.textMuted, cursor: busy ? 'not-allowed' : 'pointer',
            }}
          >
            ×
          </button>
        </div>

        {/* ── 카트 선택 · 요약 ──────────────────────────────── */}
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px 18px' }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <select
              aria-label="출고 카트"
              value={selected}
              disabled={busy}
              onChange={(e) => setSelected(e.target.value)}
              style={{ ...fieldStyle, width: 260 }}
            >
              <option value="">출고 카트 선택</option>
              {carts.map((c) => (
                <option key={c.id} value={c.id}>{outboundCartLabel(c)}</option>
              ))}
              <option value={NEW_CART_VALUE}>➕ NEW</option>
            </select>
            <input
              ref={nameRef}
              type="text"
              aria-label="새 출고 카트 이름"
              value={cartName}
              onChange={(e) => setCartName(e.target.value)}
              onKeyDown={(e) => {
                // 한글 조합을 끝내는 Enter 는 저장으로 보지 않는다
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSave()
              }}
              placeholder={isNew ? '새 카트 이름' : 'NEW 를 고르면 이름을 넣습니다'}
              maxLength={MAX_CART_NAME_LENGTH}
              disabled={!isNew || busy}
              style={{ ...fieldStyle, width: 240, background: isNew ? theme.colors.bgCard : theme.colors.bgHover }}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
            <SummaryItem
              label="요청"
              value={`${plan.allocations.length.toLocaleString()}건 · ${plan.requestedQty.toLocaleString()}개`}
            />
            <SummaryItem label="배정" value={`${plan.allocatedQty.toLocaleString()}개`} />
            <SummaryItem label="부족" value={`${plan.shortageQty.toLocaleString()}개`} danger={plan.shortageQty > 0} />
            {excluded.length > 0 && (
              <SummaryItem label="바코드 없어 제외" value={`${excluded.length.toLocaleString()}행`} danger />
            )}
          </div>
        </div>

        {/* ── 배정 리스트 (이 안에서만 스크롤) ──────────────── */}
        <div
          style={{
            flex: 1, minHeight: 0, overflow: 'auto', opacity: preparing ? 0.5 : 1,
            border: `1px solid ${theme.colors.border}`, borderRadius: theme.radius.md,
          }}
        >
          <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0 }}>
            <thead>
              <tr>
                <th style={thStyle}>상품명</th>
                <th style={thStyle}>옵션명</th>
                <th style={thStyle}>바코드</th>
                <th style={{ ...thStyle, ...numStyle }}>요청</th>
                <th style={{ ...thStyle, ...numStyle }}>배정</th>
                <th style={{ ...thStyle, ...numStyle }}>부족</th>
                <th style={{ ...thStyle, width: '36%' }}>위치별 배정 (배정/재고)</th>
              </tr>
            </thead>
            <tbody>
              {plan.allocations.map((a) => <AllocationRow key={a.request.barcode} allocation={a} />)}
              {excluded.map((row, i) => (
                <tr key={row.rgItemId ?? `excluded-${i}`} style={{ background: theme.colors.dangerLight }}>
                  <td style={tdStyle}>{row.itemName || '-'}</td>
                  <td style={tdStyle}>{row.optionName || '-'}</td>
                  <td style={{ ...tdStyle, color: theme.colors.danger }}>{row.reason}</td>
                  <td style={{ ...tdStyle, ...numStyle }}>{row.qty.toLocaleString()}</td>
                  <td style={tdStyle} colSpan={3}>제외</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* ── 오류 ──────────────────────────────────────────── */}
        {error && (
          <div
            role="alert"
            style={{
              padding: '10px 12px', borderRadius: theme.radius.md, whiteSpace: 'pre-line',
              background: theme.colors.dangerLight, color: theme.colors.danger, fontSize: theme.fontSize.sm,
            }}
          >
            {error}
            {resultUnknown && '\n두 번 담기지 않도록 저장을 막았습니다. 창을 닫고 화면을 새로고침한 뒤 확인해 주세요.'}
          </div>
        )}

        {/* ── 푸터 ──────────────────────────────────────────── */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          {needsAgreement ? (
            <label
              style={{
                display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer',
                fontSize: theme.fontSize.sm, color: theme.colors.danger,
              }}
            >
              <input
                type="checkbox"
                checked={agreed}
                disabled={busy}
                onChange={(e) => setAgreed(e.target.checked)}
              />
              부족 · 제외 수량은 빼고 저장
            </label>
          ) : <span />}
          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              variant="default"
              onClick={() => void onReallocate()}
              disabled={busy || resultUnknown}
              style={buttonStyle}
              title="재고와 다른 카트의 예약을 새로 읽어 다시 계산"
            >
              {preparing ? '계산 중...' : '다시 배정'}
            </Button>
            <Button variant="default" onClick={onClose} disabled={busy} style={buttonStyle}>닫기</Button>
            <Button variant="primary" onClick={handleSave} disabled={!canSave} style={buttonStyle}>
              {saving ? '저장 중...' : '저장'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

export default OutboundAllocModal
