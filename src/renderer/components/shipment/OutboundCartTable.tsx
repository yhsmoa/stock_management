import React from 'react'
import type { OutboundCartItem, OutboundStockShortage } from '../../types/outboundCart'
import { theme } from '../../styles/theme'

/* ================================================================
   출고 카트의 줄 표 — 한 줄 = 바코드 × 재고 위치 배정 (순서 = line_seq)
   ================================================================ */

interface OutboundCartTableProps {
  items: OutboundCartItem[]
  /** 지금 차감하면 재고가 모자란 줄 (줄 id → 부족 내용) */
  shortages: ReadonlyMap<string, OutboundStockShortage>
  /** 차감 전 카트에서만 준다 — 없으면 삭제 열을 그리지 않는다 */
  onDelete?: (item: OutboundCartItem) => void
  /** 다른 작업 중이면 삭제를 잠근다 */
  deleteDisabled?: boolean
}

// ── 열 정의 ─────────────────────────────────────────────────────────
const COLUMNS = [
  { key: 'barcode',  label: '바코드',     width: '12%', align: 'left' },
  { key: 'itemName', label: '상품명',     width: '22%', align: 'left' },
  { key: 'option',   label: '옵션명',     width: '14%', align: 'left' },
  { key: 'allocQty', label: '요청개수',   width: '7%',  align: 'center' },
  { key: 'size',     label: '쿠팡사이즈', width: '8%',  align: 'left' },
  { key: 'location', label: '위치',       width: '10%', align: 'left' },
  { key: 'qty',      label: '개수',       width: '6%',  align: 'center' },
  { key: 'status',   label: '처리',       width: '13%', align: 'left' },
  { key: 'boxNo',    label: '출고박스',   width: '7%',  align: 'center' },
] as const

// ── 스타일 ──────────────────────────────────────────────────────────
const tdCenter: React.CSSProperties = { ...theme.table.td, textAlign: 'center' }

const badgeStyle: React.CSSProperties = {
  display: 'inline-block',
  padding: '4px 8px',
  borderRadius: theme.radius.sm,
  fontSize: theme.fontSize.sm,
  fontWeight: 500,
  whiteSpace: 'nowrap',
}

// ══════════════════════════════════════════════════════════════════
// 처리 상태
// ══════════════════════════════════════════════════════════════════

interface StatusView {
  label: string
  background: string
  color: string
}

function statusViewOf(item: OutboundCartItem): StatusView {
  switch (item.pick_status) {
    case 'FOUND':
      return { label: '찾음', background: theme.colors.success, color: theme.colors.textWhite }
    case 'SHORT':
      return {
        label: `부족 ${item.picked_qty ?? 0}/${item.alloc_qty}`,
        background: theme.colors.warning,
        color: theme.colors.textWhite,
      }
    case 'NONE':
      return { label: '없음', background: theme.colors.danger, color: theme.colors.textWhite }
    default:
      return { label: '대기', background: theme.colors.borderLight, color: theme.colors.textSecondary }
  }
}

const formatTime = (iso: string): string => new Date(iso).toLocaleString('ko-KR')

/** 처리자 · 시각 (툴팁) */
function statusTitleOf(item: OutboundCartItem): string | undefined {
  const lines: string[] = []
  if (item.picked_at) lines.push(`처리: ${item.picked_by ?? '(계정 모름)'} · ${formatTime(item.picked_at)}`)
  if (item.deducted_at) lines.push(`재고 차감: ${item.deducted_qty ?? 0}개 · ${formatTime(item.deducted_at)}`)
  return lines.join('\n') || undefined
}

const StatusCell: React.FC<{ item: OutboundCartItem }> = ({ item }) => {
  const view = statusViewOf(item)
  if (!item.deducted_at) {
    return (
      <span style={{ ...badgeStyle, backgroundColor: view.background, color: view.color }} title={statusTitleOf(item)}>
        {view.label}
      </span>
    )
  }
  return (
    <span title={statusTitleOf(item)} style={{ whiteSpace: 'nowrap' }}>
      <span style={{ ...badgeStyle, backgroundColor: theme.colors.primaryLight, color: theme.colors.primary }}>
        차감 완료
      </span>
      <span style={{ marginLeft: '6px', fontSize: theme.fontSize.xs, color: theme.colors.textSecondary }}>
        차감 {item.deducted_qty ?? 0} · {view.label}
      </span>
    </span>
  )
}

// ── 재고 부족 표시 (위치 아래) ──────────────────────────────────────
const ShortageMark: React.FC<{ shortage: OutboundStockShortage }> = ({ shortage }) => (
  <div
    title={`차감 ${shortage.neededQty}개가 필요한데 재고가 ${shortage.availableQty}개입니다 (같은 카트의 앞 줄이 쓸 수량은 뺀 값)`}
    style={{ marginTop: '2px', fontSize: theme.fontSize.xs, fontWeight: 700, color: theme.colors.danger, whiteSpace: 'nowrap' }}
  >
    재고 부족 · 재고 {shortage.availableQty}
  </div>
)

// ══════════════════════════════════════════════════════════════════
// 표
// ══════════════════════════════════════════════════════════════════

const OutboundCartTable: React.FC<OutboundCartTableProps> = React.memo(({
  items, shortages, onDelete, deleteDisabled,
}) => (
  <div style={theme.table.container}>
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: theme.fontSize.base }}>
        {/* ── 테이블 헤더 ──────────────────────────────────────── */}
        <thead style={theme.table.thead}>
          <tr>
            {COLUMNS.map((column) => (
              <th key={column.key} style={{ ...theme.table.th, width: column.width, textAlign: column.align }}>
                {column.label}
              </th>
            ))}
            {onDelete && <th style={theme.table.th} aria-label="삭제" />}
          </tr>
        </thead>

        {/* ── 테이블 바디 ──────────────────────────────────────── */}
        <tbody style={{ backgroundColor: theme.colors.bgCard }}>
          {items.map((item) => {
            const shortage = shortages.get(item.id)
            return (
              <tr
                key={item.id}
                style={shortage ? { ...theme.table.tr, backgroundColor: theme.colors.dangerLight } : theme.table.tr}
              >
                <td style={theme.table.td}>{item.barcode}</td>
                <td style={theme.table.td}>
                  {item.item_name || '-'}
                  {item.memo && (
                    <div style={{ marginTop: '2px', fontSize: theme.fontSize.xs, color: theme.colors.textSecondary }}>
                      📝 {item.memo}
                    </div>
                  )}
                </td>
                <td style={theme.table.td}>{item.option_name || '-'}</td>
                <td style={tdCenter}>{item.alloc_qty}</td>
                <td style={theme.table.td}>{item.coupang_shipment_size || '-'}</td>
                <td style={theme.table.td}>
                  {item.location || '(위치없음)'}
                  {shortage && <ShortageMark shortage={shortage} />}
                </td>
                {/* 개수 — 찾은 수량 (대기면 빈칸). 차감 수량은 처리 칸에 */}
                <td style={{ ...tdCenter, fontWeight: 600 }}>
                  {item.picked_qty}
                </td>
                <td style={theme.table.td}><StatusCell item={item} /></td>
                <td style={tdCenter}>{item.box_no}</td>
                {onDelete && (
                  <td style={tdCenter}>
                    <button
                      type="button"
                      onClick={() => onDelete(item)}
                      disabled={deleteDisabled}
                      title="이 줄 삭제"
                      aria-label="이 줄 삭제"
                      style={{
                        border: 'none',
                        background: 'none',
                        color: theme.colors.danger,
                        fontSize: theme.fontSize.xl,
                        lineHeight: 1,
                        cursor: deleteDisabled ? 'not-allowed' : 'pointer',
                        opacity: deleteDisabled ? 0.4 : 1,
                      }}
                    >
                      ×
                    </button>
                  </td>
                )}
              </tr>
            )
          })}
          {items.length === 0 && (
            <tr>
              <td
                colSpan={COLUMNS.length + (onDelete ? 1 : 0)}
                style={{ padding: '40px', textAlign: 'center', color: theme.colors.textSecondary, fontSize: theme.fontSize.lg }}
              >
                이 카트에 줄이 없습니다. 사입 화면 [처리] › 출고 로 담아 주세요.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  </div>
))

OutboundCartTable.displayName = 'OutboundCartTable'

export default OutboundCartTable
