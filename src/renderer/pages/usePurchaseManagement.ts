/* ================================================================
   사입관리 커스텀 훅 — 로직 전담
   - 상태 관리, 데이터 로드, 필터/검색/페이지네이션
   - 핸들러: 리셋, 업데이트, 엑셀 업로드, 바코드 연결, 바코드 연동
   - 인라인 편집, 저장, 상품 상세
   ================================================================ */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import * as XLSX from 'xlsx'
import {
  fetchAllRgProducts,
  mapListItemToRgItems,
  fetchRgItems,
  persistOrderQty,
  fetchRgItemData,
  syncRgItemsFromList,
  type RgSyncResult,
  validateItemDataExcel,
  parseItemDataExcel,
  saveRgItemData,
  parseShipmentSizeExcel,
  saveShipmentSize,
  fetchShipmentSizesByOptionIds,
  updateBarcodesFromMap,
  fetchDetailsFromApi,
  needsDetailSync,
  parseViewsCsv,
  saveViewsData,
  fetchViewsData,
  getRecentViewDates,
  updateVendorItemPrice,
  savePriceUpdate,
  setVendorItemSale,
  persistCartQty,
  saveItemStatus,
} from '../services/purchaseService'
import { supabase, getOrderUserId } from '../services/supabase'
import {
  fetchOrderDelta,
  fetchCartQtyByBarcode,
  type OrderDelta,
  type ShipmentType,
} from '../services/orderFulfillmentService'
import {
  sendPurchaseOrdersPre,
  fetchCarts,
  type CartOption,
  type CartTarget,
} from '../services/orderSendService'
import {
  readPeriodSalesFile,
  validatePeriodSalesHeader,
  parsePeriodSalesRows,
  aggregatePeriodSales,
  downloadUnmatchedSellerExcel,
  savePeriodSales,
  fetchPeriodSalesAgg,
  type PeriodSalesAgg,
} from '../services/periodSalesService'
import { fetchPersonalOrderQtyByBarcode } from '../services/personalOrderService'
import {
  buildPurchaseSnapshotRows,
  savePurchaseSnapshot,
  markPurchaseSnapshotSent,
  deletePurchaseSnapshot,
} from '../services/purchaseSnapshotService'
import { getCurrentLabelAccount } from '../services/labelService'
import { useLocation } from 'react-router-dom'
import {
  NOT_ITEM_WINNER,
  type RgItem,
  type RgItemData,
  type PurchaseManagementLocationState,
  type ProductDetailTab,
} from '../types/purchase'
import type { OutboundRgUpdate } from '../types/outboundCart'

// ── 상수 ──────────────────────────────────────────────────────
const DEFAULT_PAGE_SIZE = 100
export const PAGE_SIZE_OPTIONS = [100, 500] as const

/**
 * [조회수 → 콘솔] 스크립트가 한 번에 검색할 상품 수.
 * 배치를 키우면 검색 요청 횟수가 줄어 차단 위험이 낮아진다.
 */
const VIEWS_BATCH_SIZE = 1000

// ── 편집 가능 필드 타입 ──────────────────────────────────────────
export type EditableField = 'input' | 'in_qty' | 'out_qty'

// ── [입력 초기화] 범위 (전체 = 편집 가능 숫자 열 셋) ─────────────
export type InputResetScope = 'all' | EditableField

export const INPUT_RESET_OPTIONS: { scope: InputResetScope; label: string }[] = [
  { scope: 'all',     label: '전체' },
  { scope: 'input',   label: '입력' },
  { scope: 'in_qty',  label: '출고' },
  { scope: 'out_qty', label: '반출' },
]

const EDITABLE_FIELDS: EditableField[] = ['input', 'in_qty', 'out_qty']

/** 범위 → 초기화할 칼럼 목록 */
const fieldsOfResetScope = (scope: InputResetScope): EditableField[] =>
  scope === 'all' ? EDITABLE_FIELDS : [scope]

/** 편집 기록(Map<행 id, 필드별 값>)에서 지정 필드만 빼고, 남는 필드가 없는 행은 지운다 */
const omitFieldsFromEditMap = <V,>(
  map: Map<string, Partial<Record<EditableField, V>>>,
  fields: EditableField[],
): Map<string, Partial<Record<EditableField, V>>> => {
  const next = new Map<string, Partial<Record<EditableField, V>>>()
  for (const [id, entry] of map) {
    const rest = { ...entry }
    for (const f of fields) delete rest[f]
    if (Object.keys(rest).length > 0) next.set(id, rest)
  }
  return next
}

// ── 컬럼 정의 ─────────────────────────────────────────────────
export interface Column {
  key: string
  label: string
  width: string
  isProduct?: boolean
  isInput?: boolean        // 입력 열 전용 (노란 배경)
  editable?: boolean       // 숫자 인라인 편집 (input, in_qty, out_qty)
  editableText?: boolean   // 문자열 인라인 편집 (note)
  opensOrderStatus?: boolean // 값이 있는 칸 클릭 → 상세 패널 [주문상황] 탭
  borderLeft?: boolean     // 좌측 옅은 border (그룹 구분용)
  colClass?: string        // 추가 CSS 클래스 (배경색 등)
}

export const COLUMNS: Column[] = [
  { key: 'product',  label: '상품정보', width: '360px', isProduct: true },
  { key: 'input',    label: '입력',     width: '46px', isInput: true, editable: true },
  { key: 'cart',     label: '🛒',       width: '40px' },
  { key: 'order',    label: '주문',     width: '35px', opensOrderStatus: true },
  { key: 'c_in',     label: 'C.in',     width: '37px' },
  { key: 'c_stock',  label: 'C.재고',   width: '38px' },
  { key: 'warehouse',label: '창고',     width: '35px' },
  // 개인 — 개인주문(결제완료·상품준비중) 바코드별 출고 예정 수량 (personalOrderQtyMap)
  { key: 'personal_order', label: '개인', width: '35px', borderLeft: true },
  // 기간 — 업로드한 기간판매량 (periodSalesMap, 옵션 ID 기준)
  { key: 'period',   label: '기간',     width: '35px' },
  { key: 'd7',       label: '7d',       width: '32px' },
  { key: 'd30',      label: '30d',      width: '34px' },
  // 추천 / 조회수(V1~V5) — 조회수가 5자리(예: 12,345)까지 올라가므로
  // 5자리 텍스트(약 32px) + 셀 좌우 패딩(12px) 이 들어갈 46px 로 맞춘다.
  { key: 'recommend',label: '추천',     width: '46px', borderLeft: true },
  { key: 'v1',       label: 'V1',       width: '46px' },
  { key: 'v2',       label: 'V2',       width: '46px' },
  { key: 'v3',       label: 'V3',       width: '46px' },
  { key: 'v4',       label: 'V4',       width: '46px' },
  { key: 'v5',       label: 'V5',       width: '46px' },
  { key: 'storage',  label: '보관료',   width: '48px', borderLeft: true },
  // 반품 재고 — 반품 행은 Option ID 가 새로 발급돼 ID 매칭이 불가하므로
  // 상품명+옵션명으로 집계해 붙인다 (returnAggMap). 반품 보관료 열은 제거됨(2026-09-29).
  { key: 'return_qty', label: '반품',    width: '46px' },
  // 출고 — 창고에서 내보낼 수량 (DB 칼럼명은 in_qty 그대로, 창고 수량을 넘지 못한다)
  { key: 'in_qty',   label: '출고',     width: '46px', editable: true, colClass: 'col-in-qty' },
  { key: 'out_qty',  label: '반출',     width: '46px', editable: true, colClass: 'col-out-qty' },
  { key: 'note',     label: 'note',     width: '70px', editableText: true },
]

// ── 반품 재고 집계 ─────────────────────────────────────────────
//   반품(offer_condition = '반품-*') 행은 Inventory/Option/SKU ID 가 새로
//   발급되어 NEW 상품과 ID 로 이어지지 않는다. 따라서 상품명+옵션명으로 묶는다.
//   재고가 0 인 반품 행은 집계 대상이 아니다(등급별로 빈 행이 생기기 때문).

/** 반품 집계 키 — 상품명 + 옵션명 */
export const makeReturnKey = (name: string | null, option: string | null): string =>
  `${(name ?? '').trim()}||${(option ?? '').trim()}`

export interface ReturnAgg {
  qty: number   // 반품 재고 수량 합
  fee: number   // 반품 보관료 합
}

function buildReturnAggMap(rows: RgItemData[]): Map<string, ReturnAgg> {
  const map = new Map<string, ReturnAgg>()
  for (const d of rows) {
    if (!(d.offer_condition ?? '').trim().startsWith('반품')) continue
    const qty = d.orderable_qty ?? 0
    if (qty <= 0) continue
    const key = makeReturnKey(d.item_name, d.option_name)
    const entry = map.get(key) ?? { qty: 0, fee: 0 }
    entry.qty += qty
    entry.fee += d.monthly_storage_fee ?? 0
    map.set(key, entry)
  }
  return map
}

// ── 조건 적용 단위 ([상품기준] 체크박스) ───────────────────────
//   productScope = true  : 조건에 맞는 옵션이 하나라도 있으면 그 상품(seller_product_id)의
//                          옵션을 모두 남긴다 (rows 안에서만 — 상태 필터 등 앞 단계 결과는 유지).
//   productScope = false : 조건에 맞는 옵션만 남긴다.
//   seller_product_id 가 비어 있는 행은 상품으로 묶을 수 없으므로 자기 자신만 판단한다.

function applyMatchScope(
  rows: RgItem[],
  matches: (item: RgItem) => boolean,
  productScope: boolean,
): RgItem[] {
  if (!productScope) return rows.filter(matches)
  const hitProducts = new Set<string>()
  for (const r of rows) {
    if (r.seller_product_id && matches(r)) hitProducts.add(r.seller_product_id)
  }
  return rows.filter((r) => (r.seller_product_id ? hitProducts.has(r.seller_product_id) : matches(r)))
}

// ── 조회수 정렬 값 ([기준] View / View 속도) ───────────────────
//   조회수는 상품(seller_product_id) 단위로만 저장된다 — 같은 상품의 옵션은 값이 같으므로
//   합산하지 않고 상품 값 하나를 그대로 쓴다. recentDates = [V1(오래된) … V5(최근)].
//   null = 계산할 기록이 없어 정렬 대상에서 제외.

/** View — 가장 최근 날짜(V5) 조회수. 그 날짜 기록이 없으면 null (0 은 실제 기록이므로 포함) */
function viewLatestOf(views: Map<string, number> | undefined, recentDates: string[]): number | null {
  if (!views || recentDates.length === 0) return null
  return views.get(recentDates[recentDates.length - 1]) ?? null
}

/**
 * View 속도 — V1~V5 중 기록이 있는 첫 날과 마지막 날의 차이 (마지막 − 처음).
 *   업로드 순서가 들쭉날쭉해 V3~V5 만 있거나 V1~V3 만 있는 상품도 있으므로
 *   V1·V5 고정이 아니라 '있는 값 중 가장 오래된 값 → 가장 최근 값' 으로 계산한다.
 *   기록이 2개 미만이면 변화량을 알 수 없어 null.
 */
function viewSpeedOf(views: Map<string, number> | undefined, recentDates: string[]): number | null {
  if (!views) return null
  const present: number[] = []
  for (const date of recentDates) {
    const v = views.get(date)
    if (v != null) present.push(v)
  }
  if (present.length < 2) return null
  return present[present.length - 1] - present[0]
}

// ── 일괄 작업 유틸 ────────────────────────────────────────────
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** 일괄 처리 결과 요약 메시지 (성공/실패/제외 + 실패 내역 미리보기) */
function bulkSummary(label: string, ok: number, fails: string[], skipped: number): string {
  let msg =
    `${label} 완료\n성공 ${ok}건` +
    (fails.length ? `, 실패 ${fails.length}건` : '') +
    (skipped ? `, 옵션ID 없음 ${skipped}건 제외` : '')
  if (fails.length) {
    const preview = fails.slice(0, 10).join('\n')
    msg += `\n\n[실패 내역]\n${preview}${fails.length > 10 ? `\n...외 ${fails.length - 10}건` : ''}`
  }
  return msg
}

// ── 오늘 날짜 (YYYY-MM-DD, 로컬 기준) ─────────────────────────
//   조회수 업로드 날짜 검증용 — 문자열끼리 비교하면 시간대 영향이 없다
const todayString = (): string => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// ── 사용자 ID 조회 ────────────────────────────────────────────
const getUserId = (): string | null => {
  const userStr = localStorage.getItem('user')
  if (!userStr) return null
  try {
    return JSON.parse(userStr)?.id ?? null
  } catch {
    return null
  }
}

// ══════════════════════════════════════════════════════════════
// 메인 훅
// ══════════════════════════════════════════════════════════════

/** 다른 화면(상품 랭킹 등)이 넘겨 준 검색어 — 없거나 모양이 다르면 빈 문자열 */
const readInitialSearch = (state: unknown): string => {
  const search = (state as PurchaseManagementLocationState | null)?.search
  return typeof search === 'string' ? search.trim() : ''
}

export function usePurchaseManagement() {
  /* ── 검색 상태 ───────────────────────────────────────────── */
  //   넘겨받은 검색어가 있으면 입력칸과 적용된 검색어를 처음부터 그 값으로 둔다.
  const initialSearch = readInitialSearch(useLocation().state)
  const [searchValue, setSearchValue] = useState(initialSearch)
  const [searchQuery, setSearchQuery] = useState(initialSearch)
  // 검색 모드: 'product'(상품검색, 기존) | 'note'(노트검색 — si_rg_items.note)
  const [searchMode, setSearchMode] = useState<'product' | 'note'>('product')

  /* ── 데이터 & 페이지네이션 ───────────────────────────────── */
  const [items, setItems] = useState<RgItem[]>([])
  const [loading, setLoading] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSizeRaw] = useState<number>(DEFAULT_PAGE_SIZE)

  /** pageSize 변경 시 항상 1페이지로 리셋 (out-of-range 방지) */
  const setPageSize = useCallback((n: number) => {
    setPageSizeRaw(n)
    setCurrentPage(1)
  }, [])

  /* ── 재고 SKU 데이터 (option_id → RgItemData) ────────── */
  const [itemDataMap, setItemDataMap] = useState<Map<string, RgItemData>>(new Map())
  // 반품 집계 (상품명+옵션명 → { qty, fee })
  const [returnAggMap, setReturnAggMap] = useState<Map<string, ReturnAgg>>(new Map())
  // 기간판매량 (vendor_item_id → { rocket, seller }) — 업로드 세션 동안만 유지
  const [periodSalesMap, setPeriodSalesMap] = useState<Map<string, PeriodSalesAgg>>(new Map())
  const periodSalesInputRef = useRef<HTMLInputElement>(null)
  // 개인주문 출고 예정 수량 (barcode → Σ shipping_count, 결제완료·상품준비중) — '개인' 열
  const [personalOrderQtyMap, setPersonalOrderQtyMap] = useState<Map<string, number>>(new Map())

  /* ── 리셋/업데이트 로딩 ──────────────────────────────────── */
  const [resetting, setResetting] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [updateProgress, setUpdateProgress] = useState('')

  /* ── 체크박스 ────────────────────────────────────────────── */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  /* ── 인라인 편집 (input / in_qty / out_qty 공통) ──────────
     입력 중인 값(draft)은 셀 <input> 의 지역 상태로 둔다.
     여기(페이지 상태)에 두면 글자마다 표 전체가 리렌더되어 느려진다. */
  const [editingCell, setEditingCell] = useState<{ id: string; field: EditableField } | null>(null)

  /* ── 변경 추적 (일괄 저장용, itemId → { input?, in_qty?, out_qty? }) */
  const [pendingEdits, setPendingEdits] = useState<Map<string, Partial<Record<EditableField, number | null>>>>(new Map())

  /* ── DB 원본값 추적 (되돌리기 감지용) ── */
  const dbOriginalsRef = useRef<Map<string, Partial<Record<EditableField, number | null>>>>(new Map())
  /* 편집 핸들러가 최신 값을 읽되 identity 는 고정되도록 하는 ref
     (핸들러가 매 렌더 새로 만들어지면 메모된 행이 전부 리렌더된다) */
  const itemsRef = useRef<RgItem[]>([])
  const warehouseQtyRef = useRef<Map<string, number>>(new Map())
  const [saving, setSaving] = useState(false)
  const [resettingInputs, setResettingInputs] = useState(false)

  /* ── 노트(문자열) 인라인 편집 ───────────────────────────────
     draft 는 셀 <input> 지역 상태 (위 인라인 편집과 동일한 이유) */
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [pendingNotes, setPendingNotes] = useState<Map<string, string | null>>(new Map())
  const dbOriginalNotesRef = useRef<Map<string, string | null>>(new Map())

  /* ── 상품 상세 패널 ──────────────────────────────────────── */
  const [detailPanelOpen, setDetailPanelOpen] = useState(false)
  const [detailItem, setDetailItem] = useState<RgItem | null>(null)
  const [detailTab, setDetailTab] = useState<ProductDetailTab>('detail')   // 열 때 보일 탭

  /* ── RG 재고 xlsx 업로드 ─────────────────────────────────── */
  const [isUploading, setIsUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadStatus, setUploadStatus] = useState('')
  const rgExcelInputRef = useRef<HTMLInputElement>(null)

  /* ── 바코드 연결 xlsx 업로드 ─────────────────────────────── */
  const barcodeExcelInputRef = useRef<HTMLInputElement>(null)

  /* ── 쉽먼트 사이즈 xlsx 업로드 ───────────────────────────── */
  const shipmentSizeExcelInputRef = useRef<HTMLInputElement>(null)

  /* ── 바코드 연동 ─────────────────────────────────────────── */
  const [barcodesyncing, setBarcodesyncing] = useState(false)
  const [barcodeSyncProgress, setBarcodeSyncProgress] = useState('')

  /* ── 조회수 V1~V5 데이터 ─────────────────────────────────── */
  // Map<seller_product_id, Map<date, view>>
  const [viewsDataMap, setViewsDataMap] = useState<Map<string, Map<string, number>>>(new Map())
  // 최근 5개 날짜 (오래된순: [0]=V1, [4]=V5)
  const [recentViewDates, setRecentViewDates] = useState<string[]>([])

  /* ── 창고 재고 (barcode → si_stocks.qty 합산) ──────────── */
  const [warehouseQtyMap, setWarehouseQtyMap] = useState<Map<string, number>>(new Map())

  /* ── 필터 (입력(input) / 주문(order_qty) / 출고(in_qty) / 반출 / 창고 재고 / C.재고 / 개인 / NO 바코드 / 📌 노트) ─ */
  type FilterKey = 'input' | 'order' | 'in_qty' | 'out_qty' | 'warehouse' | 'c_stock' | 'personal' | 'no_barcode' | 'note'
  const [activeFilter, setActiveFilter] = useState<FilterKey | null>(null)

  /* ── [상품기준] 체크박스 — 필터·정렬 조건의 적용 단위 (기본: 상품) ─
     true : 조건에 맞는 옵션이 하나라도 있으면 해당 상품의 옵션 전체 표시
     false: 조건에 맞는 옵션만 표시 (정렬도 옵션 자체 값 기준) */
  const [productScope, setProductScopeRaw] = useState(true)
  const setProductScope = useCallback((on: boolean) => {
    setProductScopeRaw(on)
    setCurrentPage(1)
  }, [])

  /* ── 상태 필터 (활성/비활성/전체) — 기본 'all'(전체) ─ */
  type StatusFilter = 'active' | 'inactive' | 'all'
  const [statusFilter, setStatusFilterRaw] = useState<StatusFilter>('all')
  const setStatusFilter = useCallback((v: StatusFilter) => {
    setStatusFilterRaw(v)
    setCurrentPage(1)
  }, [])

  /* ── 정렬 (판매량 / 기간판매량 / 보관료 / 재고량 / 반품 — 상품 단위 합산,
         View / View 속도 — 상품 조회수 그대로, 3단계 토글) ─ */
  type SortKey = 'sales' | 'period_sales' | 'storage' | 'stock' | 'return_qty' | 'views' | 'view_speed'
  const [sort, setSort] = useState<{ key: SortKey; dir: 'desc' | 'asc' } | null>(null)
  // 판매량 정렬 기준 기간 (7일 / 30일)
  const [salesPeriod, setSalesPeriodRaw] = useState<'7d' | '30d'>('7d')

  /** 정렬 토글: 같은 기준 재클릭 시 내림→오름→해제, 다른 기준 클릭 시 내림차순부터 */
  const handleSortToggle = (key: SortKey) => {
    setSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: 'desc' }
      if (prev.dir === 'desc') return { key, dir: 'asc' }
      return null
    })
    setCurrentPage(1)
  }

  /** 정렬 방향 직접 지정 (드롭박스: 오름/내림/전체). dir=null → 해제 */
  const setSortDir = useCallback((key: SortKey, dir: 'desc' | 'asc' | null) => {
    setSort(dir ? { key, dir } : null)
    setCurrentPage(1)
  }, [])

  /** 판매량 기간 변경 (드롭박스: 7일/30일)
   *  - 기간 선택 = 판매량 정렬 활성화. 이미 sales 면 방향 유지, 아니면 내림차순으로 시작 */
  const setSalesPeriod = useCallback((p: '7d' | '30d') => {
    setSalesPeriodRaw(p)
    setSort((prev) => (prev?.key === 'sales' ? prev : { key: 'sales', dir: 'desc' }))
    setCurrentPage(1)
  }, [])

  /* ── 주문 로딩 상태 (주문 🔗 적용 → order_qty 영속화) ──── */
  const [isOrderLoading, setIsOrderLoading] = useState(false)

  // ══════════════════════════════════════════════════════════════
  // 필터 + 검색
  // ══════════════════════════════════════════════════════════════

  // 편집 핸들러가 참조할 최신 값 동기화 (identity 고정용 — 위 ref 선언 참고)
  itemsRef.current = items
  warehouseQtyRef.current = warehouseQtyMap

  const filteredItems = useMemo(() => {
    let result = items

    // ── STEP 0: 상태 필터 (활성/비활성/전체) ──────────────────────
    //   active(기본): 비활성 상품 숨김 / inactive: 비활성만 / all: 전체
    if (statusFilter === 'active') {
      result = result.filter((item) => item.item_status !== 'NOT_AVAILABLE')
    } else if (statusFilter === 'inactive') {
      result = result.filter((item) => item.item_status === 'NOT_AVAILABLE')
    }

    // ── STEP A: 필터 토글 (input/in_qty/out_qty/order/warehouse/c_stock/personal/no_barcode/note) ──
    //   각 필터는 '옵션 한 행이 조건에 맞는가' 만 정의하고,
    //   상품 단위 확장 여부는 [상품기준] 체크박스(applyMatchScope)가 정한다.
    let matchesFilter: ((item: RgItem) => boolean) | null = null
    if (activeFilter === 'input' || activeFilter === 'in_qty' || activeFilter === 'out_qty') {
      const col = activeFilter
      matchesFilter = (item) => {
        const v = item[col]
        return v != null && v > 0
      }
    }
    // 주문 필터: order_qty(주문 열) 가 1 이상인 행
    else if (activeFilter === 'order') {
      matchesFilter = (item) => item.order_qty != null && item.order_qty > 0
    }
    // 창고 재고 필터: 우리 창고 재고(si_stocks 합)가 1 이상인 행 — 표의 '창고' 열과 같은 barcode 조회
    else if (activeFilter === 'warehouse') {
      matchesFilter = (item) => !!item.barcode && (warehouseQtyMap.get(item.barcode) ?? 0) > 0
    }
    // C.재고 필터: 쿠팡 판매가능 재고(orderable_qty) 가 1 이상인 행
    //   값은 si_rg_item_data(재고 SKU 엑셀)에서 옵션 ID 로 붙인다 — 표의 'C.재고' 열과 동일.
    else if (activeFilter === 'c_stock') {
      matchesFilter = (item) => {
        const data = item.vendor_item_id ? itemDataMap.get(item.vendor_item_id) : undefined
        return (data?.orderable_qty ?? 0) > 0
      }
    }
    // 개인 필터: 개인주문 출고 예정 수량이 1 이상인 행 — 표의 '개인' 열과 같은 barcode 조회
    else if (activeFilter === 'personal') {
      matchesFilter = (item) => !!item.barcode && (personalOrderQtyMap.get(item.barcode) ?? 0) > 0
    }
    // NO 바코드 필터: barcode 가 비어있는(null/'') 행만
    else if (activeFilter === 'no_barcode') {
      matchesFilter = (item) => !item.barcode || item.barcode.trim() === ''
    }
    // 📌 노트 필터: note(메모) 데이터가 있는 행만
    else if (activeFilter === 'note') {
      matchesFilter = (item) => !!item.note && item.note.trim() !== ''
    }
    if (matchesFilter) result = applyMatchScope(result, matchesFilter, productScope)

    // ── STEP B: 검색어 (다중 검색 지원) ─────────────────────────
    //   콤마/개행/탭으로 구분된 여러 검색어를 OR 매칭한다.
    //   (구글 시트에서 세로로 드래그·복사한 값 붙여넣기 = 개행 구분)
    //   각 토큰의 매칭 규칙은 단일 검색과 동일: 숫자면 ID 정확 일치,
    //   그 외에는 상품명/옵션명/바코드 부분 일치.
    if (searchQuery) {
      const tokens = searchQuery
        .split(/[\n\r,\t]+/)
        .map((t) => t.trim())
        .filter(Boolean)

      if (tokens.length > 0) {
        // ── 노트검색 모드: si_rg_items.note 부분 일치 ──
        const matchNote = (item: RgItem, token: string): boolean =>
          !!item.note && item.note.toLowerCase().includes(token.toLowerCase())

        // ── 상품검색 모드(기존): 숫자=ID 정확 일치, 그 외=상품명/옵션명/바코드 부분 일치 ──
        const matchProduct = (item: RgItem, token: string): boolean => {
          if (/^\d+$/.test(token)) {
            return (
              item.seller_product_id === token ||
              item.seller_product_item_id === token ||
              item.vendor_item_id === token
            )
          }
          const q = token.toLowerCase()
          return (
            (!!item.option_name && item.option_name.toLowerCase().includes(q)) ||
            (!!item.seller_product_name && item.seller_product_name.toLowerCase().includes(q)) ||
            (!!item.barcode && item.barcode.toLowerCase().includes(q))
          )
        }

        const matchToken = searchMode === 'note' ? matchNote : matchProduct
        result = result.filter((item) => tokens.some((token) => matchToken(item, token)))
      }
    }

    // ── STEP C: 정렬 ──────────────────────────────────────────
    // 기본(정렬 미선택): 상품명 → 옵션명 (한글 오름차순)
    // 정렬 선택 시 — [상품기준] 체크박스에 따라:
    //   · 상품기준(기본): 상품(seller_product_id) 단위 합산값 기준 내림/오름차순.
    //     같은 상품의 옵션은 합산값이 같아 인접 유지 → 2차 정렬(상품명/옵션명).
    //   · 옵션기준: 옵션 자체 값 기준. 값이 0 인 옵션은 제외.
    //   · View / View 속도: 조회수는 상품 단위 값이라 체크박스와 무관하게 상품 값 그대로
    //     (합산 금지). 음수(하락)·0 도 의미 있는 값이므로 기록이 없는 상품만 제외.
    const nameCmp = (a: RgItem, b: RgItem): number => {
      const c = (a.seller_product_name ?? '').localeCompare(b.seller_product_name ?? '', 'ko')
      return c !== 0 ? c : (a.option_name ?? '').localeCompare(b.option_name ?? '', 'ko')
    }

    // ── 정렬 값 산출 (null = 정렬 대상 아님 → 제외) ──
    let sortValueOf: ((item: RgItem) => number | null) | null = null

    if (sort && (sort.key === 'views' || sort.key === 'view_speed')) {
      const viewMetric = sort.key === 'views' ? viewLatestOf : viewSpeedOf
      const prodValue = new Map<string, number | null>()
      sortValueOf = (it) => {
        if (!prodValue.has(it.seller_product_id)) {
          prodValue.set(
            it.seller_product_id,
            viewMetric(viewsDataMap.get(it.seller_product_id), recentViewDates),
          )
        }
        return prodValue.get(it.seller_product_id) ?? null
      }
    } else if (sort) {
      // 상품별 합산 (전체 items 기준 — 필터/검색과 무관하게 상품 총합 사용)
      const metricOf = (item: RgItem): number => {
        // 반품 계열은 Option ID 매칭이 불가해 itemDataMap 이 아니라
        // 상품명+옵션명 집계(returnAggMap)를 사용한다.
        if (sort.key === 'return_qty') {
          const agg = returnAggMap.get(makeReturnKey(item.seller_product_name, item.option_name))
          return agg?.qty ?? 0
        }
        // 기간판매량은 업로드한 엑셀 집계(옵션 ID 기준) — 판매자배송 + 로켓그로스 합
        if (sort.key === 'period_sales') {
          const ps = item.vendor_item_id ? periodSalesMap.get(item.vendor_item_id) : undefined
          return ps ? ps.rocket + ps.seller : 0
        }
        const data = item.vendor_item_id ? itemDataMap.get(item.vendor_item_id) : undefined
        if (!data) return 0
        if (sort.key === 'sales') {
          return (salesPeriod === '30d' ? data.recent_sales_qty_30d : data.recent_sales_qty_7d) ?? 0
        }
        if (sort.key === 'storage') return data.monthly_storage_fee ?? 0
        return data.orderable_qty ?? 0 // stock = C.재고
      }

      // 상품기준 = 상품 합산 / 옵션기준 = 옵션 자체 값.
      // 0(또는 음수) 값은 정렬 대상에서 제외 — 0보다 큰 값만 노출
      const positiveOrNull = (v: number): number | null => (v > 0 ? v : null)
      if (productScope) {
        const prodSum = new Map<string, number>()
        for (const it of items) {
          prodSum.set(it.seller_product_id, (prodSum.get(it.seller_product_id) ?? 0) + metricOf(it))
        }
        sortValueOf = (it) => positiveOrNull(prodSum.get(it.seller_product_id) ?? 0)
      } else {
        const optionValue = new Map<RgItem, number>()
        for (const it of result) optionValue.set(it, metricOf(it))
        sortValueOf = (it) => positiveOrNull(optionValue.get(it) ?? 0)
      }
    }

    if (sort && sortValueOf) {
      const valueOf = sortValueOf
      const dir = sort.dir
      const withValue = result.filter((it) => valueOf(it) != null)
      result = withValue.sort((a, b) => {
        const sa = valueOf(a) ?? 0
        const sb = valueOf(b) ?? 0
        if (sa !== sb) return dir === 'desc' ? sb - sa : sa - sb
        return nameCmp(a, b)
      })
    } else {
      result = [...result].sort(nameCmp)
    }

    return result
  }, [activeFilter, productScope, statusFilter, items, itemDataMap, warehouseQtyMap, returnAggMap, periodSalesMap, personalOrderQtyMap, viewsDataMap, recentViewDates, searchQuery, searchMode, sort, salesPeriod])

  const handleFilterToggle = (filter: FilterKey) => {
    setActiveFilter((prev) => (prev === filter ? null : filter))
    setCurrentPage(1)
  }

  const filteredCount = filteredItems.length
  const totalPages = Math.max(1, Math.ceil(filteredCount / pageSize))
  const startIdx = (currentPage - 1) * pageSize
  const pageItems = filteredItems.slice(startIdx, startIdx + pageSize)

  // ══════════════════════════════════════════════════════════════
  // 데이터 로드
  // ══════════════════════════════════════════════════════════════

  useEffect(() => {
    // ── 창고 재고 조회 (barcode → qty 합산, 페이지네이션 루프) ──
    const fetchWarehouseQty = async (userId: string): Promise<Map<string, number>> => {
      const wMap = new Map<string, number>()
      let from = 0
      const batchSize = 1000
      while (true) {
        const { data, error } = await supabase
          .from('si_stocks')
          .select('barcode, qty')
          .eq('user_id', userId)
          .range(from, from + batchSize - 1)
        if (error) { console.error('[창고 재고] 조회 오류:', error); break }
        if (!data || data.length === 0) break
        for (const row of data) {
          if (row.barcode) {
            wMap.set(row.barcode, (wMap.get(row.barcode) || 0) + (row.qty || 0))
          }
        }
        if (data.length < batchSize) break
        from += batchSize
      }
      return wMap
    }

    const loadItems = async () => {
      const userId = getUserId()
      if (!userId) return

      setLoading(true)
      try {
        const [rgItems, rgItemData, viewsData, warehouseMap, periodAgg, personalQty] = await Promise.all([
          fetchRgItems(userId),
          fetchRgItemData(userId),
          fetchViewsData(userId),
          fetchWarehouseQty(userId),
          // 저장된 기간판매량 (실패해도 나머지 화면은 뜨도록 개별 catch)
          fetchPeriodSalesAgg(userId).catch((e) => {
            console.error('[기간판매량] 조회 실패:', e)
            return new Map<string, PeriodSalesAgg>()
          }),
          // 개인주문 출고 예정 수량 ('개인' 열) — 동일하게 개별 catch
          fetchPersonalOrderQtyByBarcode(userId).catch((e) => {
            console.error('[개인주문 수량] 조회 실패:', e)
            return new Map<string, number>()
          }),
        ])

        setItems(rgItems)
        setPeriodSalesMap(periodAgg)
        setPersonalOrderQtyMap(personalQty)

        // ── itemDataMap (option_id → RgItemData) ──
        const dataMap = new Map<string, RgItemData>()
        for (const d of rgItemData) {
          if (d.option_id != null) dataMap.set(String(d.option_id), d)
        }
        setItemDataMap(dataMap)
        setReturnAggMap(buildReturnAggMap(rgItemData))

        // ── viewsDataMap (seller_product_id → Map<date, view>) ──
        const vMap = new Map<string, Map<string, number>>()
        for (const v of viewsData) {
          if (!vMap.has(v.item_id)) vMap.set(v.item_id, new Map())
          vMap.get(v.item_id)!.set(v.date, v.view)
        }
        setViewsDataMap(vMap)
        setRecentViewDates(getRecentViewDates(viewsData))

        // ── warehouseQtyMap (barcode → si_stocks.qty 합산) ──
        setWarehouseQtyMap(warehouseMap)
      } catch (error) {
        console.error('데이터 로드 실패:', error)
      } finally {
        setLoading(false)
      }
    }
    loadItems()
  }, [])

  // ══════════════════════════════════════════════════════════════
  // 상품 동기화 공통 — 목록 API → 옵션 ID 기준 병합 (purchaseService.syncRgItemsFromList)
  //   [리셋]    : 목록에 없는 옵션까지 정리 (직접 입력값은 남는다)
  //   [업데이트] : 신규 추가 + 기존 행의 목록 칼럼(노출상품 ID·상태·이름 등) 갱신, 삭제 없음
  // ══════════════════════════════════════════════════════════════

  /** 동기화 결과 → 안내 문구 */
  const describeSync = (title: string, r: RgSyncResult): string => {
    const lines = [
      title,
      `신규 ${r.inserted.toLocaleString()}건 · 갱신 ${r.updated.toLocaleString()}건 · 그대로 ${r.unchanged.toLocaleString()}건`,
    ]
    if (r.deleted > 0) lines.push(`목록에 없어 정리: ${r.deleted.toLocaleString()}건`)
    if (r.errors > 0) lines.push(`저장 실패: ${r.errors.toLocaleString()}건 (콘솔 확인)`)
    if (r.deleteSkipped) lines.push('저장 실패가 있어 정리(삭제)는 건너뛰었습니다. 다시 실행해 주세요.')
    return lines.join('\n')
  }

  const runListSync = async (removeMissing: boolean) => {
    const userId = getUserId()
    if (!userId) {
      alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      return
    }

    const setBusy = removeMissing ? setResetting : setUpdating
    const label = removeMissing ? '리셋' : '업데이트'

    setBusy(true)
    setUpdateProgress('목록 수집 중...')
    try {
      const products = await fetchAllRgProducts((count) => {
        setUpdateProgress(`목록 수집 중... (${count}개)`)
      })
      const allRgItems = products.flatMap((p) => mapListItemToRgItems(p, userId))

      const result = await syncRgItemsFromList(allRgItems, userId, { removeMissing }, setUpdateProgress)

      // 로컬 상태는 DB 에서 다시 읽는다 (직접 입력값이 남아 있으므로 목록 행으로 대체하면 안 된다)
      setItems(await fetchRgItems(userId))
      if (removeMissing) setCurrentPage(1)

      alert(describeSync(`${label} 완료!`, result))
    } catch (error) {
      console.error(`[${label}] 실패:`, error)
      alert(`${label} 중 오류가 발생했습니다.`)
    } finally {
      setBusy(false)
      setUpdateProgress('')
    }
  }

  // ── [리셋] — 진입 전 비밀번호 재확인 모달에서 이미 인증 완료 ──
  const handleReset = () => runListSync(true)

  // ── [업데이트] ──
  const handleUpdate = () => runListSync(false)

  // ══════════════════════════════════════════════════════════════
  // [RG 재고 xlsx] — 기존 엑셀 업로드 (이름만 변경)
  // ══════════════════════════════════════════════════════════════

  /* ── [기간판매량 xlsx] 업로드 ─────────────────────────────────
     엑셀의 판매량을 로켓그로스 상품에 매칭해 '기간' 열에 표시한다.
     · 로켓그로스 → 옵션 ID 직접 매칭
     · 판매자배송 → '바코드 연결' 과 동일한 6단계 규칙으로 매칭
     매칭 실패한 판매자배송(판매량 ≥ 1)은 엑셀로 자동 다운로드. */
  const handlePeriodSalesUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''   // 같은 파일 재선택 허용
    if (!file) return

    try {
      const rows = await readPeriodSalesFile(file)
      if (!validatePeriodSalesHeader(rows[0])) {
        alert('기간판매량 엑셀 형식이 아닙니다.\n(A열 옵션 ID, F열 판매방식, I열 판매량 필요)')
        return
      }

      const parsed = parsePeriodSalesRows(rows)
      if (parsed.length === 0) {
        alert('데이터 행이 없습니다.')
        return
      }

      const userId = getUserId()
      if (!userId) {
        alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
        return
      }

      const result = aggregatePeriodSales(parsed, items)
      setPeriodSalesMap(result.aggMap)

      // ── DB 저장 (엑셀 원본 A~S + 매칭 결과 전체) ──
      const saved = await savePeriodSales(parsed, userId)

      // ── 결과 요약 ──
      const lines = [
        `기간판매량 ${result.totalRows}행 적용 (저장 ${saved.success}건${saved.errors ? ` / 실패 ${saved.errors}` : ''})`,
        `- 로켓그로스: 매칭 ${result.rocketMatched} / 미매칭 ${result.rocketUnmatched}`,
        `- 판매자배송: 매칭 ${result.sellerMatched} / 미매칭 ${result.sellerUnmatched}`,
      ]
      if (result.unmatchedSellerRows.length > 0) {
        lines.push('', `판매량이 있는 미매칭 판매자배송 ${result.unmatchedSellerRows.length}건은 엑셀로 내려받습니다.`)
      }
      alert(lines.join('\n'))

      if (result.unmatchedSellerRows.length > 0) {
        await downloadUnmatchedSellerExcel(result.unmatchedSellerRows)
      }
    } catch (err: any) {
      console.error('[기간판매량] 업로드 실패:', err)
      alert(`기간판매량 업로드 실패: ${err.message}`)
    }
  }

  const handleRgExcelUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    const userId = getUserId()
    if (!userId) {
      alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      return
    }

    setIsUploading(true)
    setUploadProgress(0)
    setUploadStatus('파일을 읽는 중...')

    try {
      const binaryStr = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = (e) => resolve(e.target?.result as string)
        reader.onerror = () => reject(new Error('파일 읽기 실패'))
        reader.readAsBinaryString(file)
      })
      const workbook = XLSX.read(binaryStr, { type: 'binary' })
      const worksheet = workbook.Sheets[workbook.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as any[][]

      setUploadProgress(10)
      setUploadStatus('헤더 검증 중...')

      if (!rows[0] || !validateItemDataExcel(rows[0])) {
        alert('올바른 재고 SKU 엑셀 파일이 아닙니다.\n(Inventory ID, Option ID, SKU ID, Product name, Option name 헤더가 필요합니다)')
        return
      }

      setUploadProgress(20)
      setUploadStatus('데이터 파싱 중...')

      const { items: parsedItems, missing } = parseItemDataExcel(rows, userId)

      if (parsedItems.length === 0) {
        alert('파싱된 데이터가 없습니다. 엑셀 파일을 확인해주세요.')
        return
      }

      // 헤더를 못 찾은 컬럼이 있으면 해당 값이 전부 비게 되므로 먼저 알린다.
      // (쿠팡이 헤더명을 바꾸면 조용히 누락되는 것을 막기 위함)
      if (missing.length > 0) {
        const proceed = window.confirm(
          `엑셀에서 찾지 못한 컬럼이 ${missing.length}개 있습니다.\n`
          + `해당 값은 비어있는 상태로 저장됩니다.\n\n`
          + missing.slice(0, 10).join('\n')
          + (missing.length > 10 ? `\n… 외 ${missing.length - 10}개` : '')
          + `\n\n계속 진행할까요?`,
        )
        if (!proceed) return
      }

      setUploadProgress(40)
      setUploadStatus(`${parsedItems.length}건 저장 중...`)

      const { success, errors } = await saveRgItemData(parsedItems, userId)

      const freshData = await fetchRgItemData(userId)
      const dataMap = new Map<string, RgItemData>()
      for (const d of freshData) {
        if (d.option_id != null) dataMap.set(String(d.option_id), d)
      }
      setItemDataMap(dataMap)
      setReturnAggMap(buildReturnAggMap(freshData))

      setUploadProgress(100)
      setUploadStatus('완료!')

      alert(`엑셀 업로드 완료!\n성공: ${success.toLocaleString()}건, 실패: ${errors.toLocaleString()}건`)
    } catch (err: any) {
      console.error('[RG 재고 xlsx] 실패:', err)
      alert(`엑셀 업로드 중 오류가 발생했습니다.\n${err.message || ''}`)
    } finally {
      if (rgExcelInputRef.current) rgExcelInputRef.current.value = ''
      setTimeout(() => {
        setIsUploading(false)
        setUploadProgress(0)
        setUploadStatus('')
      }, 1500)
    }
  }

  // ══════════════════════════════════════════════════════════════
  // [쉽먼트 사이즈 xlsx] — si_coupang_shipment_size upsert
  // - 시트명 '상품별 사이즈 리포트' 강제 검증
  // - option_id 누락 행은 리스트로 알림
  // ══════════════════════════════════════════════════════════════

  const handleShipmentSizeExcelUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    const userId = getUserId()
    if (!userId) {
      alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      return
    }

    setIsUploading(true)
    setUploadProgress(0)
    setUploadStatus('파일을 읽는 중...')

    try {
      // STEP 1: 파일 읽기
      const binaryStr = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = (e) => resolve(e.target?.result as string)
        reader.onerror = () => reject(new Error('파일 읽기 실패'))
        reader.readAsBinaryString(file)
      })
      const workbook = XLSX.read(binaryStr, { type: 'binary' })

      setUploadProgress(20)
      setUploadStatus('시트 검증 및 파싱 중...')

      // STEP 2: 파싱 (시트명 불일치 시 throw)
      const { items: parsedItems, skippedRows } = parseShipmentSizeExcel(workbook, userId)

      if (parsedItems.length === 0 && skippedRows.length === 0) {
        alert('업로드할 데이터가 없습니다. 엑셀 파일을 확인해주세요.')
        return
      }

      setUploadProgress(40)
      setUploadStatus(`${parsedItems.length}건 저장 중...`)

      // STEP 3: 배치 upsert
      const { success, errors } = await saveShipmentSize(parsedItems, userId)

      setUploadProgress(100)
      setUploadStatus('완료!')

      // STEP 4: 완료 알림 (스킵된 행 리스트 포함, 50건 초과 시 축약)
      let message = `쉽먼트 사이즈 업로드 완료!\n성공: ${success.toLocaleString()}건, 실패: ${errors.toLocaleString()}건`
      if (skippedRows.length > 0) {
        const SKIP_PREVIEW = 50
        const previewRows = skippedRows.slice(0, SKIP_PREVIEW).join(', ')
        const suffix =
          skippedRows.length > SKIP_PREVIEW
            ? ` ...외 ${skippedRows.length - SKIP_PREVIEW}건`
            : ''
        message += `\n\noption_id 누락으로 스킵된 행:\n${previewRows}행${suffix}`
      }
      alert(message)
    } catch (err: any) {
      console.error('[쉽먼트 사이즈 xlsx] 실패:', err)
      alert(`쉽먼트 사이즈 업로드 중 오류가 발생했습니다.\n${err.message || ''}`)
    } finally {
      if (shipmentSizeExcelInputRef.current) shipmentSizeExcelInputRef.current.value = ''
      setTimeout(() => {
        setIsUploading(false)
        setUploadProgress(0)
        setUploadStatus('')
      }, 1500)
    }
  }

  // ══════════════════════════════════════════════════════════════
  // [바코드 연결 xlsx] — 엑셀 C열(vendor_item_id) ↔ E열(barcode)
  // ══════════════════════════════════════════════════════════════

  const handleBarcodeExcel = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return

    const userId = getUserId()
    if (!userId) {
      alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      return
    }

    try {
      // STEP 1: 파일 읽기
      const binaryStr = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = (e) => resolve(e.target?.result as string)
        reader.onerror = () => reject(new Error('파일 읽기 실패'))
        reader.readAsBinaryString(file)
      })
      const workbook = XLSX.read(binaryStr, { type: 'binary' })

      // STEP 2: 'data' 시트 선택
      const sheetName = workbook.SheetNames.find((n) => n.toLowerCase() === 'data')
        ?? workbook.SheetNames[0]
      const worksheet = workbook.Sheets[sheetName]
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as any[][]

      // STEP 3: 4행(index 3)부터 C열(vendor_item_id), E열(barcode)
      // 디버깅: 첫 행의 컬럼값 출력
      if (rows[3]) {
        console.log('[바코드 xlsx] 첫 데이터행(index 3) 전체:', rows[3])
        console.log('[바코드 xlsx] C열(index 2) raw:', rows[3][2], typeof rows[3][2])
        console.log('[바코드 xlsx] E열(index 4) raw:', rows[3][4], typeof rows[3][4])
      }
      // 헤더행도 출력 (컬럼 위치 확인용)
      if (rows[0]) console.log('[바코드 xlsx] 헤더행(0):', rows[0])
      if (rows[1]) console.log('[바코드 xlsx] 헤더행(1):', rows[1])
      if (rows[2]) console.log('[바코드 xlsx] 헤더행(2):', rows[2])

      const barcodeMap = new Map<string, string>()
      for (let i = 3; i < rows.length; i++) {
        const row = rows[i]
        if (!row) continue

        const vendorItemId = row[2] != null ? String(row[2]).trim() : ''
        const barcode = row[4] != null ? String(row[4]).trim() : ''

        if (vendorItemId && barcode) {
          barcodeMap.set(vendorItemId, barcode)
        }
      }

      console.log(`[바코드 xlsx] 엑셀에서 파싱된 barcodeMap: ${barcodeMap.size}건`)
      // 첫 5건 샘플 출력
      let sample = 0
      for (const [vid, bc] of barcodeMap) {
        if (sample >= 5) break
        console.log(`  엑셀 vendor_item_id="${vid}" → barcode="${bc}"`)
        sample++
      }

      if (barcodeMap.size === 0) {
        alert('매칭 가능한 바코드 데이터가 없습니다.\n(C열: vendor_item_id, E열: barcode)')
        return
      }

      // STEP 4: DB 업데이트
      const { updated, notFound } = await updateBarcodesFromMap(barcodeMap, userId)

      // STEP 5: 로컬 상태 갱신
      setItems((prev) =>
        prev.map((item) => {
          if (item.vendor_item_id && barcodeMap.has(item.vendor_item_id)) {
            return { ...item, barcode: barcodeMap.get(item.vendor_item_id)! }
          }
          return item
        }),
      )

      alert(`바코드 연결 완료!\n업데이트: ${updated}건, 미매칭: ${notFound}건`)
    } catch (err: any) {
      console.error('[바코드 연결 xlsx] 실패:', err)
      alert(`바코드 연결 중 오류가 발생했습니다.\n${err.message || ''}`)
    } finally {
      if (barcodeExcelInputRef.current) barcodeExcelInputRef.current.value = ''
    }
  }

  // ══════════════════════════════════════════════════════════════
  // [바코드 연동] — 쿠팡 상세 API → barcode 추출
  // ══════════════════════════════════════════════════════════════

  const handleBarcodeSync = async () => {
    const userId = getUserId()
    if (!userId) {
      alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      return
    }

    // 바코드 또는 대표 이미지가 비어 있는 아이템 (상세 API 로 바코드·이미지·가격·사이즈를 함께 채운다)
    const targets = items.filter(needsDetailSync)

    if (targets.length === 0) {
      alert('바코드·이미지가 비어 있는 아이템이 없습니다.')
      return
    }

    // 중복 제거된 seller_product_id 기준 예상 시간 (초당 5건)
    const uniqueSpIds = new Set(targets.map((t) => t.seller_product_id))
    const estimateSec = Math.ceil(uniqueSpIds.size / 5)
    const estimateLabel = estimateSec >= 120 ? `약 ${Math.ceil(estimateSec / 60)}분` : `약 ${estimateSec}초`
    const noBarcode = targets.filter((t) => !t.barcode).length
    const noImage = targets.filter((t) => !t.img_url).length

    if (!confirm(
      `대상 아이템: ${targets.length.toLocaleString()}건 (바코드 없음 ${noBarcode.toLocaleString()} · 이미지 없음 ${noImage.toLocaleString()})\n` +
      `상세 조회 대상: ${uniqueSpIds.size.toLocaleString()}건 (seller_product_id 기준)\n` +
      `예상 소요: ${estimateLabel}\n\n` +
      `바코드(비어 있을 때만) · 이미지 · 판매가 · 사이즈 · 노출상품명을 함께 채웁니다.\n진행하시겠습니까?`
    )) return

    setBarcodesyncing(true)
    setBarcodeSyncProgress('상세 조회 중...')

    try {
      const { found, notFound } = await fetchDetailsFromApi(
        targets,
        (done, total) => {
          setBarcodeSyncProgress(`조회 중... (${done}/${total})`)
        },
      )

      // 로컬 상태 갱신 (fetchDetailsFromApi가 target 행 객체를 직접 변경)
      setItems((prev) => [...prev])

      alert(`바코드 동기화 완료!\n저장한 옵션: ${found.toLocaleString()}건, 조회 실패 상품: ${notFound.toLocaleString()}건`)
    } catch (err: any) {
      console.error('[바코드 연동] 실패:', err)
      alert(`바코드 연동 중 오류가 발생했습니다.\n${err.message || ''}`)
    } finally {
      setBarcodesyncing(false)
      setBarcodeSyncProgress('')
    }
  }

  // ══════════════════════════════════════════════════════════════
  // 조회수: 콘솔 스크립트 생성 + CSV 업로드
  // ══════════════════════════════════════════════════════════════

  /* ── CSV 파일 입력 ref + 날짜 모달 상태 ────────────────────── */
  const viewsCsvInputRef = useRef<HTMLInputElement>(null)
  const [viewsDateModalOpen, setViewsDateModalOpen] = useState(false)
  const [viewsDateValue, setViewsDateValue] = useState('')

  /* ── [콘솔] 쿠팡 Wing 콘솔용 JS 스크립트 생성 → 클립보드 복사 ── */
  const handleViewsConsole = useCallback(() => {
    // ── 대상 결정: 선택된 항목 or 전체 (seller_product_id 중복 제거) ──
    // selectedIds는 filteredItems 인덱스 문자열 ("0","1",...) 저장
    const source = selectedIds.size > 0
      ? filteredItems.filter((_, idx) => selectedIds.has(String(idx)))
      : filteredItems
    const uniqueIds = [...new Set(
      source.map((r) => r.seller_product_id).filter(Boolean),
    )]

    if (uniqueIds.length === 0) {
      alert('조회할 상품이 없습니다.')
      return
    }

    // ── 콘솔 스크립트 생성 (쿠팡 Wing Vue.js 호환) ──
    //   · 한 번에 VIEWS_BATCH_SIZE 개씩 검색 (요청 횟수 최소화)
    //   · 이상 징후(결과 0건 / 페이지 정지 / 요소 없음)면 즉시 중단 — 재시도하지 않는다
    //   · 중단되더라도 그때까지 모은 데이터는 CSV 로 저장
    const script = `(async()=>{
const IDS=${JSON.stringify(uniqueIds)};
/* ── 설정 ─────────────────────────────────────────────
   대기 시간을 짧게 두면 서버에 부담을 주고 차단 위험이 커진다. */
const BATCH=${VIEWS_BATCH_SIZE};    /* 한 번에 검색할 상품 수 */
const D_INPUT=800;                  /* 검색어 입력 후 */
const D_SEARCH=4000;                /* 검색 실행 후 결과 대기 */
const D_PAGE=2500;                  /* 페이지 이동 후 */
const D_BATCH=5000;                 /* 배치 사이 휴식 */
const MAX_PAGES=300;                /* 무한 루프 방지 */

const wait=ms=>new Promise(r=>setTimeout(r,ms));
const results=[],seen=new Set();
let stop='';
const fail=m=>{stop=m;console.error('[조회수] 중단 — '+m);};
const firstRowText=()=>{const r=document.querySelector('table tbody tr.table-row');return r?r.textContent:'';};

const totalBatch=Math.ceil(IDS.length/BATCH);
console.log('[조회수] 시작: '+IDS.length+'개 상품, '+totalBatch+'배치 (배치당 '+BATCH+'개)');

for(let i=0;i<IDS.length;i+=BATCH){
  const bn=Math.floor(i/BATCH)+1;
  try{
    /* ── 검색어 입력 (Vue v-model 호환) ── */
    const ta=document.querySelector('.product-number-input textarea');
    if(!ta){fail('상품번호 입력창을 찾을 수 없습니다. Wing 상품조회 페이지가 맞는지 확인하세요.');break;}
    ta.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(ta,IDS.slice(i,i+BATCH).join(','));
    ta.dispatchEvent(new Event('input',{bubbles:true}));
    ta.dispatchEvent(new Event('change',{bubbles:true}));
    await wait(D_INPUT);

    /* ── 검색 실행 ── */
    const btn=document.querySelector('button[type="submit"]');
    if(!btn){fail('검색 버튼을 찾을 수 없습니다.');break;}
    btn.click();
    await wait(D_SEARCH);

    /* ── 결과 페이지 순회 ── */
    let page=1;
    while(page<=MAX_PAGES){
      const rows=document.querySelectorAll('table tbody tr.table-row');
      /* 결과 0건 = 차단·세션만료 가능성 → 재시도하지 않고 즉시 중단 */
      if(rows.length===0){fail('배치 '+bn+'/'+totalBatch+' '+page+'페이지 결과가 0건입니다. 차단 또는 로그인 만료일 수 있습니다.');break;}
      rows.forEach(row=>{
        const c=row.querySelectorAll('td');
        if(c.length<5)return;
        const id=(c[1]&&c[1].textContent||'').trim();
        if(!id||seen.has(id))return;
        seen.add(id);
        const nameEl=row.querySelector('.product-name-block');
        const name=(nameEl&&nameEl.textContent||'').trim();
        const views=((c[4]&&c[4].textContent||'0').trim()).replace(/,/g,'');
        results.push({name,id,views});
      });

      const nextBtn=document.querySelector('[data-wuic-partial="next"] a');
      if(!nextBtn||nextBtn.offsetParent===null)break;   /* 마지막 페이지 */
      const before=firstRowText();
      nextBtn.click();page++;
      await wait(D_PAGE);
      /* 눌렀는데 내용이 그대로면 응답이 막힌 것 → 중단 */
      if(firstRowText()===before){fail('페이지가 넘어가지 않습니다 (배치 '+bn+', '+page+'페이지).');break;}
    }
    if(stop)break;
    if(page>MAX_PAGES){fail('페이지 수가 비정상적으로 많습니다 ('+MAX_PAGES+'초과).');break;}
    console.log('[조회수] 배치 '+bn+'/'+totalBatch+' 완료 (누적 '+results.length+'건)');
  }catch(e){fail('예외 발생: '+((e&&e.message)||e));break;}

  if(i+BATCH<IDS.length){console.log('[조회수] '+(D_BATCH/1000)+'초 대기...');await wait(D_BATCH);}
}

/* ── CSV 저장 (중단됐어도 모은 만큼은 저장) ── */
if(results.length===0){console.warn('[조회수] 추출된 데이터가 없습니다.');return;}
const csv='\\uFEFF등록상품명,등록상품ID,상품조회수\\n'+results.map(r=>'"'+r.name.replace(/"/g,'""')+'","=""'+r.id+'""",'+r.views).join('\\n');
const a=document.createElement('a');
a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
a.download='coupang_views.csv';a.click();
if(stop){console.warn('[조회수] 중단되어 '+results.length+'건만 저장했습니다. 원인을 해결한 뒤 다시 실행하세요.');}
else{console.log('[조회수] 완료! 총 '+results.length+'건 CSV 저장됨');}
})();`

    // ── 클립보드 복사 (Electron 호환) ──
    const el = document.createElement('textarea')
    el.value = script
    el.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0'
    document.body.appendChild(el)
    el.select()
    document.execCommand('copy')
    document.body.removeChild(el)

    alert(
      `콘솔 스크립트가 클립보드에 복사되었습니다.\n`
      + `상품 ${uniqueIds.length}개 · 배치당 ${VIEWS_BATCH_SIZE}개 · 총 ${Math.ceil(uniqueIds.length / VIEWS_BATCH_SIZE)}배치\n\n`
      + `※ 오류가 나면 재시도 없이 즉시 중단되며,\n`
      + `   그때까지 모은 데이터는 CSV로 저장됩니다.`,
    )
  }, [items, filteredItems, selectedIds])

  /* ── [csv 업로드] STEP 1: 모달 열기 ─────────────────────────── */
  const handleViewsCsvClick = useCallback(() => {
    setViewsDateValue('')
    setViewsDateModalOpen(true)
  }, [])

  /* ── [csv 업로드] STEP 2: 날짜 확인 → 파일 선택 트리거 ──────
     날짜를 잘못 입력하면 V1~V5 순서가 통째로 어긋나므로(연도 오타 1건이
     계속 V5 를 차지) 형식·실재 여부·미래 날짜를 모두 막는다. */
  const handleViewsDateConfirm = useCallback(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(viewsDateValue)) {
      alert('날짜를 YYYY-MM-DD 형식으로 입력해주세요.')
      return
    }

    // 존재하지 않는 날짜 차단 (예: 2026-02-31 → Date 가 3월로 넘어간다)
    const [y, m, d] = viewsDateValue.split('-').map(Number)
    const parsed = new Date(y, m - 1, d)
    if (parsed.getFullYear() !== y || parsed.getMonth() !== m - 1 || parsed.getDate() !== d) {
      alert('존재하지 않는 날짜입니다. 다시 입력해주세요.')
      return
    }

    // 미래 날짜 차단 (오늘까지만 허용)
    if (viewsDateValue > todayString()) {
      alert(`미래 날짜는 입력할 수 없습니다. (오늘: ${todayString()})`)
      return
    }

    setViewsDateModalOpen(false)
    viewsCsvInputRef.current?.click()
  }, [viewsDateValue])

  /* ── [csv 업로드] STEP 3: 파일 선택 → CSV 파싱 → DB 저장 ──── */
  const handleViewsCsvUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const userId = getUserId()
    if (!userId) {
      alert('사용자 정보를 찾을 수 없습니다.')
      return
    }

    try {
      const text = await file.text()
      const rows = parseViewsCsv(text)

      if (rows.length === 0) {
        alert('CSV에서 유효한 데이터를 찾을 수 없습니다.')
        return
      }

      const { saved, errors } = await saveViewsData(rows, userId, viewsDateValue)

      // ── V1~V5 데이터 갱신 ──
      const freshViews = await fetchViewsData(userId)
      const vMap = new Map<string, Map<string, number>>()
      for (const v of freshViews) {
        if (!vMap.has(v.item_id)) vMap.set(v.item_id, new Map())
        vMap.get(v.item_id)!.set(v.date, v.view)
      }
      setViewsDataMap(vMap)
      setRecentViewDates(getRecentViewDates(freshViews))

      alert(`조회수 저장 완료!\n날짜: ${viewsDateValue}\n저장: ${saved}건${errors > 0 ? `, 실패: ${errors}건` : ''}`)
    } catch (err: any) {
      console.error('[조회수 CSV 업로드] 오류:', err)
      alert(`CSV 업로드 중 오류가 발생했습니다.\n${err.message || ''}`)
    } finally {
      if (viewsCsvInputRef.current) viewsCsvInputRef.current.value = ''
    }
  }, [viewsDateValue])

  // ══════════════════════════════════════════════════════════════
  // 인라인 편집 (input / in_qty / out_qty 공통)
  // ══════════════════════════════════════════════════════════════

  /** 셀 클릭 → 편집 모드 진입 (초기값은 셀 input 이 item 에서 직접 읽는다) */
  const handleCellClick = useCallback((itemId: string, field: EditableField) => {
    setEditingCell({ id: itemId, field })
  }, [])

  // ── 노트(문자열) 편집 ────────────────────────────────────────
  /** 노트 셀 클릭 → 편집 모드 진입 */
  const handleNoteClick = useCallback((itemId: string) => {
    setEditingNoteId(itemId)
  }, [])

  /** 노트 확정 → DB 원본과 비교 → 변경/되돌리기 판정 (handleCellBlur 와 동일 패턴) */
  const handleNoteBlur = useCallback((
    itemId: string,
    currentValue: string | null,
    draft: string,
  ) => {
    setEditingNoteId(null)
    const newValue = draft === '' ? null : draft

    // DB 원본 기록 (첫 편집 시에만)
    const origMap = dbOriginalNotesRef.current
    if (!origMap.has(itemId)) origMap.set(itemId, currentValue)
    const dbOriginal = origMap.get(itemId) ?? null

    // DB 원본과 동일 → 되돌리기 (pending 제거)
    if (newValue === dbOriginal) {
      setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, note: dbOriginal } : it)))
      setPendingNotes((prev) => {
        const next = new Map(prev)
        next.delete(itemId)
        return next
      })
      origMap.delete(itemId)
      return
    }

    // 변경됨 → 로컬 반영 + pending 기록
    setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, note: newValue } : it)))
    setPendingNotes((prev) => {
      const next = new Map(prev)
      next.set(itemId, newValue)
      return next
    })
  }, [])

  /** 상세 패널 비고 — 즉시 저장 (테이블 [저장] 거치지 않음) */
  const saveDetailNote = useCallback(async (itemId: string, note: string) => {
    const val = note.trim() === '' ? null : note.trim()
    setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, note: val } : it)))
    // 인라인 편집 pending 과 충돌 방지
    setPendingNotes((prev) => {
      const next = new Map(prev)
      next.delete(itemId)
      return next
    })
    dbOriginalNotesRef.current.delete(itemId)
    try {
      // supabase 는 실패해도 throw 하지 않는다 — 응답의 error 를 확인한다
      const { error } = await supabase.from('si_rg_items').update({ note: val }).eq('id', itemId)
      if (error) throw error
    } catch (e) {
      console.error('[saveDetailNote] 실패:', e)
      alert('비고 저장에 실패했습니다.')
    }
  }, [])

  /** 상세 패널 가격 변경 — 쿠팡 반영 성공 후 DB(sale_price·price_updated_at) 기록 */
  const saveDetailPrice = useCallback(async (itemId: string, price: number) => {
    const userId = getUserId()
    if (!userId) return
    const target = itemsRef.current.find((it) => it.id === itemId)
    const vid = target?.vendor_item_id
    if (!vid) return

    try {
      const updatedAt = await savePriceUpdate([vid], price, userId)
      setItems((prev) => prev.map((it) =>
        it.id === itemId ? { ...it, sale_price: price, price_updated_at: updatedAt } : it,
      ))
    } catch (e) {
      // 쿠팡 반영은 이미 끝난 상태 — 기록 실패만 알린다
      console.error('[saveDetailPrice] 실패:', e)
      alert('가격은 변경됐지만 수정 시각 저장에 실패했습니다.')
    }
  }, [])

  /** 셀 blur → DB 원본값과 비교 → 변경/되돌리기 판정 */
  const handleCellBlur = useCallback((
    itemId: string,
    field: EditableField,
    currentValue: number | null,
    draft: string,
  ) => {
    setEditingCell(null)
    const trimmed = draft.trim()
    let newValue = trimmed === '' ? null : Number(trimmed)

    // ── 출고(in_qty) 필드 상한 검증: 창고 수량을 초과할 수 없음 ──
    //   items/warehouseQtyMap 을 ref 로 읽어 콜백 identity 를 고정한다
    //   (매 렌더마다 바뀌면 메모된 행이 전부 다시 그려진다)
    if (field === 'in_qty' && newValue != null && newValue > 0) {
      const targetItem = itemsRef.current.find((it) => it.id === itemId)
      const maxQty = targetItem?.barcode
        ? (warehouseQtyRef.current.get(targetItem.barcode) ?? 0)
        : 0

      if (newValue > maxQty) {
        alert(`출고 수량은 창고 수량(${maxQty.toLocaleString()})을 초과할 수 없습니다.`)
        newValue = maxQty > 0 ? maxQty : null
      }
    }

    // ── DB 원본값 기록 (해당 필드의 첫 편집 시에만) ──
    const origMap = dbOriginalsRef.current
    const origRow = origMap.get(itemId)
    if (!origRow || !(field in origRow)) {
      // 아직 이 필드의 DB 원본이 기록되지 않음 → currentValue 가 DB 원본
      origMap.set(itemId, { ...origRow, [field]: currentValue })
    }

    const dbOriginal = origMap.get(itemId)![field] ?? null

    // ── DB 원본과 동일하면 되돌리기 → pendingEdits 에서 제거 ──
    if (newValue === dbOriginal) {
      // 로컬 상태를 DB 원본으로 복원
      setItems((prev) =>
        prev.map((item) =>
          item.id === itemId ? { ...item, [field]: dbOriginal } : item,
        ),
      )
      // pendingEdits 에서 해당 필드 제거
      setPendingEdits((prev) => {
        const next = new Map(prev)
        const existing = next.get(itemId)
        if (existing) {
          const { [field]: _, ...rest } = existing
          if (Object.keys(rest).length === 0) {
            next.delete(itemId)
          } else {
            next.set(itemId, rest)
          }
        }
        return next
      })
      // DB 원본 추적에서도 해당 필드 정리
      const origEntry = origMap.get(itemId)
      if (origEntry) {
        const { [field]: _, ...rest } = origEntry
        if (Object.keys(rest).length === 0) {
          origMap.delete(itemId)
        } else {
          origMap.set(itemId, rest)
        }
      }
      return
    }

    // ── 값이 변경됨 → 로컬 상태 반영 + pendingEdits 기록 ──
    setItems((prev) =>
      prev.map((item) =>
        item.id === itemId ? { ...item, [field]: newValue } : item,
      ),
    )

    setPendingEdits((prev) => {
      const next = new Map(prev)
      const existing = next.get(itemId) || {}
      next.set(itemId, { ...existing, [field]: newValue })
      return next
    })
  }, [])

  /** 일괄 저장 (input + in_qty + out_qty + note, 행 단위 병합) */
  /** @returns 저장 성공 여부 — 이탈 가드(UnsavedChangesGuard)가 이동 여부를 판단한다 */
  const handleSaveInputs = async (): Promise<boolean> => {
    if (pendingEdits.size === 0 && pendingNotes.size === 0) return true

    setSaving(true)
    try {
      const BATCH = 50
      const savedEdits: typeof pendingEdits = new Map()
      const savedNotes: typeof pendingNotes = new Map()

      // ── 숫자 필드 (input/in_qty/out_qty) ──
      const entries = Array.from(pendingEdits.entries())
      for (let i = 0; i < entries.length; i += BATCH) {
        const batch = entries.slice(i, i + BATCH)
        const responses = await Promise.all(
          batch.map(([id, changes]) =>
            supabase.from('si_rg_items').update(changes).eq('id', id).select('id'),
          ),
        )
        responses.forEach(({ data, error }, idx) => {
          const [id, changes] = batch[idx]
          // 0행 수정(그사이 지워진 행)도 실패다
          if (error || !data?.length) console.error('[저장] 수량 저장 실패:', id, error ?? '고친 행 없음')
          else savedEdits.set(id, changes)
        })
      }

      // ── 노트 (문자열) ──
      const noteEntries = Array.from(pendingNotes.entries())
      for (let i = 0; i < noteEntries.length; i += BATCH) {
        const batch = noteEntries.slice(i, i + BATCH)
        const responses = await Promise.all(
          batch.map(([id, note]) =>
            supabase.from('si_rg_items').update({ note }).eq('id', id).select('id'),
          ),
        )
        responses.forEach(({ data, error }, idx) => {
          const [id, note] = batch[idx]
          if (error || !data?.length) console.error('[저장] 노트 저장 실패:', id, error ?? '고친 행 없음')
          else savedNotes.set(id, note)
        })
      }

      // ── 저장된 값만 편집 기록에서 지운다 (실패한 행은 남겨 다시 [저장] 할 수 있게) ──
      //   저장하는 동안 다시 고친 칸은 지금 값을 편집 기록으로, 방금 저장한 값을 DB 원본으로 둔다
      const rowById = new Map(itemsRef.current.map((it) => [it.id, it]))
      const nextOriginals = new Map(dbOriginalsRef.current)
      const reEdited = new Map<string, Partial<Record<EditableField, number | null>>>()
      savedEdits.forEach((changes, id) => {
        const row = rowById.get(id)
        const originals = { ...nextOriginals.get(id) }
        const again: Partial<Record<EditableField, number | null>> = {}
        for (const field of Object.keys(changes) as EditableField[]) {
          const savedValue = changes[field] ?? null
          const current = row ? row[field] ?? null : savedValue
          if (Object.is(current, savedValue)) {
            delete originals[field]
          } else {
            originals[field] = savedValue
            again[field] = current
          }
        }
        if (Object.keys(originals).length > 0) nextOriginals.set(id, originals)
        else nextOriginals.delete(id)
        reEdited.set(id, again)
      })
      dbOriginalsRef.current = nextOriginals
      setPendingEdits((prev) => {
        const next = new Map(prev)
        savedEdits.forEach((changes, id) => {
          const entry = { ...next.get(id) }
          for (const field of Object.keys(changes) as EditableField[]) delete entry[field]
          const merged = { ...entry, ...reEdited.get(id) }
          if (Object.keys(merged).length > 0) next.set(id, merged)
          else next.delete(id)
        })
        return next
      })

      const reEditedNotes = new Map<string, string | null>()
      savedNotes.forEach((note, id) => {
        const row = rowById.get(id)
        const current = row ? row.note ?? null : note
        if (current === note) {
          dbOriginalNotesRef.current.delete(id)
        } else {
          dbOriginalNotesRef.current.set(id, note)
          reEditedNotes.set(id, current)
        }
      })
      setPendingNotes((prev) => {
        const next = new Map(prev)
        savedNotes.forEach((_, id) => next.delete(id))
        reEditedNotes.forEach((note, id) => next.set(id, note))
        return next
      })

      const failedEdits = entries.length - savedEdits.size
      const failedNotes = noteEntries.length - savedNotes.size
      if (failedEdits + failedNotes > 0) {
        alert(
          `저장하지 못한 행이 있습니다 (수량 ${failedEdits}건 · 노트 ${failedNotes}건).\n`
          + '저장하지 못한 값은 화면에 남아 있습니다 — 다시 [저장] 해 주세요.',
        )
        return false
      }
      return true
    } catch (err) {
      console.error('[저장] 실패:', err)
      alert('저장 중 오류가 발생했습니다.')
      return false
    } finally {
      setSaving(false)
    }
  }

  // ── 입력 열 초기화 (범위: 전체 / 입력 / 출고 / 반출, user_id 기준 — 화면 필터와 무관) ──
  //   고른 칼럼만 비우고, 저장 전 편집 중이던 값도 그 칼럼 것만 버린다.
  const handleResetInputs = async (scope: InputResetScope) => {
    const userId = getUserId()
    if (!userId) return

    const fields = fieldsOfResetScope(scope)
    const target = scope === 'all'
      ? '입력 · 출고 · 반출'
      : INPUT_RESET_OPTIONS.find((o) => o.scope === scope)!.label
    if (!confirm(`계정 전체 상품의 [${target}] 값을 초기화하시겠습니까?\n되돌릴 수 없습니다.`)) return

    setResettingInputs(true)
    try {
      const cleared = Object.fromEntries(fields.map((f) => [f, null])) as Partial<Record<EditableField, null>>
      const { error } = await supabase
        .from('si_rg_items')
        .update(cleared)
        .eq('user_id', userId)
        .or(fields.map((f) => `${f}.not.is.null`).join(','))
      if (error) throw error

      setPendingEdits((prev) => omitFieldsFromEditMap(prev, fields))
      dbOriginalsRef.current = omitFieldsFromEditMap(dbOriginalsRef.current, fields)
      setItems((prev) => prev.map((item) => ({ ...item, ...cleared })))
    } catch (err) {
      console.error('[입력 초기화] 실패:', err)
      alert('입력값 초기화 중 오류가 발생했습니다.')
    } finally {
      setResettingInputs(false)
    }
  }

  // ── 출고 카트 저장 뒤 화면의 출고 수량 맞추기 ─────────────────
  //   DB 는 si_outbound_cart_add 가 이미 고쳤다 — 여기서는 화면 값만 같게 한다.
  const applyInQtyUpdates = useCallback((updates: readonly OutboundRgUpdate[]) => {
    const inQtyById = new Map(updates.map((u) => [u.id, u.in_qty]))
    setItems((prev) => prev.map((item) => (
      item.id && inQtyById.has(item.id) ? { ...item, in_qty: inQtyById.get(item.id) ?? null } : item
    )))
  }, [])

  // ══════════════════════════════════════════════════════════════
  // 클립보드 복사 (구글 시트 TSV)
  // - 대상: 현재 filteredItems 중 input > 0 인 행
  // - 포맷 (22컬럼, 탭 구분):
  //     A,B: 빈칸
  //     C: seller_product_name
  //     D: option_name
  //     E: input (수량)
  //     F: barcode
  //     G~T: 빈칸 (14컬럼)
  //     U: vendor_item_id (= option_id)
  //     V: shipment_size_before (si_coupang_shipment_size JOIN)
  // ══════════════════════════════════════════════════════════════

  const [copying, setCopying] = useState(false)
  const [exporting, setExporting] = useState(false)

  /** TSV 안전용: 탭/개행 제거 */
  const sanitizeCell = (v: string | null | undefined): string =>
    (v ?? '').replace(/[\t\r\n]+/g, ' ').trim()

  const handleCopy = async () => {
    const targets = filteredItems.filter(
      (item) => item.input != null && item.input > 0,
    )

    if (targets.length === 0) {
      alert('복사할 데이터가 없습니다. (입력 수량이 1 이상인 행 없음)')
      return
    }

    setCopying(true)
    try {
      // ── 사이즈 조회: 대상 option_id 배치 .in() 쿼리 ──────────
      const userId = getUserId()
      const optionIds = targets
        .map((r) => r.vendor_item_id)
        .filter((id): id is string => !!id)

      const sizeMap = userId
        ? await fetchShipmentSizesByOptionIds(userId, optionIds)
        : new Map<string, string>()

      // ── TSV 조립 ──────────────────────────────────────────────
      const GAP = new Array(14).fill('') // G~T 빈 열
      const lines = targets.map((r) => {
        const optionId = r.vendor_item_id ?? ''
        const shipmentSizeBefore = optionId ? (sizeMap.get(optionId) ?? '') : ''

        const cols = [
          '', '',                                    // A, B
          sanitizeCell(r.seller_product_name),       // C
          sanitizeCell(r.option_name),               // D
          r.input != null ? String(r.input) : '',    // E
          sanitizeCell(r.barcode),                   // F
          ...GAP,                                    // G~T
          sanitizeCell(r.vendor_item_id),            // U
          sanitizeCell(shipmentSizeBefore),          // V
        ]
        return cols.join('\t')
      })
      const tsv = lines.join('\n')

      // ── execCommand 방식 (Electron + 웹 공용) ──
      const el = document.createElement('textarea')
      el.value = tsv
      el.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0'
      document.body.appendChild(el)
      el.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(el)

      if (!ok) throw new Error('execCommand copy 실패')

      // 사이즈 매칭 결과 표시
      const matched = Array.from(sizeMap.keys()).length
      alert(
        `${targets.length.toLocaleString()}건이 클립보드에 복사되었습니다.\n` +
        `(사이즈 매칭: ${matched.toLocaleString()}건 / 대상 ${optionIds.length.toLocaleString()}건)`,
      )
    } catch (err) {
      console.error('[복사] 실패:', err)
      alert('복사 중 오류가 발생했습니다.')
    } finally {
      setCopying(false)
    }
  }

  // ══════════════════════════════════════════════════════════════
  // [엑셀] — 지정 양식(A~J)으로 xlsx 다운로드
  //   A 등록상품id / B 옵션id / C 노출ID / D barcode / E 일반옵션id
  //   F 크기(빈칸) / G 무게(빈칸) / H 쿠팡사이즈 / I 등록상품명 / J 옵션명
  //   - 대상: 체크된 행 있으면 그 행, 없으면 현재 필터된 전체
  // ══════════════════════════════════════════════════════════════

  const handleExcelExport = async () => {
    const targets = selectedIds.size > 0
      ? filteredItems.filter((_, idx) => selectedIds.has(String(idx)))
      : filteredItems
    if (targets.length === 0) {
      alert('다운로드할 데이터가 없습니다.')
      return
    }

    setExporting(true)
    try {
      const userId = getUserId()

      // H: 쿠팡 사이즈 (si_coupang_shipment_size.shipment_size_before, option_id 매칭)
      const optionIds = targets
        .map((r) => r.vendor_item_id)
        .filter((v): v is string => !!v)
      const sizeMap = userId
        ? await fetchShipmentSizesByOptionIds(userId, optionIds)
        : new Map<string, string>()

      // E: 일반옵션id (si_coupang_items.option_id, barcode 매칭 — user 스코프)
      const barcodes = Array.from(
        new Set(targets.map((r) => r.barcode).filter((v): v is string => !!v)),
      )
      const generalOidMap = new Map<string, string>()
      if (userId && barcodes.length > 0) {
        const CHUNK = 200
        for (let i = 0; i < barcodes.length; i += CHUNK) {
          const chunk = barcodes.slice(i, i + CHUNK)
          const { data, error } = await supabase
            .from('si_coupang_items')
            .select('barcode, option_id')
            .eq('user_id', userId)
            .in('barcode', chunk)
          if (error) {
            console.error('[엑셀] si_coupang_items 조회 오류:', error)
            continue
          }
          for (const row of (data ?? []) as { barcode: string | null; option_id: string | null }[]) {
            if (row.barcode && row.option_id && !generalOidMap.has(row.barcode)) {
              generalOidMap.set(row.barcode, String(row.option_id))
            }
          }
        }
      }

      // ── aoa 조립 (헤더 + 데이터) ──
      const HEADERS = [
        '등록상품id', '옵션id', '노출ID', 'barcode', '일반옵션id',
        '크기', '무게', '쿠팡사이즈', '등록상품명', '옵션명',
      ]
      const rows = targets.map((r) => {
        const bc = r.barcode ?? ''
        const oid = r.vendor_item_id ?? ''
        return [
          r.seller_product_item_id ?? '',            // A 등록상품id
          oid,                                       // B 옵션id
          r.seller_product_id ?? '',                 // C 노출ID
          bc,                                        // D barcode
          bc ? (generalOidMap.get(bc) ?? '') : '',   // E 일반옵션id
          '',                                        // F 크기
          '',                                        // G 무게
          oid ? (sizeMap.get(oid) ?? '') : '',       // H 쿠팡사이즈
          r.seller_product_name ?? '',               // I 등록상품명
          r.option_name ?? '',                       // J 옵션명
        ]
      })

      const ws = XLSX.utils.aoa_to_sheet([HEADERS, ...rows])
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, ws, 'export')
      const today = new Date().toISOString().slice(0, 10)
      XLSX.writeFile(wb, `사입엑셀(${today}).xlsx`)
    } catch (err) {
      console.error('[엑셀] 실패:', err)
      alert('엑셀 다운로드 중 오류가 발생했습니다.')
    } finally {
      setExporting(false)
    }
  }

  // ══════════════════════════════════════════════════════════════
  // [주문 전송] — ft_carts + ft_cart_items 일괄 생성
  //   대상: [복사] 와 동일하게 filteredItems 중 input>0 인 행
  //   흐름: 1) 사전 검증 + 미저장 가드 → CartSelectModal 오픈
  //         2) 모달 [저장] → 학습용 스냅샷 저장 (purchaseSnapshotService)
  //         3) 실제 전송 (sendPurchaseOrdersPre) → 스냅샷에 전송 기록 / 실패면 스냅샷 삭제
  // ══════════════════════════════════════════════════════════════

  const [orderSending, setOrderSending] = useState(false)
  const [orderSendModalOpen, setOrderSendModalOpen] = useState(false)
  // 장바구니 선택 모달용 — 기존 카트 목록
  const [carts, setCarts] = useState<CartOption[]>([])
  const [cartsLoading, setCartsLoading] = useState(false)

  /** 전송 대상 (입력 값이 있는 행) */
  const orderSendTargets = useMemo(
    () => filteredItems.filter((item) => item.input != null && item.input > 0),
    [filteredItems],
  )

  /** [장바구니] 버튼 onClick — 검증 통과 시 모달 오픈 + 카트 목록 조회 */
  const handleOrderSend = useCallback(async () => {
    if (orderSendTargets.length === 0) {
      alert('입력 값이 있는 행이 없습니다.')
      return
    }
    if (pendingEdits.size > 0) {
      if (!confirm('저장하지 않은 변경이 있습니다. 그대로 전송하시겠어요?')) return
    }
    setOrderSendModalOpen(true)

    // 기존 카트 목록 조회 (실패해도 '신규' 생성은 가능하도록 모달은 유지)
    setCartsLoading(true)
    try {
      const orderUserId = await getOrderUserId()
      // 아직 처리 전(NEW) 카트만 추가 대상으로 노출한다
      setCarts(orderUserId ? await fetchCarts(orderUserId, { onlyNew: true }) : [])
    } catch (err) {
      console.error('[카트 목록] 조회 실패:', err)
      setCarts([])
    } finally {
      setCartsLoading(false)
    }
  }, [orderSendTargets, pendingEdits])

  /** 모달 [저장] — 실제 전송 + 사용자 알림 */
  const handleConfirmOrderSend = useCallback(async (target: CartTarget) => {
    const targets = filteredItems.filter(
      (item) => item.input != null && item.input > 0,
    )
    if (targets.length === 0) {
      alert('전송할 행이 없습니다.')
      return
    }
    const account = getCurrentLabelAccount()
    if (!account) {
      alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      return
    }

    setOrderSending(true)
    try {
      const orderUserId = await getOrderUserId()
      if (!orderUserId) {
        alert('로그인 사용자의 order_user_id 가 없습니다. 관리자에게 문의하세요.')
        return
      }

      // ── ① 학습용 스냅샷 — 저장하지 못하면 보내지 않는다 ──
      const snapshotId = crypto.randomUUID()
      try {
        await savePurchaseSnapshot(buildPurchaseSnapshotRows(
          items,
          targets,
          {
            itemDataMap,
            warehouseQtyMap,
            personalOrderQtyMap,
            periodSalesMap,
            viewsDataMap,
            recentViewDates,
            returnQtyOf: (item) =>
              returnAggMap.get(makeReturnKey(item.seller_product_name, item.option_name))?.qty,
          },
          {
            snapshotId,
            userId: account.id,
            username: account.username,
            cartName: target.mode === 'new'
              ? target.cartName.trim()
              : carts.find((c) => c.id === target.cartId)?.cart_name ?? null,
          },
        ))
      } catch (err: any) {
        console.error('[학습용 스냅샷] 저장 실패:', err)
        alert(`학습용 스냅샷 저장에 실패해 장바구니로 보내지 않았습니다.\n${err.message}`)
        return
      }

      // ── ② 장바구니 전송 ──
      let sent: Awaited<ReturnType<typeof sendPurchaseOrdersPre>>
      try {
        sent = await sendPurchaseOrdersPre(targets, orderUserId, target)
      } catch (err) {
        await deletePurchaseSnapshot(snapshotId, account.id).catch((e) => {
          // 남아도 cart_sent = false 라 학습에 쓰이지 않는다
          console.error('[학습용 스냅샷] 전송 실패 후 삭제 실패:', e)
        })
        throw err
      }

      // ── ③ 스냅샷에 전송 기록 (실패해도 전송은 끝난 것) ──
      const lines = [`${sent.count}건 전송 완료 (${sent.cartName})`]
      try {
        await markPurchaseSnapshotSent(snapshotId, account.id, sent.cartId, sent.cartName)
      } catch (err) {
        console.error(`[학습용 스냅샷] 전송 기록 실패 (snapshot_id ${snapshotId}):`, err)
        lines.push('학습용 스냅샷에 전송 기록을 남기지 못했습니다. (장바구니 전송은 정상)')
      }
      setOrderSendModalOpen(false)
      alert(lines.join('\n'))
    } catch (err: any) {
      console.error('[주문 전송] 실패:', err)
      alert(`주문 전송 실패: ${err.message}`)
      // 모달 유지 → 사용자가 다시 선택/입력해 재시도
    } finally {
      setOrderSending(false)
    }
  }, [
    filteredItems, items, carts, itemDataMap, warehouseQtyMap, personalOrderQtyMap,
    periodSalesMap, viewsDataMap, recentViewDates, returnAggMap,
  ])

  // ══════════════════════════════════════════════════════════════
  // 상품 상세 패널
  // ══════════════════════════════════════════════════════════════

  // 상품정보 칸 → [상품 상세] 탭, '주문' 열 칸 → [주문상황] 탭으로 연다
  const handleProductClick = useCallback((item: RgItem, tab: ProductDetailTab = 'detail') => {
    setDetailItem(item)
    setDetailTab(tab)
    setDetailPanelOpen(true)
  }, [])

  // ══════════════════════════════════════════════════════════════
  // 검색 & 선택
  // ══════════════════════════════════════════════════════════════

  const handleSearch = () => {
    setSearchQuery(searchValue.trim())
    setCurrentPage(1)
  }

  const handleSearchClear = () => {
    setSearchValue('')
    setSearchQuery('')
    setCurrentPage(1)
  }

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(pageItems.map((_, i) => String(startIdx + i))))
    } else {
      setSelectedIds(new Set())
    }
  }

  const handleSelectRow = useCallback((id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  // ══════════════════════════════════════════════════════════════
  // 페이지네이션
  // ══════════════════════════════════════════════════════════════

  const handlePageChange = (page: number) => {
    if (page < 1 || page > totalPages) return
    setCurrentPage(page)
  }

  const getPageNumbers = () => {
    const pages: (number | string)[] = []
    const maxVisible = 5

    if (totalPages <= maxVisible) {
      for (let i = 1; i <= totalPages; i++) pages.push(i)
    } else if (currentPage <= 3) {
      for (let i = 1; i <= maxVisible; i++) pages.push(i)
      if (totalPages > maxVisible) { pages.push('...'); pages.push(totalPages) }
    } else if (currentPage >= totalPages - 2) {
      pages.push(1); pages.push('...')
      for (let i = totalPages - maxVisible + 1; i <= totalPages; i++) pages.push(i)
    } else {
      pages.push(1); pages.push('...')
      for (let i = currentPage - 1; i <= currentPage + 1; i++) pages.push(i)
      pages.push('...'); pages.push(totalPages)
    }
    return pages
  }

  // ══════════════════════════════════════════════════════════════
  // 주문 수량 적용 (OrderModal [적용] 콜백)
  //   - 주문/취소/출고 합계(net)를 계산해 si_rg_items.order_qty 에 영속화
  //   - 클릭(적용) 시마다 order_qty 전체 초기화 후 재기록
  //   - 화면 '주문' 열은 item.order_qty 를 직접 표시 (메모리 즉시표시 제거)
  // ══════════════════════════════════════════════════════════════

  const loadOrderDelta = useCallback(
    async (includeTypes: ShipmentType[], excludeShipmentIds: string[], cartIds: string[] = []) => {
      const userId = getUserId()
      if (!userId) {
        alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
        return
      }

      setIsOrderLoading(true)
      try {
        // ── order_user_id 조달 (ft_users.id) ──
        // localStorage → si_users 테이블 순으로 조회하는 공용 헬퍼 사용
        // 주의: getUserId() 는 si_users.id 라 ft 조회용으로 사용 불가
        const orderUserId = await getOrderUserId()
        if (!orderUserId) {
          alert('로그인 사용자의 order_user_id 가 없어 주문 데이터를 조회할 수 없습니다.')
          return
        }

        // 현재 로드된 rg_items 의 barcode 추출 (ft_order_items.barcode 매칭용)
        const barcodeList = Array.from(
          new Set(
            items
              .map((it) => it.barcode)
              .filter((b): b is string => !!b),
          ),
        )

        // barcode 가 하나도 없으면 매칭 불가 → 빈 맵 (초기화만 수행)
        const map = barcodeList.length > 0
          ? await fetchOrderDelta(barcodeList, includeTypes, excludeShipmentIds, orderUserId)
          : new Map<string, OrderDelta>()

        // ── 영속화: order_qty 초기화 + net 저장 ──
        const barcodeToNet = new Map<string, number>()
        for (const [bc, delta] of map) barcodeToNet.set(bc, delta.net)
        const matched = await persistOrderQty(userId, barcodeToNet)

        // ── 카트(🛒): 선택 카트의 ft_cart_items.order_qty 합 → cart_qty ──
        //   체크 카트 없으면 빈 맵 → cart_qty 전체 초기화만 수행
        const cartMap = cartIds.length > 0
          ? await fetchCartQtyByBarcode(cartIds, orderUserId)
          : new Map<string, number>()
        const cartMatched = await persistCartQty(userId, cartMap)

        // ── 로컬 상태 갱신 (값 0 또는 미매칭 → null) ──
        setItems((prev) =>
          prev.map((it) => {
            const net = it.barcode ? (map.get(it.barcode)?.net ?? 0) : 0
            const cq = it.barcode ? (cartMap.get(it.barcode) ?? 0) : 0
            return {
              ...it,
              order_qty: net !== 0 ? net : null,
              cart_qty: cq !== 0 ? cq : null,
            }
          }),
        )

        alert(
          barcodeList.length === 0
            ? '연결된 바코드가 없어 주문 수량을 초기화했습니다. (먼저 바코드 연결을 실행하세요)'
            : `주문 수량 갱신 완료 (주문 ${matched.toLocaleString()} · 카트 ${cartMatched.toLocaleString()} 바코드)`,
        )
      } catch (e) {
        console.error('[loadOrderDelta]', e)
        alert('주문 데이터 적용 실패: ' + (e as Error).message)
      } finally {
        setIsOrderLoading(false)
      }
    },
    [items],
  )

  // ══════════════════════════════════════════════════════════════
  // 일괄 작업 (체크된 행) — 가격 변경 / 판매상태 변경
  //   - selectedIds 는 filteredItems 의 인덱스 문자열
  //   - 쿠팡 API rate limit 대응: 순차 호출 + 120ms 간격 + 진행 표시
  // ══════════════════════════════════════════════════════════════

  const selectedItems = useMemo(
    () => filteredItems.filter((_, idx) => selectedIds.has(String(idx))),
    [filteredItems, selectedIds],
  )

  const [bulkRunning, setBulkRunning] = useState(false)
  const [bulkProgress, setBulkProgress] = useState('')
  const bulkRunningRef = useRef(false)  // 재진입 방지 (드롭다운 hover 등)

  /** 일괄 동일 가격 적용 (비율 초과 항목은 API 가 거절 → 실패로 집계) */
  const handleBulkPrice = useCallback(async (price: number) => {
    if (bulkRunningRef.current) return
    if (selectedItems.length === 0) { alert('선택된 행이 없습니다.'); return }
    const targets = selectedItems.filter((it) => it.vendor_item_id)
    const skipped = selectedItems.length - targets.length
    if (targets.length === 0) { alert('선택된 행에 옵션ID(vendor_item_id)가 없습니다.'); return }

    bulkRunningRef.current = true
    setBulkRunning(true)
    let ok = 0
    const fails: string[] = []
    const successVids = new Set<string>()
    try {
      for (let i = 0; i < targets.length; i++) {
        const it = targets[i]
        setBulkProgress(`가격 변경 ${i + 1}/${targets.length}`)
        try {
          await updateVendorItemPrice(it.vendor_item_id!, price, false)
          ok++
          successVids.add(it.vendor_item_id!)
        } catch (e: any) {
          fails.push(`${it.option_name ?? it.vendor_item_id}: ${e?.message ?? '실패'}`)
        }
        await sleep(120)
      }
      // 성공 행: DB(sale_price·price_updated_at) 기록 + 로컬 갱신
      //   DB 기록이 실패해도 쿠팡 반영은 이미 끝났으므로 로컬은 갱신하고 로그만 남긴다.
      if (successVids.size > 0) {
        const userId = getUserId()
        let updatedAt: string | null = null
        if (userId) {
          try {
            updatedAt = await savePriceUpdate([...successVids], price, userId)
          } catch (e) {
            console.error('[handleBulkPrice] 가격 변경 시각 저장 실패:', e)
          }
        }
        setItems((prev) => prev.map((it) =>
          it.vendor_item_id && successVids.has(it.vendor_item_id)
            ? { ...it, sale_price: price, price_updated_at: updatedAt ?? it.price_updated_at ?? null }
            : it,
        ))
      }
    } finally {
      bulkRunningRef.current = false
      setBulkRunning(false)
      setBulkProgress('')
    }
    alert(bulkSummary('가격 변경', ok, fails, skipped))
  }, [selectedItems])

  /** 일괄 판매상태 변경 (resume=판매중 / stop=판매중지) */
  const handleBulkSale = useCallback(async (action: 'resume' | 'stop') => {
    if (bulkRunningRef.current) return
    if (selectedItems.length === 0) { alert('선택된 행이 없습니다.'); return }
    const targets = selectedItems.filter((it) => it.vendor_item_id)
    const skipped = selectedItems.length - targets.length
    if (targets.length === 0) { alert('선택된 행에 옵션ID(vendor_item_id)가 없습니다.'); return }

    const label = action === 'resume' ? '판매중' : '판매중지'
    bulkRunningRef.current = true
    setBulkRunning(true)
    let ok = 0
    const fails: string[] = []
    try {
      for (let i = 0; i < targets.length; i++) {
        const it = targets[i]
        setBulkProgress(`${label} ${i + 1}/${targets.length}`)
        try {
          await setVendorItemSale(it.vendor_item_id!, action)
          ok++
        } catch (e: any) {
          fails.push(`${it.option_name ?? it.vendor_item_id}: ${e?.message ?? '실패'}`)
        }
        await sleep(120)
      }
    } finally {
      bulkRunningRef.current = false
      setBulkRunning(false)
      setBulkProgress('')
    }
    alert(bulkSummary(label, ok, fails, skipped))
  }, [selectedItems])

  /** 일괄 비활성화/활성화 — si_rg_items.item_status 변경 (DB, 쿠팡 API 아님) */
  const [statusSaving, setStatusSaving] = useState(false)
  const handleBulkItemStatus = useCallback(async (status: 'NOT_AVAILABLE' | null) => {
    if (selectedItems.length === 0) { alert('선택된 행이 없습니다.'); return }
    const ids = selectedItems.map((it) => it.id).filter((id): id is string => !!id)
    if (ids.length === 0) { alert('선택된 행을 식별할 수 없습니다.'); return }

    setStatusSaving(true)
    try {
      await saveItemStatus(ids, status)
      const idSet = new Set(ids)
      setItems((prev) => prev.map((it) =>
        it.id && idSet.has(it.id) ? { ...it, item_status: status } : it,
      ))
      alert(`${status === 'NOT_AVAILABLE' ? '비활성화' : '활성화'} 완료 (${ids.length}건)`)
    } catch (e: any) {
      console.error('[handleBulkItemStatus] 실패:', e)
      alert('상품 상태 변경 중 오류가 발생했습니다.')
    } finally {
      setStatusSaving(false)
    }
  }, [selectedItems])

  // ══════════════════════════════════════════════════════════════
  // 셀 렌더링 헬퍼
  // ══════════════════════════════════════════════════════════════

  // 표 렌더러(renderCell)의 의존성이라 identity 를 고정한다.
  // 매 렌더 새로 만들면 메모된 행이 전부 다시 그려진다.
  const getItemData = useCallback(
    (item: RgItem): RgItemData | undefined =>
      item.vendor_item_id ? itemDataMap.get(item.vendor_item_id) : undefined,
    [itemDataMap],
  )

  const isNotItemWinner = useCallback(
    (item: RgItem): boolean => getItemData(item)?.item_winner === NOT_ITEM_WINNER,
    [getItemData],
  )

  // ── 반환 ────────────────────────────────────────────────────
  return {
    // 검색
    searchValue,
    setSearchValue,
    searchQuery,
    searchMode,
    setSearchMode,
    handleSearch,
    handleSearchClear,

    // 데이터
    items,
    loading,
    currentPage,
    setCurrentPage,
    pageSize,
    setPageSize,
    filteredItems,
    filteredCount,
    totalPages,
    startIdx,
    pageItems,
    itemDataMap,
    viewsDataMap,
    recentViewDates,

    // 필터
    activeFilter,
    handleFilterToggle,

    // [상품기준] 체크박스 — 필터·정렬 조건의 적용 단위
    productScope,
    setProductScope,

    // 정렬 (판매량/보관료/재고량)
    sort,
    handleSortToggle,
    setSortDir,
    salesPeriod,
    setSalesPeriod,

    // 상태 필터 (활성/비활성/전체)
    statusFilter,
    setStatusFilter,

    // 리셋 / 업데이트
    resetting,
    updating,
    updateProgress,
    handleReset,
    handleUpdate,

    // RG 재고 xlsx
    isUploading,
    uploadProgress,
    uploadStatus,
    rgExcelInputRef,
    handleRgExcelUpload,

    // 쉽먼트 사이즈 xlsx
    shipmentSizeExcelInputRef,
    handleShipmentSizeExcelUpload,

    // 바코드 연결 xlsx
    barcodeExcelInputRef,
    handleBarcodeExcel,

    // 바코드 연동
    barcodesyncing,
    barcodeSyncProgress,
    handleBarcodeSync,

    // 조회수
    handleViewsConsole,
    viewsCsvInputRef,
    handleViewsCsvClick,
    handleViewsCsvUpload,
    viewsDateModalOpen,
    setViewsDateModalOpen,
    viewsDateValue,
    setViewsDateValue,
    handleViewsDateConfirm,

    // 체크박스
    selectedIds,
    handleSelectAll,
    handleSelectRow,

    // 인라인 편집 (input / in_qty / out_qty 공통)
    editingCell,
    handleCellClick,
    handleCellBlur,

    // 노트(문자열) 인라인 편집
    editingNoteId,
    handleNoteClick,
    handleNoteBlur,
    pendingNotes,
    saveDetailNote,
    saveDetailPrice,

    // 저장 / 입력 초기화
    pendingEdits,
    saving,
    handleSaveInputs,
    resettingInputs,
    handleResetInputs,
    applyInQtyUpdates,

    // 클립보드 복사 (구글 시트 TSV)
    copying,
    handleCopy,

    // 엑셀 다운로드 (A~J 양식)
    exporting,
    handleExcelExport,

    // 주문 전송
    orderSending,
    orderSendModalOpen,
    setOrderSendModalOpen,
    handleOrderSend,
    handleConfirmOrderSend,
    carts,
    cartsLoading,
    orderSendCount: orderSendTargets.length,

    // 상품 상세
    detailPanelOpen,
    setDetailPanelOpen,
    detailItem,
    detailTab,
    handleProductClick,

    // 페이지네이션
    handlePageChange,
    getPageNumbers,

    // 셀 헬퍼
    getItemData,
    isNotItemWinner,

    // 주문 (주문 모달 → order_qty 영속화)
    isOrderLoading,
    loadOrderDelta,

    // 일괄 작업 (가격 / 판매상태 / 비활성화)
    bulkRunning,
    bulkProgress,
    handleBulkPrice,
    handleBulkSale,
    statusSaving,
    handleBulkItemStatus,

    // 창고 재고
    warehouseQtyMap,

    // 반품 집계 (상품명+옵션명 기준)
    returnAggMap,

    // 개인주문 출고 예정 수량 ('개인' 열, barcode 기준)
    personalOrderQtyMap,
    // 기간판매량 (업로드 세션 동안만 유지)
    periodSalesMap,
    periodSalesInputRef,
    handlePeriodSalesUpload,
  }
}
