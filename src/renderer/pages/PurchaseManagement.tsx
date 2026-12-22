/* ================================================================
   사입관리 (PurchaseManagement) — 렌더링 컴포넌트
   - 로직은 usePurchaseManagement 훅에서 관리
   ================================================================ */

import React, { useState, useEffect, useRef, useCallback } from 'react'
import './PurchaseManagement.css'
import {
  usePurchaseManagement,
  COLUMNS,
  PAGE_SIZE_OPTIONS,
  INPUT_RESET_OPTIONS,
  makeReturnKey,
  type EditableField,
} from './usePurchaseManagement'
import type { RgItem, ProductDetailTab } from '../types/purchase'
import ProductDetailPanel from '../components/purchase/ProductDetailPanel'
import OrderModal from '../components/purchase/OrderModal'
import UploadProgressModal from '../components/UploadProgressModal'
import PasswordConfirmModal from '../components/common/PasswordConfirmModal'
import CartSelectModal from '../components/common/CartSelectModal'
import LabelPrintModal from '../components/label/LabelPrintModal'
import { usePurchaseLabel } from '../components/purchase/usePurchaseLabel'
import OutboundAllocModal from '../components/purchase/OutboundAllocModal'
import { useOutboundCart } from '../components/purchase/useOutboundCart'
import DropdownMenu, {
  DropdownItem,
  DropdownSubmenu,
  DropdownSection,
} from '../components/common/DropdownMenu'
import BulkPriceModal from '../components/purchase/BulkPriceModal'
import ProductScopeToggle from '../components/purchase/ProductScopeToggle'
import UnsavedChangesGuard from '../components/common/UnsavedChangesGuard'

// ── 상수: 조회수 변동 색상 ────────────────────────────────────
const VIEW_DIFF_THRESHOLD = 10
const COLOR_INCREASE = '#EF4444'  // 빨강 (증가)
const COLOR_DECREASE = '#3B82F6'  // 파랑 (감소)

// ── 상수: 툴바 드롭박스 라벨 ──────────────────────────────────
//   트리거에 현재 선택값을 표시하기 위한 매핑.
//   (activeFilter 는 단일 값이라 '필터'/'기타' 중 한쪽만 활성 표시된다)

/** [기준] 정렬 키 → 표시명 */
const SORT_LABELS: Record<string, string> = {
  sales:      '판매량',
  period_sales: '기간판매량',
  storage:    '보관료',
  stock:      '재고량',
  return_qty: '반품',
  views:      'View',
  view_speed: 'View 속도',
}

/** [필터] 수량 컬럼 필터 키 → 표시명 */
const QTY_FILTER_LABELS: Record<string, string> = {
  input:  '입력',
  order:  '주문',
  in_qty: '출고',
  out_qty: '반출',
  warehouse: '창고 재고',
  c_stock: 'C.재고',
  personal: '개인',
}

/** 조회수 열 — 헤더 hover 시 해당 날짜를 보여준다 */
const VIEW_COLUMN_KEYS = new Set(['v1', 'v2', 'v3', 'v4', 'v5'])

/** 툴팁이 화면 왼쪽 밖으로 나갈 수 있는 x 좌표 — 이보다 왼쪽이면 오른쪽에 띄운다 */
const TOOLTIP_FLIP_X = 200

/** [기타] 필터 키 → 표시명 */
const ETC_FILTER_LABELS: Record<string, string> = {
  no_barcode: 'NO 바코드',
  note:       '📌',
}

// ══════════════════════════════════════════════════════════════════
// CellBadge — 셀 내 값 강조용 배지 컴포넌트
// - gray-label : 창고 열 (연회색 배경 라벨)
// - green-label: 창고 열 (출고 입력 시 연초록 배경 라벨)
// - blue-label : 추천 열 (연파랑 배경 라벨)
// - blue-circle: C.재고 열 (파랑 테두리 동그라미)
// ══════════════════════════════════════════════════════════════════

type BadgeVariant = 'gray-label' | 'green-label' | 'blue-label' | 'blue-circle'

const BADGE_STYLES: Record<BadgeVariant, React.CSSProperties> = {
  'gray-label': {
    display: 'inline-block',
    padding: '1px 8px',
    borderRadius: '4px',
    background: '#F3F4F6',
    color: '#374151',
    fontSize: '12px',
    fontWeight: 500,
  },
  'green-label': {
    display: 'inline-block',
    padding: '1px 8px',
    borderRadius: '4px',
    background: '#DCFCE7',
    color: '#15803D',
    fontSize: '12px',
    fontWeight: 500,
  },
  'blue-label': {
    display: 'inline-block',
    padding: '1px 8px',
    borderRadius: '4px',
    background: '#EFF6FF',
    color: '#3B82F6',
    fontSize: '12px',
    fontWeight: 500,
  },
  'blue-circle': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '20px',
    height: '20px',
    padding: '0 4px',
    borderRadius: '999px',
    border: '1px solid #3B82F6',
    color: '#3B82F6',
    fontSize: '11px',
    fontWeight: 600,
    boxSizing: 'border-box',
  },
}

const CellBadge: React.FC<{
  variant: BadgeVariant
  children: React.ReactNode
}> = ({ variant, children }) => (
  <span style={BADGE_STYLES[variant]}>{children}</span>
)

/**
 * 조회수 V열 색상 결정 헬퍼
 * - 현재 V와 이전 V를 비교하여 차이가 ±10 초과 시 색상 반환
 * - V1(dateIdx=0)은 비교 대상 없음 → undefined
 * - 이전 V 데이터 없음 → undefined (기본색 유지)
 */
const getViewDiffColor = (
  current: number,
  dateIdx: number,
  itemViews: Map<string, number> | undefined,
  recentDates: string[],
): string | undefined => {
  if (dateIdx === 0 || !itemViews) return undefined

  const prevDate = recentDates[dateIdx - 1]
  if (!prevDate) return undefined

  const prev = itemViews.get(prevDate)
  if (prev == null) return undefined

  const diff = current - prev
  if (diff > VIEW_DIFF_THRESHOLD) return COLOR_INCREASE
  if (diff < -VIEW_DIFF_THRESHOLD) return COLOR_DECREASE
  return undefined
}

// ══════════════════════════════════════════════════════════════════
// 인라인 편집 입력 — draft 를 지역 상태로 보관
//   페이지 상태로 두면 글자마다 표 전체(수천 셀)가 리렌더되어 느려진다.
//   확정(Enter/blur) 시에만 상위로 값을 올린다.
// ══════════════════════════════════════════════════════════════════

interface CellInputProps {
  /** 편집 시작 시점의 값 */
  initial: string
  /** 숫자만 허용할지 */
  numeric?: boolean
  /** 확정 — move: -1 위 행, 1 아래 행, 0 이동 없음 */
  onCommit: (draft: string, move: -1 | 0 | 1) => void
}

const CellInput: React.FC<CellInputProps> = ({ initial, numeric = false, onCommit }) => {
  const [draft, setDraft] = useState(initial)
  // Enter 로 확정한 뒤에는 blur 가 또 확정하지 않도록 잠근다
  const committed = useRef(false)

  return (
    <input
      className="purchase-input-cell"
      type="text"
      inputMode={numeric ? 'numeric' : undefined}
      autoFocus
      value={draft}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        if (!numeric || e.target.value === '' || /^\d+$/.test(e.target.value)) {
          setDraft(e.target.value)
        }
      }}
      onBlur={() => {
        if (committed.current) return
        committed.current = true
        onCommit(draft, 0)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter') return
        e.preventDefault()
        committed.current = true
        onCommit(draft, e.shiftKey ? -1 : 1)
      }}
    />
  )
}

// ══════════════════════════════════════════════════════════════════
// 표 한 행 — React.memo 로 변경된 행만 다시 그린다
//   props 는 전부 안정적인 참조여야 memo 가 동작한다:
//   · item          → 편집 시 해당 행만 새 객체로 교체됨
//   · renderCell    → 페이지에서 useCallback (편집 상태에 의존하지 않음)
//   · 핸들러들      → 훅에서 useCallback
// ══════════════════════════════════════════════════════════════════

interface PurchaseRowProps {
  item: RgItem
  rowId: string
  isSelected: boolean
  isDisabled: boolean
  /** 이 행에서 편집 중인 숫자 필드 (없으면 null) */
  editingField: EditableField | null
  /** 이 행의 노트를 편집 중인지 */
  isEditingNote: boolean
  renderCell: (col: typeof COLUMNS[number], item: RgItem) => React.ReactNode
  onSelect: (rowId: string, checked: boolean) => void
  onProductClick: (item: RgItem, tab?: ProductDetailTab) => void
  onCellClick: (itemId: string, field: EditableField) => void
  onCellCommit: (
    itemId: string, field: EditableField,
    currentValue: number | null, draft: string, move: -1 | 0 | 1,
  ) => void
  onNoteClick: (itemId: string) => void
  onNoteCommit: (
    itemId: string, currentValue: string | null, draft: string, move: -1 | 0 | 1,
  ) => void
}

const PurchaseRow = React.memo<PurchaseRowProps>(({
  item, rowId, isSelected, isDisabled, editingField, isEditingNote,
  renderCell, onSelect, onProductClick, onCellClick, onCellCommit, onNoteClick, onNoteCommit,
}) => (
  <tr className={isDisabled ? 'purchase-row-disabled' : undefined}>
    <td>
      <input
        type="checkbox"
        className="purchase-checkbox"
        checked={isSelected}
        onChange={(e) => onSelect(rowId, e.target.checked)}
      />
    </td>
    {COLUMNS.map((c) => {
      const cls = [
        c.isProduct && 'col-product',
        c.isInput && 'col-input',
        c.colClass,
        c.borderLeft && 'col-border-left',
      ].filter(Boolean).join(' ')

      // ── 편집 가능 셀은 행이 직접 처리 (renderCell 은 표시 전용) ──
      let content: React.ReactNode
      if (c.editable && editingField === c.key) {
        const field = c.key as EditableField
        const current = (item[field] ?? null) as number | null
        content = (
          <CellInput
            initial={current != null ? String(current) : ''}
            numeric
            onCommit={(draft, move) => onCellCommit(item.id!, field, current, draft, move)}
          />
        )
      } else if (c.editableText && isEditingNote) {
        content = (
          <CellInput
            initial={item.note ?? ''}
            onCommit={(draft, move) => onNoteCommit(item.id!, item.note ?? null, draft, move)}
          />
        )
      } else {
        content = renderCell(c, item)
      }

      // '주문' 열 — 값이 있을 때만 [주문상황] 탭으로 연다 (빈 칸은 클릭 대상 아님)
      const opensOrders = !!c.opensOrderStatus && item.order_qty != null && item.order_qty !== 0

      return (
        <td
          key={c.key}
          className={cls}
          onClick={
            c.isProduct
              ? () => onProductClick(item)
              : opensOrders
                ? () => onProductClick(item, 'orders')
              : c.editable
                ? () => { if (editingField !== c.key) onCellClick(item.id!, c.key as EditableField) }
                : c.editableText
                  ? () => { if (!isEditingNote) onNoteClick(item.id!) }
                  : undefined
          }
          style={c.isProduct || opensOrders || c.editable || c.editableText ? { cursor: 'pointer' } : undefined}
          title={opensOrders ? '주문상황 보기' : undefined}
        >
          {content}
        </td>
      )
    })}
  </tr>
))
PurchaseRow.displayName = 'PurchaseRow'

const PurchaseManagement: React.FC = () => {
  const {
    searchValue,
    setSearchValue,
    searchMode,
    setSearchMode,
    handleSearch,
    handleSearchClear,
    loading,
    currentPage,
    filteredCount,
    totalPages,
    startIdx,
    pageItems,
    activeFilter,
    handleFilterToggle,
    productScope,
    setProductScope,
    sort,
    setSortDir,
    salesPeriod,
    setSalesPeriod,
    statusFilter,
    setStatusFilter,
    resetting,
    updating,
    updateProgress,
    handleReset,
    handleUpdate,
    isUploading,
    uploadProgress,
    uploadStatus,
    rgExcelInputRef,
    handleRgExcelUpload,
    shipmentSizeExcelInputRef,
    handleShipmentSizeExcelUpload,
    barcodeExcelInputRef,
    handleBarcodeExcel,
    barcodesyncing,
    barcodeSyncProgress,
    handleBarcodeSync,
    handleViewsConsole,
    viewsCsvInputRef,
    handleViewsCsvClick,
    handleViewsCsvUpload,
    viewsDateModalOpen,
    setViewsDateModalOpen,
    viewsDateValue,
    setViewsDateValue,
    handleViewsDateConfirm,
    filteredItems,
    selectedIds,
    handleSelectAll,
    handleSelectRow,
    editingCell,
    handleCellClick,
    handleCellBlur,
    editingNoteId,
    handleNoteClick,
    handleNoteBlur,
    pendingNotes,
    saveDetailNote,
    saveDetailPrice,
    pendingEdits,
    saving,
    handleSaveInputs,
    resettingInputs,
    handleResetInputs,
    applyInQtyUpdates,
    detailPanelOpen,
    setDetailPanelOpen,
    detailItem,
    detailTab,
    handleProductClick,
    handlePageChange,
    getPageNumbers,
    getItemData,
    isNotItemWinner,
    viewsDataMap,
    recentViewDates,
    isOrderLoading,
    loadOrderDelta,
    bulkRunning,
    bulkProgress,
    handleBulkPrice,
    handleBulkSale,
    statusSaving,
    handleBulkItemStatus,
    warehouseQtyMap,
    returnAggMap,
    copying,
    handleCopy,
    exporting,
    handleExcelExport,
    pageSize,
    setPageSize,
    orderSending,
    orderSendModalOpen,
    setOrderSendModalOpen,
    handleOrderSend,
    handleConfirmOrderSend,
    carts,
    cartsLoading,
    orderSendCount,
    personalOrderQtyMap,
    periodSalesMap,
    periodSalesInputRef,
    handlePeriodSalesUpload,
  } = usePurchaseManagement()

  // ── [라벨] 체크한 행 → 라벨출력 모달 (장수 입력 · 라벨 설정 템플릿으로 인쇄) ──
  const purchaseLabel = usePurchaseLabel(filteredItems, selectedIds)

  // ── 저장되지 않은 변경 (입력/노트) ─────────────────────────────
  const pendingCount = pendingEdits.size + pendingNotes.size

  // ── [처리] › 출고 — '출고' 수량 → 재고 위치 배정 → 출고 카트 ──
  const outbound = useOutboundCart(filteredItems, pendingCount, applyInQtyUpdates)

  // ── 주문 모달 open 상태 ─────────────────────────────────────
  const [orderModalOpen, setOrderModalOpen] = useState(false)

  // ── 리셋 확인 모달 (비밀번호 재확인) ────────────────────────
  const [resetModalOpen, setResetModalOpen] = useState(false)

  // ── 일괄 가격수정 모달 ───────────────────────────────────────
  const [bulkPriceModalOpen, setBulkPriceModalOpen] = useState(false)

  // ── 조회수(V1~V5) 헤더 hover 툴팁 ───────────────────────────
  //   마우스 위치 기준 왼쪽에 '열 이름 · 날짜' 를 띄운다.
  const [headerTip, setHeaderTip] = useState<{ x: number; y: number; text: string } | null>(null)

  // ── 테이블 풀스크린 토글 (🔍 버튼) ──────────────────────────
  //   활성 시 .purchase-table-section.fullscreen 으로 viewport 전체 덮음
  //   Esc 키 종료 — 활성 상태일 때만 리스너 등록
  const [isTableFullscreen, setIsTableFullscreen] = useState(false)
  useEffect(() => {
    if (!isTableFullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsTableFullscreen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [isTableFullscreen])

  // ── Ctrl/Cmd + S → [저장] 실행 ───────────────────────────────
  //   브라우저 기본 저장 다이얼로그를 막고, 저장 버튼과 동일 조건일 때만 실행.
  //   최신 상태를 ref 로 참조해 리스너는 1회만 등록.
  const saveShortcutRef = useRef<() => void>(() => {})
  saveShortcutRef.current = () => {
    if (!saving && (pendingEdits.size > 0 || pendingNotes.size > 0)) {
      handleSaveInputs()
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveShortcutRef.current()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // ── 셀 렌더링 ──────────────────────────────────────────────
  // ── 편집 확정 핸들러 (확정 + 다음/이전 행 이동) ─────────────
  //   pageItems 는 매 렌더 새 배열이라 ref 로 읽어 콜백 identity 를 고정한다.
  const pageItemsRef = useRef(pageItems)
  pageItemsRef.current = pageItems

  const handleCellCommit = useCallback((
    itemId: string, field: EditableField,
    currentValue: number | null, draft: string, move: -1 | 0 | 1,
  ) => {
    handleCellBlur(itemId, field, currentValue, draft)
    if (move === 0) return
    const list = pageItemsRef.current
    const i = list.findIndex((p) => p.id === itemId)
    const target = list[i + move]
    if (target?.id) handleCellClick(target.id, field)
  }, [handleCellBlur, handleCellClick])

  const handleNoteCommit = useCallback((
    itemId: string, currentValue: string | null, draft: string, move: -1 | 0 | 1,
  ) => {
    handleNoteBlur(itemId, currentValue, draft)
    if (move === 0) return
    const list = pageItemsRef.current
    const i = list.findIndex((p) => p.id === itemId)
    const target = list[i + move]
    if (target?.id) handleNoteClick(target.id)
  }, [handleNoteBlur, handleNoteClick])

  //   편집 상태에 의존하지 않는 '표시 전용' 렌더러.
  //   여기서 editingCell 을 참조하면 편집할 때마다 모든 행이 리렌더된다.
  const renderCell = useCallback((col: typeof COLUMNS[number], item: RgItem) => {
    const data = getItemData(item)

    switch (col.key) {
      /* ── 상품정보 열 ──────────────────────────────────────── */
      case 'product':
        return (
          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {isNotItemWinner(item) && (
              <span
                style={{
                  width: '7px',
                  height: '7px',
                  borderRadius: '50%',
                  backgroundColor: '#EF4444',
                  flexShrink: 0,
                }}
                title="아이템위너 아님"
              />
            )}
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {item.seller_product_name || '-'}
              {item.option_name ? `, ${item.option_name}` : ''}
            </span>
          </span>
        )

      /* ── 편집 가능 열 (입력 / 출고 / 반출) ─────────────── */
      case 'input':
        return <span>{item.input ?? ''}</span>
      case 'in_qty':
        return <span>{item.in_qty ?? ''}</span>
      case 'out_qty':
        return <span>{item.out_qty ?? ''}</span>

      /* ── 카트 열(🛒): si_rg_items.cart_qty (선택 카트 합) ── */
      case 'cart': {
        const v = item.cart_qty
        if (v == null || v === 0) return ''
        return v.toLocaleString()
      }

      /* ── 주문 열: si_rg_items.order_qty (주문 🔗 적용 시 영속화된 net) ── */
      case 'order': {
        const v = item.order_qty
        if (v == null || v === 0) return ''
        return v.toLocaleString()
      }

      /* ── JOIN 컬럼: si_rg_item_data 필드 ────────────────── */
      case 'c_in':
        // C.in: 일반 텍스트 (배경 없음)
        return data?.pending_inbounds ? data.pending_inbounds.toLocaleString() : ''
      case 'c_stock': {
        // C.재고: 파란 테두리 동그라미
        const v = data?.orderable_qty
        return v ? <CellBadge variant="blue-circle">{v.toLocaleString()}</CellBadge> : ''
      }

      /* ── 창고 열: si_stocks.qty 합산 (barcode 기준) ────── */
      case 'warehouse': {
        const bc = item.barcode
        if (!bc) return ''
        const qty = warehouseQtyMap.get(bc)
        if (!qty) return ''
        // 출고(in_qty) 입력값이 있으면 초록 라벨, 없으면 회색 라벨
        const hasInQty = item.in_qty != null && item.in_qty > 0
        return (
          <CellBadge variant={hasInQty ? 'green-label' : 'gray-label'}>
            {qty.toLocaleString()}
          </CellBadge>
        )
      }

      case 'd7':
        return data?.recent_sales_qty_7d ? data.recent_sales_qty_7d.toLocaleString() : ''
      case 'd30':
        return data?.recent_sales_qty_30d ? data.recent_sales_qty_30d.toLocaleString() : ''
      case 'recommend': {
        const qty = data?.recommended_inbound_qty
        if (!qty) return ''
        // 1보다 클 때만 파란 배경 라벨로 강조
        return qty > 1
          ? <CellBadge variant="blue-label">{qty.toLocaleString()}</CellBadge>
          : qty.toLocaleString()
      }
      case 'storage': {
        const fee = data?.monthly_storage_fee
        if (!fee) return ''
        return <span style={{ color: '#EF4444' }}>{fee.toLocaleString()}</span>
      }

      /* ── 개인 열 (개인주문 출고 예정 수량, barcode 기준) ────
         결제완료·상품준비중 행의 shipping_count 합. 취소·출고중지 제외.
         바코드가 없는 상품은 개인주문과 이어질 수 없으므로 빈칸. */
      case 'personal_order': {
        const bc = item.barcode
        if (!bc) return ''
        const qty = personalOrderQtyMap.get(bc)
        if (!qty) return ''
        return (
          <span title="개인주문 결제완료·상품준비중 출고 예정 수량" style={{ fontWeight: 600 }}>
            {qty.toLocaleString()}
          </span>
        )
      }

      /* ── 기간 열 (기간판매량 = 판매자배송 + 로켓그로스) ─────
         hover 시 판매방식별 내역을 툴팁으로 보여준다. */
      case 'period': {
        const ps = item.vendor_item_id ? periodSalesMap.get(item.vendor_item_id) : undefined
        if (!ps) return ''
        const total = ps.seller + ps.rocket
        if (total <= 0) return ''
        return (
          <span title={`판매자 ${ps.seller} + 로켓 ${ps.rocket}`} style={{ fontWeight: 600 }}>
            {total.toLocaleString()}
          </span>
        )
      }

      /* ── 반품 열 (반품 재고 수량) ───────────────────────────
         반품 행은 Option ID 가 새로 발급돼 ID 매칭이 불가하므로
         상품명+옵션명으로 집계한 returnAggMap 에서 찾는다. */
      case 'return_qty': {
        const agg = returnAggMap.get(makeReturnKey(item.seller_product_name, item.option_name))
        if (!agg?.qty) return ''
        return <span style={{ color: '#7C3AED', fontWeight: 600 }}>{agg.qty.toLocaleString()}</span>
      }

      /* ── 조회수 V1~V5 (최근 5개 날짜, V1=가장 오래된, V5=최근) ──
         이전 V와 비교: diff > +10 → 빨강, diff < -10 → 파랑, ±10 이내 → 기본색 */
      case 'v1': case 'v2': case 'v3': case 'v4': case 'v5': {
        const dateIdx = Number(col.key[1]) - 1
        const date = recentViewDates[dateIdx]
        if (!date) return ''

        const itemViews = viewsDataMap.get(item.seller_product_id)
        const views = itemViews?.get(date)
        if (views == null) return ''

        // ── 이전 V 대비 색상 결정 (V1은 비교 대상 없음) ──
        const color = getViewDiffColor(views, dateIdx, itemViews, recentViewDates)

        return color
          ? <span style={{ color }}>{views.toLocaleString()}</span>
          : views.toLocaleString()
      }

      /* ── 기타 ────────────────────────────���───────────────── */
      /* ── 노트(메모): 표시 전용 (편집 입력은 PurchaseRow 담당) ── */
      case 'note':
        return <span>{item.note ?? ''}</span>

      default:
        return ''
    }
  }, [getItemData, isNotItemWinner, warehouseQtyMap, viewsDataMap, recentViewDates, returnAggMap, periodSalesMap, personalOrderQtyMap])

  // ══════════════════════════════════════════════════════════════
  // 렌더링
  // ══════════════════════════════════════════════════════════════

  // ── 드롭박스 트리거 진행 상태 라벨 ────────────────────────────
  //   실행 버튼이 드롭박스 안으로 들어가면 진행 문구가 가려지므로,
  //   진행 중인 작업을 트리거 라벨에 그대로 노출한다.
  const prepLabel =
    updating         ? (updateProgress || '업데이트 중...')
    : isOrderLoading ? '주문 로딩...'
    : barcodesyncing ? (barcodeSyncProgress || '바코드 연동 중...')
    : '준비'

  const processLabel =
    orderSending         ? '전송 중...'
    : copying            ? '복사 중...'
    : outbound.preparing ? '배정 계산 중...'
    : '처리'

  return (
    <div className="purchase-container">

      {/* ── 저장 안 한 변경이 있으면 페이지 이탈·창 닫기 시 경고 ── */}
      <UnsavedChangesGuard
        when={pendingCount > 0}
        count={pendingCount}
        onSave={handleSaveInputs}
      />

      {/* ── 상단 버튼 영역: 좌측 업데이트·리셋 | 우측 준비·라벨·xlsx·엑셀·처리 ── */}
      <div className="purchase-top-actions">
        <div className="purchase-toolbar-left">
          <h1 className="purchase-title">로켓그로스 사입</h1>

          {/* ── 리셋 (비밀번호 확인 후 실행) — 타이틀 옆에 배치 ── */}
          <button
            className="purchase-btn purchase-reset-btn"
            onClick={() => setResetModalOpen(true)}
            disabled={resetting}
            title="사입 데이터 초기화 (비밀번호 확인 필요)"
          >
            {resetting ? (updateProgress || '리셋 중...') : '리셋'}
          </button>
        </div>
        <div className="purchase-toolbar-right">
          {/* ── [준비] 데이터 채우기 ─────────────────────────────
               업데이트 / 주문🔗 · 구분선 · 바코드 연결 / 조회수 */}
          <DropdownMenu label={prepLabel} align="right" hasSubmenu>
            <DropdownItem onClick={handleUpdate} disabled={updating}>
              업데이트
            </DropdownItem>

            <DropdownItem
              onClick={() => setOrderModalOpen(true)}
              disabled={isOrderLoading}
              title="주문 조회 조건 설정"
            >
              주문 🔗
            </DropdownItem>

            <div className="dropdown-divider" role="separator" />

            {/* 바코드 연결 — api / xlsx */}
            <DropdownSubmenu label="바코드 연결">
              <DropdownItem onClick={handleBarcodeSync} disabled={barcodesyncing}>
                {barcodesyncing ? (barcodeSyncProgress || '연동 중...') : 'api'}
              </DropdownItem>
              <label className="dropdown-item" style={{ cursor: 'pointer' }}>
                xlsx
                <input
                  ref={barcodeExcelInputRef}
                  type="file"
                  accept=".xlsx,.xls"
                  style={{ display: 'none' }}
                  onChange={handleBarcodeExcel}
                />
              </label>
            </DropdownSubmenu>

            {/* 조회수 — 콘솔 / csv 업로드 */}
            <DropdownSubmenu label="조회수">
              <DropdownItem onClick={handleViewsConsole}>콘솔</DropdownItem>
              <DropdownItem onClick={handleViewsCsvClick}>csv 업로드</DropdownItem>
              <input
                ref={viewsCsvInputRef}
                type="file"
                accept=".csv"
                style={{ display: 'none' }}
                onChange={handleViewsCsvUpload}
              />
            </DropdownSubmenu>
          </DropdownMenu>

          {/* ── [라벨] 체크한 행의 라벨 출력 (장수는 모달에서 입력) ───── */}
          <button
            type="button"
            className="dropdown-trigger"
            onClick={() => void purchaseLabel.openLabelPrint()}
            disabled={selectedIds.size === 0 || purchaseLabel.preparing}
            title="체크한 행의 라벨을 [라벨 설정] 템플릿으로 출력"
          >
            {purchaseLabel.preparing
              ? '라벨 준비 중...'
              : `라벨${selectedIds.size > 0 ? ` (${selectedIds.size})` : ''}`}
          </button>

          {/* ── [xlsx] 엑셀 업로드 모음 ──────────────────────────── */}
          <DropdownMenu label="xlsx" align="right">
            <label className="dropdown-item" style={{ cursor: 'pointer' }}>
              기간판매량
              <input
                ref={periodSalesInputRef}
                type="file"
                accept=".xlsx,.xls"
                style={{ display: 'none' }}
                onChange={handlePeriodSalesUpload}
              />
            </label>

            <label className="dropdown-item" style={{ cursor: 'pointer' }}>
              RG 재고
              <input
                ref={rgExcelInputRef}
                type="file"
                accept=".xlsx,.xls"
                style={{ display: 'none' }}
                onChange={handleRgExcelUpload}
              />
            </label>

            {/* si_coupang_shipment_size upsert */}
            <label className="dropdown-item" style={{ cursor: 'pointer' }}>
              쉽먼트 사이즈
              <input
                ref={shipmentSizeExcelInputRef}
                type="file"
                accept=".xlsx,.xls"
                style={{ display: 'none' }}
                onChange={handleShipmentSizeExcelUpload}
              />
            </label>
          </DropdownMenu>

          {/* ── [엑셀] A~J 양식 다운로드 ────────────────────────── */}
          <button
            className="purchase-btn"
            onClick={handleExcelExport}
            disabled={exporting}
            title="지정 양식(등록상품id·옵션id·노출ID·barcode·일반옵션id·쿠팡사이즈·상품명·옵션명)으로 엑셀 다운로드"
          >
            {exporting ? '생성 중...' : '엑셀'}
          </button>

          {/* ── [처리] 입력한 수량 내보내기 ─────────────────────
               주문(입력 > 0): 장바구니 / 복사 · 출고(출고 > 0): 출고 카트 */}
          <DropdownMenu label={processLabel} align="right" hasSubmenu>
            <DropdownSubmenu label="주문">
              <DropdownItem
                onClick={handleOrderSend}
                disabled={orderSending}
                title="입력 값이 있는 행을 ft_cart_items 로 전송"
              >
                장바구니
              </DropdownItem>
              <DropdownItem
                onClick={handleCopy}
                disabled={copying}
                title="입력 수량이 있는 행을 구글 시트용 TSV로 클립보드 복사"
              >
                복사
              </DropdownItem>
            </DropdownSubmenu>
            <DropdownItem
              onClick={() => void outbound.openOutbound()}
              disabled={outbound.preparing}
              title="'출고' 수량이 있는 행을 재고 위치에 배정해 출고 카트에 담기"
            >
              출고
            </DropdownItem>
          </DropdownMenu>
        </div>
      </div>

      {/* ── 검색 영역 (검색모드 드롭박스 + 검색 입력폼, 가운데) ──── */}
      <div className="purchase-search-row">
        {/* ── 검색 모드: 상품검색 / 노트검색 (테두리·배경 없는 드롭박스) ── */}
        <DropdownMenu
          label={`${searchMode === 'note' ? '노트검색' : '상품검색'} ▾`}
          triggerClassName="purchase-search-mode-trigger"
        >
          <DropdownItem
            className={searchMode === 'product' ? 'active' : ''}
            onClick={() => setSearchMode('product')}
          >
            상품검색
          </DropdownItem>
          <DropdownItem
            className={searchMode === 'note' ? 'active' : ''}
            onClick={() => setSearchMode('note')}
          >
            노트검색
          </DropdownItem>
        </DropdownMenu>

        <div className="purchase-search-bar">
        <input
          className="purchase-search-input"
          type="text"
          placeholder={
            searchMode === 'note'
              ? '노트(메모) 내용으로 검색 (콤마·여러 줄 붙여넣기로 다중 검색)'
              : '상품명, 바코드 또는 ID로 검색 (콤마·여러 줄 붙여넣기로 다중 검색)'
          }
          value={searchValue}
          onChange={(e) => {
            setSearchValue(e.target.value)
            if (e.target.value === '') handleSearchClear()
          }}
          onPaste={(e) => {
            // 구글 시트 세로 복사 = 개행 구분. 단일 라인 input 은 개행을 버리므로
            // 붙여넣기 시점에 개행/탭을 콤마로 변환해 다중 검색어로 보존한다.
            const text = e.clipboardData.getData('text')
            if (/[\n\r\t]/.test(text)) {
              e.preventDefault()
              const joined = text
                .split(/[\n\r\t]+/)
                .map((s) => s.trim())
                .filter(Boolean)
                .join(', ')
              setSearchValue(joined)
            }
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') handleSearch() }}
        />
        </div>
      </div>

      {/* ── 테이블 영역 (풀스크린 시 바로 위 툴바까지 함께 유지) ── */}
      <div className={`purchase-table-area${isTableFullscreen ? ' fullscreen' : ''}`}>
      {/* ── 필터 툴바 (좌: 필터, 우: 저장) ──────────────────── */}
      <div className="purchase-table-toolbar">
        <div className="purchase-toolbar-left">
          {/* ── 페이지 크기 선택 (드롭다운) ─────────────────── */}
          <div className="purchase-dropdown">
            <button className="purchase-filter-btn">{pageSize}개씩</button>
            <div className="purchase-dropdown-menu">
              {PAGE_SIZE_OPTIONS.map((n) => (
                <button
                  key={n}
                  className="purchase-dropdown-item"
                  onClick={() => setPageSize(n)}
                >
                  {n}개
                </button>
              ))}
            </div>
          </div>

          {/* ── [기준] 정렬 드롭박스 ─────────────────────────
               판매량 / 기간판매량 / 보관료 / 재고량 / 반품 / View / View 속도 를 하위 플라이아웃으로 묶고,
               각 기준 안에서 전체·오름차순·내림차순을 선택한다. */}
          <DropdownMenu
            label={`기준${SORT_LABELS[sort?.key ?? ''] ? ` · ${SORT_LABELS[sort!.key]}${sort!.key === 'sales' ? `(${salesPeriod === '30d' ? '30일' : '7일'})` : ''} ${sort!.dir === 'desc' ? '▼' : '▲'}` : ''}`}
            triggerClassName={`purchase-sort-trigger${sort ? ' active' : ''}`}
            hasSubmenu
          >
            {/* 판매량 — 기간(7/30일) 선택이 추가로 필요 */}
            <DropdownSubmenu
              label="판매량"
              className={sort?.key === 'sales' ? 'active' : ''}
            >
              <DropdownItem className={sort?.key !== 'sales' ? 'active' : ''} onClick={() => setSortDir('sales', null)}>전체</DropdownItem>
              <DropdownItem className={sort?.key === 'sales' && sort.dir === 'asc' ? 'active' : ''} onClick={() => setSortDir('sales', 'asc')}>오름차순</DropdownItem>
              <DropdownItem className={sort?.key === 'sales' && sort.dir === 'desc' ? 'active' : ''} onClick={() => setSortDir('sales', 'desc')}>내림차순</DropdownItem>
              <DropdownSection>기간</DropdownSection>
              <DropdownItem className={salesPeriod === '7d' ? 'active' : ''} onClick={() => setSalesPeriod('7d')}>7일</DropdownItem>
              <DropdownItem className={salesPeriod === '30d' ? 'active' : ''} onClick={() => setSalesPeriod('30d')}>30일</DropdownItem>
            </DropdownSubmenu>

            {/* 기간판매량 — 업로드한 '기간판매량' 엑셀 집계('기간' 열) 기준 */}
            <DropdownSubmenu
              label="기간판매량"
              className={sort?.key === 'period_sales' ? 'active' : ''}
            >
              <DropdownItem className={sort?.key !== 'period_sales' ? 'active' : ''} onClick={() => setSortDir('period_sales', null)}>전체</DropdownItem>
              <DropdownItem className={sort?.key === 'period_sales' && sort.dir === 'asc' ? 'active' : ''} onClick={() => setSortDir('period_sales', 'asc')}>오름차순</DropdownItem>
              <DropdownItem className={sort?.key === 'period_sales' && sort.dir === 'desc' ? 'active' : ''} onClick={() => setSortDir('period_sales', 'desc')}>내림차순</DropdownItem>
            </DropdownSubmenu>

            {/* 보관료 */}
            <DropdownSubmenu
              label="보관료"
              className={sort?.key === 'storage' ? 'active' : ''}
            >
              <DropdownItem className={sort?.key !== 'storage' ? 'active' : ''} onClick={() => setSortDir('storage', null)}>전체</DropdownItem>
              <DropdownItem className={sort?.key === 'storage' && sort.dir === 'asc' ? 'active' : ''} onClick={() => setSortDir('storage', 'asc')}>오름차순</DropdownItem>
              <DropdownItem className={sort?.key === 'storage' && sort.dir === 'desc' ? 'active' : ''} onClick={() => setSortDir('storage', 'desc')}>내림차순</DropdownItem>
            </DropdownSubmenu>

            {/* 재고량 — C.재고 기준 */}
            <DropdownSubmenu
              label="재고량"
              className={sort?.key === 'stock' ? 'active' : ''}
            >
              <DropdownItem className={sort?.key !== 'stock' ? 'active' : ''} onClick={() => setSortDir('stock', null)}>전체</DropdownItem>
              <DropdownItem className={sort?.key === 'stock' && sort.dir === 'asc' ? 'active' : ''} onClick={() => setSortDir('stock', 'asc')}>오름차순</DropdownItem>
              <DropdownItem className={sort?.key === 'stock' && sort.dir === 'desc' ? 'active' : ''} onClick={() => setSortDir('stock', 'desc')}>내림차순</DropdownItem>
            </DropdownSubmenu>

            {/* 반품 — 반품 재고 수량 */}
            <DropdownSubmenu
              label="반품"
              className={sort?.key === 'return_qty' ? 'active' : ''}
            >
              <DropdownItem className={sort?.key !== 'return_qty' ? 'active' : ''} onClick={() => setSortDir('return_qty', null)}>전체</DropdownItem>
              <DropdownItem className={sort?.key === 'return_qty' && sort.dir === 'asc' ? 'active' : ''} onClick={() => setSortDir('return_qty', 'asc')}>오름차순</DropdownItem>
              <DropdownItem className={sort?.key === 'return_qty' && sort.dir === 'desc' ? 'active' : ''} onClick={() => setSortDir('return_qty', 'desc')}>내림차순</DropdownItem>
            </DropdownSubmenu>

            {/* View — 가장 최근 날짜(V5) 조회수 (상품 단위) */}
            <DropdownSubmenu
              label="View"
              className={sort?.key === 'views' ? 'active' : ''}
            >
              <DropdownItem className={sort?.key !== 'views' ? 'active' : ''} onClick={() => setSortDir('views', null)}>전체</DropdownItem>
              <DropdownItem className={sort?.key === 'views' && sort.dir === 'asc' ? 'active' : ''} onClick={() => setSortDir('views', 'asc')}>오름차순</DropdownItem>
              <DropdownItem className={sort?.key === 'views' && sort.dir === 'desc' ? 'active' : ''} onClick={() => setSortDir('views', 'desc')}>내림차순</DropdownItem>
            </DropdownSubmenu>

            {/* View 속도 — V1~V5 중 기록 있는 처음→마지막 증감 (내림=상승 큰 순, 오름=하락 큰 순) */}
            <DropdownSubmenu
              label="View 속도"
              className={sort?.key === 'view_speed' ? 'active' : ''}
            >
              <DropdownItem className={sort?.key !== 'view_speed' ? 'active' : ''} onClick={() => setSortDir('view_speed', null)}>전체</DropdownItem>
              <DropdownItem
                className={sort?.key === 'view_speed' && sort.dir === 'asc' ? 'active' : ''}
                onClick={() => setSortDir('view_speed', 'asc')}
                title="하락폭이 큰 상품부터"
              >
                오름차순
              </DropdownItem>
              <DropdownItem
                className={sort?.key === 'view_speed' && sort.dir === 'desc' ? 'active' : ''}
                onClick={() => setSortDir('view_speed', 'desc')}
                title="상승폭이 큰 상품부터"
              >
                내림차순
              </DropdownItem>
            </DropdownSubmenu>
          </DropdownMenu>

          {/* ── [필터] 수량 컬럼 기반 필터 (입력 / 주문 / 출고 / 반출 / 창고 재고 / C.재고 / 개인) ─ */}
          <DropdownMenu
            label={`필터${QTY_FILTER_LABELS[activeFilter ?? ''] ? ` · ${QTY_FILTER_LABELS[activeFilter!]}` : ''}`}
            triggerClassName={`purchase-filter-trigger${QTY_FILTER_LABELS[activeFilter ?? ''] ? ' active' : ''}`}
          >
            <DropdownItem
              className={activeFilter === 'input' ? 'active' : ''}
              onClick={() => handleFilterToggle('input')}
              title="입력(input) 수량이 1 이상인 행"
            >
              입력
            </DropdownItem>
            <DropdownItem
              className={activeFilter === 'order' ? 'active' : ''}
              onClick={() => handleFilterToggle('order')}
              title="주문(order_qty) 수량이 1 이상인 행"
            >
              주문
            </DropdownItem>
            <DropdownItem
              className={activeFilter === 'in_qty' ? 'active' : ''}
              onClick={() => handleFilterToggle('in_qty')}
              title="출고 수량이 1 이상인 행"
            >
              출고
            </DropdownItem>
            <DropdownItem
              className={activeFilter === 'out_qty' ? 'active' : ''}
              onClick={() => handleFilterToggle('out_qty')}
              title="반출 수량이 1 이상인 행"
            >
              반출
            </DropdownItem>
            <DropdownItem
              className={activeFilter === 'warehouse' ? 'active' : ''}
              onClick={() => handleFilterToggle('warehouse')}
              title="우리 창고 재고('창고' 열)가 1 이상인 행"
            >
              창고 재고
            </DropdownItem>
            <DropdownItem
              className={activeFilter === 'c_stock' ? 'active' : ''}
              onClick={() => handleFilterToggle('c_stock')}
              title="쿠팡 판매가능 재고(C.재고)가 1 이상인 행"
            >
              C.재고
            </DropdownItem>
            <DropdownItem
              className={activeFilter === 'personal' ? 'active' : ''}
              onClick={() => handleFilterToggle('personal')}
              title="개인주문 출고 예정 수량('개인' 열)이 1 이상인 행"
            >
              개인
            </DropdownItem>
          </DropdownMenu>

          {/* ── [기타] NO 바코드 / 📌 노트 ───────────────────── */}
          <DropdownMenu
            label={`기타${ETC_FILTER_LABELS[activeFilter ?? ''] ? ` · ${ETC_FILTER_LABELS[activeFilter!]}` : ''}`}
            triggerClassName={`purchase-filter-trigger${ETC_FILTER_LABELS[activeFilter ?? ''] ? ' active' : ''}`}
          >
            <DropdownItem
              className={activeFilter === 'no_barcode' ? 'active' : ''}
              onClick={() => handleFilterToggle('no_barcode')}
              title="바코드가 비어있는 행"
            >
              NO 바코드
            </DropdownItem>
            <DropdownItem
              className={activeFilter === 'note' ? 'active' : ''}
              onClick={() => handleFilterToggle('note')}
              title="노트(메모) 데이터가 있는 행"
            >
              📌
            </DropdownItem>
          </DropdownMenu>

          {/* ── 상태 필터 (활성/비활성/전체) — 기본 '활성'(비활성 숨김) ── */}
          <DropdownMenu
            label={`${statusFilter === 'inactive' ? '비활성' : statusFilter === 'all' ? '전체' : '활성'} ▾`}
            triggerClassName={`purchase-status-trigger${statusFilter !== 'active' ? ' active' : ''}`}
          >
            <DropdownItem
              className={statusFilter === 'active' ? 'active' : ''}
              onClick={() => setStatusFilter('active')}
            >
              활성
            </DropdownItem>
            <DropdownItem
              className={statusFilter === 'inactive' ? 'active' : ''}
              onClick={() => setStatusFilter('inactive')}
            >
              비활성
            </DropdownItem>
            <DropdownItem
              className={statusFilter === 'all' ? 'active' : ''}
              onClick={() => setStatusFilter('all')}
            >
              전체
            </DropdownItem>
          </DropdownMenu>

          {/* ── [상품기준] 필터·정렬 조건의 적용 단위 (기본 체크 = 상품 단위) ── */}
          <ProductScopeToggle checked={productScope} onChange={setProductScope} />

          {activeFilter && (
            <span className="purchase-filter-count">
              {filteredCount.toLocaleString()}건
            </span>
          )}
        </div>
        <div className="purchase-toolbar-right">
          {/* ── 테이블 풀스크린 토글 (비활성화 버튼 왼쪽) ────── */}
          <button
            className="purchase-icon-btn"
            onClick={() => setIsTableFullscreen((v) => !v)}
            title={isTableFullscreen ? '풀스크린 종료 (Esc)' : '테이블 풀스크린'}
            aria-label="테이블 풀스크린 토글"
          >
            {isTableFullscreen ? '🗗' : '🔍'}
          </button>

          {/* ── 일괄 비활성화/활성화 (item_status) ─────────────── */}
          <DropdownMenu
            label={statusSaving ? '처리 중...' : '비활성화'}
            align="right"
            disabled={statusSaving || selectedIds.size === 0}
          >
            <DropdownItem
              onClick={() => {
                if (confirm(`체크한 ${selectedIds.size}건을 '비활성화'할까요?`)) handleBulkItemStatus('NOT_AVAILABLE')
              }}
            >
              비활성화
            </DropdownItem>
            <DropdownItem
              onClick={() => {
                if (confirm(`체크한 ${selectedIds.size}건을 '활성화'(복원)할까요?`)) handleBulkItemStatus(null)
              }}
            >
              활성화
            </DropdownItem>
          </DropdownMenu>

          {/* ── 일괄 가격수정 (체크된 행 동일가 적용) ──────────── */}
          <button
            className="purchase-btn"
            onClick={() => setBulkPriceModalOpen(true)}
            disabled={bulkRunning || selectedIds.size === 0}
            title="체크된 행에 동일 가격 일괄 적용"
          >
            {bulkRunning ? (bulkProgress || '처리 중...') : '가격수정'}
          </button>

          {/* ── 일괄 판매상태 (전체 판매중 / 판매중지) ─────────── */}
          <DropdownMenu
            label={bulkRunning ? (bulkProgress || '처리 중...') : '판매상태'}
            align="right"
            disabled={bulkRunning || selectedIds.size === 0}
          >
            <DropdownItem
              onClick={() => {
                if (confirm(`체크한 ${selectedIds.size}건을 '판매중'으로 변경할까요?`)) handleBulkSale('resume')
              }}
            >
              전체 판매중
            </DropdownItem>
            <DropdownItem
              onClick={() => {
                if (confirm(`체크한 ${selectedIds.size}건을 '판매중지'로 변경할까요?`)) handleBulkSale('stop')
              }}
            >
              전체 판매중지
            </DropdownItem>
          </DropdownMenu>

          {/* ── 입력 초기화 (전체 / 입력 / 출고 / 반출 중 선택) ─── */}
          <DropdownMenu
            label={resettingInputs ? '초기화 중...' : '입력 초기화'}
            align="right"
            disabled={resettingInputs}
          >
            {INPUT_RESET_OPTIONS.map((o) => (
              <DropdownItem key={o.scope} onClick={() => handleResetInputs(o.scope)}>
                {o.label}
              </DropdownItem>
            ))}
          </DropdownMenu>
          <button
            className="purchase-btn purchase-save-btn"
            onClick={handleSaveInputs}
            disabled={saving || (pendingEdits.size === 0 && pendingNotes.size === 0)}
          >
            {saving
              ? '저장 중...'
              : `저장${pendingEdits.size + pendingNotes.size > 0 ? ` (${pendingEdits.size + pendingNotes.size})` : ''}`}
          </button>
        </div>
      </div>

      {/* ── 테이블 섹션 ─────────────────────────────────────── */}
      <div className="purchase-table-section">
        {loading ? (
          <div className="purchase-loading">데이터를 불러오는 중...</div>
        ) : (
          <>
            <div className="purchase-table-wrapper">
              <table className="purchase-table">
                {/* ── colgroup ────────────────────────────── */}
                <colgroup>
                  <col style={{ width: '30px' }} />
                  {COLUMNS.map((c) => (
                    <col key={c.key} style={{ width: c.width }} />
                  ))}
                </colgroup>

                {/* ── thead ───────────────────────────────── */}
                <thead>
                  <tr>
                    <th className="col-checkbox">
                      <input
                        type="checkbox"
                        className="purchase-checkbox"
                        checked={pageItems.length > 0 && selectedIds.size === pageItems.length}
                        onChange={(e) => handleSelectAll(e.target.checked)}
                      />
                    </th>
                    {COLUMNS.map((c) => {
                      const cls = [
                        c.isProduct && 'col-product',
                        c.isInput && 'col-input',
                        c.colClass,
                        c.borderLeft && 'col-border-left',
                      ].filter(Boolean).join(' ')

                      // ── V1~V5: 어느 날짜의 조회수인지 hover 로 확인 ──
                      //   (업로드 날짜를 잘못 입력하면 순서가 뒤바뀌므로 눈으로 확인할 수단이 필요)
                      const viewDate = VIEW_COLUMN_KEYS.has(c.key)
                        ? (recentViewDates[Number(c.key[1]) - 1] ?? null)
                        : undefined

                      return (
                        <th
                          key={c.key}
                          className={cls}
                          onMouseEnter={
                            viewDate !== undefined
                              ? (e) => setHeaderTip({
                                  x: e.clientX,
                                  y: e.clientY,
                                  text: viewDate
                                    ? `${c.label} · ${viewDate}${c.key === 'v5' ? ' (최신)' : ''}`
                                    : `${c.label} · 데이터 없음`,
                                })
                              : undefined
                          }
                          onMouseLeave={viewDate !== undefined ? () => setHeaderTip(null) : undefined}
                        >
                          {c.label}
                        </th>
                      )
                    })}
                  </tr>
                </thead>

                {/* ── tbody ───────────────────────────────── */}
                <tbody>
                  {pageItems.length === 0 ? (
                    <tr>
                      <td colSpan={COLUMNS.length + 1} className="purchase-table-empty">
                        데이터가 없습니다
                      </td>
                    </tr>
                  ) : (
                    pageItems.map((item, idx) => (
                      <PurchaseRow
                        key={item.id ?? `${item.seller_product_id}-${item.seller_product_item_id}-${idx}`}
                        item={item}
                        rowId={String(startIdx + idx)}
                        isSelected={selectedIds.has(String(startIdx + idx))}
                        isDisabled={item.item_status === 'NOT_AVAILABLE'}
                        editingField={
                          editingCell && editingCell.id === item.id ? editingCell.field : null
                        }
                        isEditingNote={editingNoteId === item.id}
                        renderCell={renderCell}
                        onSelect={handleSelectRow}
                        onProductClick={handleProductClick}
                        onCellClick={handleCellClick}
                        onCellCommit={handleCellCommit}
                        onNoteClick={handleNoteClick}
                        onNoteCommit={handleNoteCommit}
                      />
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* ── 페이지네이션 ────────────────────────────── */}
            <div className="purchase-pagination">
              <div className="purchase-pagination-controls">
                <button
                  className="purchase-pagination-btn"
                  disabled={currentPage === 1}
                  onClick={() => handlePageChange(currentPage - 1)}
                >
                  이전
                </button>

                {getPageNumbers().map((p, i) =>
                  typeof p === 'string' ? (
                    <span key={`e-${i}`} className="purchase-pagination-ellipsis">{p}</span>
                  ) : (
                    <button
                      key={p}
                      className={`purchase-pagination-btn${currentPage === p ? ' active' : ''}`}
                      onClick={() => handlePageChange(p)}
                    >
                      {p}
                    </button>
                  )
                )}

                <button
                  className="purchase-pagination-btn"
                  disabled={currentPage === totalPages}
                  onClick={() => handlePageChange(currentPage + 1)}
                >
                  다음
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      </div>

      {/* ── V1~V5 헤더 툴팁 (마우스 왼쪽에 표시) ─────────────
           화면 왼쪽 끝에 붙어 잘릴 상황에서만 오른쪽으로 뒤집는다. */}
      {headerTip && (
        <div
          style={{
            position: 'fixed',
            left: headerTip.x < TOOLTIP_FLIP_X ? headerTip.x + 14 : headerTip.x - 10,
            top: headerTip.y,
            transform: headerTip.x < TOOLTIP_FLIP_X
              ? 'translate(0, -50%)'
              : 'translate(-100%, -50%)',
            padding: '4px 8px',
            borderRadius: '6px',
            background: 'rgba(17, 24, 39, 0.92)',
            color: '#fff',
            fontSize: '12px',
            fontWeight: 500,
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
            zIndex: 2100,
          }}
        >
          {headerTip.text}
        </div>
      )}

      {/* ── 상품 상세 슬라이드 패널 ────────────────────────── */}
      <ProductDetailPanel
        isOpen={detailPanelOpen}
        onClose={() => setDetailPanelOpen(false)}
        item={detailItem}
        initialTab={detailTab}
        itemWinner={detailItem ? getItemData(detailItem)?.item_winner : undefined}
        onSaveNote={(note) => { if (detailItem?.id) saveDetailNote(detailItem.id, note) }}
        onPriceChanged={(price) => { if (detailItem?.id) saveDetailPrice(detailItem.id, price) }}
      />

      {/* ── 엑셀 업로드 프로그레스 모달 ────────────────────── */}
      <UploadProgressModal
        isOpen={isUploading}
        progress={uploadProgress}
        status={uploadStatus}
        title="재고 SKU 엑셀 업로드 중"
      />

      {/* ── 주문 조회 조건 모달 ──────────────────────────── */}
      <OrderModal
        isOpen={orderModalOpen}
        onClose={() => setOrderModalOpen(false)}
        onApply={loadOrderDelta}
      />

      {/* ── 리셋 비밀번호 확인 모달 ──────────────────────────── */}
      <PasswordConfirmModal
        isOpen={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        onConfirm={async () => {
          setResetModalOpen(false)
          await handleReset()
        }}
        title="리셋 확인"
        description="사입관리 데이터를 리셋합니다. 계속하려면 비밀번호를 입력해주세요."
        confirmLabel="리셋"
        confirmVariant="danger"
      />

      {/* ── 장바구니 추가 — 기존 카트 선택 / 신규 생성 ────────── */}
      <CartSelectModal
        isOpen={orderSendModalOpen}
        count={orderSendCount}
        carts={carts}
        cartsLoading={cartsLoading}
        loading={orderSending}
        onClose={() => setOrderSendModalOpen(false)}
        onSubmit={handleConfirmOrderSend}
      />

      {/* ── 출고 배정 — 위치별 배정 확인 후 출고 카트에 저장 ──── */}
      {outbound.draft && (
        <OutboundAllocModal
          draft={outbound.draft}
          preparing={outbound.preparing}
          saving={outbound.saving}
          error={outbound.error}
          resultUnknown={outbound.resultUnknown}
          onReallocate={outbound.reallocate}
          onSave={outbound.save}
          onClose={outbound.close}
        />
      )}

      {/* ── 일괄 가격수정 모달 ─────────────────────────────────── */}
      <BulkPriceModal
        isOpen={bulkPriceModalOpen}
        count={selectedIds.size}
        loading={bulkRunning}
        onClose={() => setBulkPriceModalOpen(false)}
        onSubmit={(price) => {
          setBulkPriceModalOpen(false)
          handleBulkPrice(price)
        }}
      />

      {/* ── 조회수 날짜 입력 모달 ──────────────────────────── */}
      {viewsDateModalOpen && (
        <div className="modal-overlay" onClick={() => setViewsDateModalOpen(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ width: '320px' }}>
            <h3 style={{ margin: '0 0 16px', fontSize: '15px', fontWeight: 600 }}>조회수 날짜 입력</h3>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                placeholder="YYYY"
                style={{ width: '64px', padding: '6px 8px', textAlign: 'center', fontSize: '14px', border: '1px solid #d1d5db', borderRadius: '4px' }}
                value={viewsDateValue.split('-')[0] || ''}
                autoFocus
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 4)
                  const parts = viewsDateValue.split('-')
                  const next = [v, parts[1] || '', parts[2] || ''].join('-')
                  setViewsDateValue(next)
                  if (v.length === 4) {
                    const mmInput = e.target.parentElement?.querySelectorAll('input')[1] as HTMLInputElement
                    mmInput?.focus()
                  }
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') handleViewsDateConfirm() }}
              />
              <span style={{ color: '#9ca3af' }}>-</span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={2}
                placeholder="MM"
                style={{ width: '44px', padding: '6px 8px', textAlign: 'center', fontSize: '14px', border: '1px solid #d1d5db', borderRadius: '4px' }}
                value={viewsDateValue.split('-')[1] || ''}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 2)
                  const parts = viewsDateValue.split('-')
                  const next = [parts[0] || '', v, parts[2] || ''].join('-')
                  setViewsDateValue(next)
                  if (v.length === 2) {
                    const ddInput = e.target.parentElement?.querySelectorAll('input')[2] as HTMLInputElement
                    ddInput?.focus()
                  }
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') handleViewsDateConfirm() }}
              />
              <span style={{ color: '#9ca3af' }}>-</span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={2}
                placeholder="DD"
                style={{ width: '44px', padding: '6px 8px', textAlign: 'center', fontSize: '14px', border: '1px solid #d1d5db', borderRadius: '4px' }}
                value={viewsDateValue.split('-')[2] || ''}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 2)
                  const parts = viewsDateValue.split('-')
                  const next = [parts[0] || '', parts[1] || '', v].join('-')
                  setViewsDateValue(next)
                }}
                onKeyDown={(e) => { if (e.key === 'Enter') handleViewsDateConfirm() }}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
              <button
                className="purchase-btn"
                onClick={() => setViewsDateModalOpen(false)}
                style={{ background: '#f3f4f6', color: '#374151' }}
              >
                취소
              </button>
              <button className="purchase-btn" onClick={handleViewsDateConfirm}>
                확인
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── [라벨] 라벨출력 모달 (장수 입력) ── */}
      <LabelPrintModal
        open={purchaseLabel.open}
        items={purchaseLabel.items}
        onClose={purchaseLabel.closeLabelPrint}
        editableQty
        notice={purchaseLabel.notice}
      />
    </div>
  )
}

export default PurchaseManagement
