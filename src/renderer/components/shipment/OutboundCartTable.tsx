import React from 'react'
import type { OutboundCartItem, OutboundStockShortage } from '../../types/outboundCart'
import type { BoxView, BoxViewRow } from '../../services/shipmentCartBoxRules'
import { unboxedQtyOf } from '../../services/outboundCartRules'
import { theme } from '../../styles/theme'

/* ================================================================
   출고 카트의 줄 표 — 한 줄 = 바코드 × 재고 위치 배정 (순서 = line_seq)
   ================================================================ */

interface OutboundCartTableProps {
  /** 보는 범위(전체 · 미배정 · 박스)의 줄과 그 수량 */
  rows: BoxViewRow[]
  view: BoxView
  /** 지금 차감하면 재고가 모자란 줄 (줄 id → 부족 내용) */
  shortages: ReadonlyMap<string, OutboundStockShortage>
  /** 차감 전 카트에서만 준다 — 없으면 보기만 (선택 · 박스 배정 · 삭제가 없다) */
  actions?: OutboundCartTableActions
}

export interface OutboundCartTableActions {
  /** 다른 작업 중이면 모두 잠근다 */
  disabled: boolean
  checkedIds: ReadonlySet<string>
  /** 보이는 줄이 모두 체크돼 있는가 */
  allChecked: boolean
  onToggle: (itemId: string) => void
  onToggleAll: () => void
  onEditBoxes: (item: OutboundCartItem) => void
  onDelete: (item: OutboundCartItem) => void
}

// ── 열 정의 ─────────────────────────────────────────────────────────
const COLUMNS = [
  { key: 'barcode',  label: '바코드',     width: '12%', align: 'left' },
  { key: 'itemName', label: '상품명',     width: '20%', align: 'left' },
  { key: 'option',   label: '옵션명',     width: '14%', align: 'left' },
  { key: 'allocQty', label: '요청개수',   width: '7%',  align: 'center' },
  { key: 'size',     label: '쿠팡사이즈', width: '8%',  align: 'left' },
  { key: 'location', label: '위치',       width: '10%', align: 'left' },
  { key: 'qty',      label: '개수',       width: '6%',  align: 'center' },
  { key: 'status',   label: '처리',       width: '12%', align: 'left' },
  { key: 'boxes',    label: '출고박스',   width: '10%', align: 'left' },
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
// 출고박스 · 글
// ══════════════════════════════════════════════════════════════════

/** 박스 배분 — `1 ×2 · 2 ×1` + 남은 수량. 차감 전이고 찾은 수량이 있으면 눌러서 바꾼다 */
const BoxesCell: React.FC<{ item: OutboundCartItem; onEdit?: () => void; disabled?: boolean }> = ({
  item, onEdit, disabled,
}) => {
  const unboxedQty = unboxedQtyOf(item)
  const text = (
    <>
      {item.boxes.map((box, index) => (
        <React.Fragment key={box.box_no}>
          {index > 0 && ' · '}
          <span style={{ whiteSpace: 'nowrap' }}>{box.box_no} ×{box.qty}</span>
        </React.Fragment>
      ))}
      {unboxedQty > 0 && (
        <span style={{ marginLeft: item.boxes.length > 0 ? '6px' : 0, fontSize: theme.fontSize.xs, fontWeight: 700, color: theme.colors.warning, whiteSpace: 'nowrap' }}>
          미배정 {unboxedQty}
        </span>
      )}
    </>
  )
  if (!onEdit || (item.picked_qty ?? 0) === 0) return text
  return (
    <button
      type="button"
      onClick={onEdit}
      disabled={disabled}
      title="박스 배정 바꾸기"
      style={{
        padding: '4px 8px',
        border: `1px solid ${theme.colors.border}`,
        borderRadius: theme.radius.sm,
        backgroundColor: theme.colors.bgCard,
        font: 'inherit',
        color: 'inherit',
        textAlign: 'left',
        cursor: disabled ? 'not-allowed' : 'pointer',
      }}
    >
      {text}
    </button>
  )
}

/** 상품명 아래 글 — 🚀 출고요청(사입 화면) · 📝 메모(창고) */
const ItemNote: React.FC<{ mark: string; label: string; text: string; color: string }> = ({ mark, label, text, color }) => (
  <div title={label} style={{ marginTop: '2px', fontSize: theme.fontSize.xs, color }}>{mark} {text}</div>
)

/** '개수' 열의 이름 — 보는 범위의 수량 */
const qtyLabelOf = (view: BoxView): string => {
  if (view === 'all') return '개수'
  return view === 'unboxed' ? '미배정' : `📦${view} 개수`
}

function emptyTextOf(view: BoxView): string {
  return view === 'all'
    ? '이 카트에 줄이 없습니다. 사입 화면 [처리] › 출고 로 담아 주세요.'
    : '이 박스에 담긴 상품이 없습니다.'
}

// ══════════════════════════════════════════════════════════════════
// 표
// ══════════════════════════════════════════════════════════════════

const OutboundCartTable: React.FC<OutboundCartTableProps> = React.memo(({
  rows, view, shortages, actions,
}) => (
  <div style={theme.table.container}>
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: theme.fontSize.base }}>
        {/* ── 테이블 헤더 ──────────────────────────────────────── */}
        <thead style={theme.table.thead}>
          <tr>
            {actions && (
              <th style={{ ...theme.table.th, width: '36px' }}>
                <input
                  type="checkbox"
                  aria-label="보이는 줄 모두 선택"
                  checked={actions.allChecked}
                  onChange={actions.onToggleAll}
                  disabled={actions.disabled || rows.length === 0}
                />
              </th>
            )}
            {COLUMNS.map((column) => (
              <th key={column.key} style={{ ...theme.table.th, width: column.width, textAlign: column.align }}>
                {column.key === 'qty' ? qtyLabelOf(view) : column.label}
              </th>
            ))}
            {actions && <th style={theme.table.th} aria-label="삭제" />}
          </tr>
        </thead>

        {/* ── 테이블 바디 ──────────────────────────────────────── */}
        <tbody style={{ backgroundColor: theme.colors.bgCard }}>
          {rows.map(({ item, qty }) => {
            const shortage = shortages.get(item.id)
            return (
              <tr
                key={item.id}
                style={shortage ? { ...theme.table.tr, backgroundColor: theme.colors.dangerLight } : theme.table.tr}
              >
                {actions && (
                  <td style={theme.table.td}>
                    <input
                      type="checkbox"
                      aria-label={`${item.barcode} 선택`}
                      checked={actions.checkedIds.has(item.id)}
                      onChange={() => actions.onToggle(item.id)}
                      disabled={actions.disabled}
                    />
                  </td>
                )}
                <td style={theme.table.td}>{item.barcode}</td>
                <td style={theme.table.td}>
                  {item.item_name || '-'}
                  {item.ship_note && (
                    <ItemNote mark="🚀" label="출고요청 (사입 화면)" text={item.ship_note} color={theme.colors.primaryHover} />
                  )}
                  {item.memo && (
                    <ItemNote mark="📝" label="창고 메모 (모바일)" text={item.memo} color={theme.colors.textSecondary} />
                  )}
                </td>
                <td style={theme.table.td}>{item.option_name || '-'}</td>
                <td style={tdCenter}>{item.alloc_qty}</td>
                <td style={theme.table.td}>{item.coupang_shipment_size || '-'}</td>
                <td style={theme.table.td}>
                  {item.location || '(위치없음)'}
                  {shortage && <ShortageMark shortage={shortage} />}
                </td>
                {/* 개수 — 전체는 찾은 수량(대기면 빈칸), 박스 · 미배정은 그 수량. 차감 수량은 처리 칸에 */}
                <td style={{ ...tdCenter, fontWeight: 600 }}>
                  {qty}
                </td>
                <td style={theme.table.td}><StatusCell item={item} /></td>
                <td style={theme.table.td}>
                  <BoxesCell
                    item={item}
                    onEdit={actions && (() => actions.onEditBoxes(item))}
                    disabled={actions?.disabled}
                  />
                </td>
                {actions && (
                  <td style={tdCenter}>
                    <button
                      type="button"
                      onClick={() => actions.onDelete(item)}
                      disabled={actions.disabled}
                      title="이 줄 삭제"
                      aria-label="이 줄 삭제"
                      style={{
                        border: 'none',
                        background: 'none',
                        color: theme.colors.danger,
                        fontSize: theme.fontSize.xl,
                        lineHeight: 1,
                        cursor: actions.disabled ? 'not-allowed' : 'pointer',
                        opacity: actions.disabled ? 0.4 : 1,
                      }}
                    >
                      ×
                    </button>
                  </td>
                )}
              </tr>
            )
          })}
          {rows.length === 0 && (
            <tr>
              <td
                colSpan={COLUMNS.length + (actions ? 2 : 0)}
                style={{ padding: '40px', textAlign: 'center', color: theme.colors.textSecondary, fontSize: theme.fontSize.lg }}
              >
                {emptyTextOf(view)}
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
