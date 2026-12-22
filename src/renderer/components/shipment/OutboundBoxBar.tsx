import React from 'react'
import type { BoxOverview, BoxView } from '../../services/shipmentCartBoxRules'
import { theme } from '../../styles/theme'

/* ================================================================
   출고 카트의 박스 줄 — 전체 · 미배정 · 📦1 · 📦2 … · + 박스
   칩을 누르면 그 박스에 담긴 줄만 보인다
   ================================================================ */

interface OutboundBoxBarProps {
  overview: BoxOverview
  view: BoxView
  onSelect: (view: BoxView) => void
  /** 차감 전에만 준다 — 없으면 만들기 · 지우기를 그리지 않는다 */
  onCreate?: () => void
  onDelete?: (boxNo: number) => void
  /** 다른 작업 중 */
  disabled: boolean
}

// ── 스타일 ──────────────────────────────────────────────────────────
const chipStyle = (active: boolean): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  border: `1px solid ${active ? theme.colors.primary : theme.colors.border}`,
  borderRadius: theme.radius.full,
  backgroundColor: active ? theme.colors.primaryLight : theme.colors.bgCard,
  whiteSpace: 'nowrap',
})

const chipButtonStyle = (active: boolean): React.CSSProperties => ({
  padding: '6px 14px',
  border: 'none',
  background: 'none',
  font: 'inherit',
  fontSize: theme.fontSize.sm,
  fontWeight: active ? 700 : 500,
  color: active ? theme.colors.primaryHover : theme.colors.textPrimary,
  cursor: 'pointer',
})

const Chip: React.FC<{ active: boolean; onClick: () => void; label: string; children?: React.ReactNode }> = ({
  active, onClick, label, children,
}) => (
  <span style={chipStyle(active)}>
    <button type="button" aria-pressed={active} onClick={onClick} style={chipButtonStyle(active)}>{label}</button>
    {children}
  </span>
)

// ══════════════════════════════════════════════════════════════════
// 박스 줄
// ══════════════════════════════════════════════════════════════════

const OutboundBoxBar: React.FC<OutboundBoxBarProps> = ({
  overview, view, onSelect, onCreate, onDelete, disabled,
}) => (
  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
    <Chip active={view === 'all'} onClick={() => onSelect('all')} label="전체" />
    {overview.unboxedQty > 0 && (
      <Chip
        active={view === 'unboxed'}
        onClick={() => onSelect('unboxed')}
        label={`미배정 ${overview.unboxedQty.toLocaleString()}개`}
      />
    )}
    {overview.boxes.map(({ boxNo, kindCount, qty }) => (
      <Chip
        key={boxNo}
        active={view === boxNo}
        onClick={() => onSelect(boxNo)}
        label={qty > 0
          ? `📦${boxNo} · ${kindCount.toLocaleString()}종 ${qty.toLocaleString()}개`
          : `📦${boxNo} · 빈 박스`}
      >
        {qty === 0 && onDelete && (
          <button
            type="button"
            onClick={() => onDelete(boxNo)}
            disabled={disabled}
            title="빈 박스 지우기"
            aria-label={`📦${boxNo} 지우기`}
            style={{
              padding: '4px 10px 4px 0',
              border: 'none',
              background: 'none',
              fontSize: theme.fontSize.lg,
              lineHeight: 1,
              color: theme.colors.danger,
              cursor: disabled ? 'not-allowed' : 'pointer',
              opacity: disabled ? 0.4 : 1,
            }}
          >
            ×
          </button>
        )}
      </Chip>
    ))}
    {onCreate && (
      <button
        type="button"
        onClick={onCreate}
        disabled={disabled}
        style={{
          ...chipButtonStyle(false),
          border: `1px dashed ${theme.colors.textMuted}`,
          borderRadius: theme.radius.full,
          color: theme.colors.textSecondary,
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.6 : 1,
        }}
      >
        + 박스
      </button>
    )}
  </div>
)

export default OutboundBoxBar
