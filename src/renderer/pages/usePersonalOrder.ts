/* ================================================================
   개인주문 페이지 — 커스텀 훅
   - 상태 관리, 데이터 로드, 핸들러, 필터/페이지네이션 로직
   ================================================================ */

import { useState, useRef, useMemo, useCallback, useEffect } from 'react'
import * as XLSX from 'xlsx'
import { downloadStyledWorkbook, type CellInput } from '../services/inboundExcelService'
import {
  fetchAllOrdersheets,
  fetchAllReturnRequests,
  mapOrderToRows,
  savePersonalOrders,
  fetchPersonalOrders,
  acknowledgeOrders,
  updateOrderStatusToInstruct,
  updatePendingInvoiceNumbers,
  fetchTrackingNumbers,
  cleanupStaleTracking,
  cleanupStaleNotes,
  fetchOrderNotes,
  saveOrderNote,
  saveOrderRowPatches,
  STATUS_MAP,
  STATUS_REVERSE_MAP,
  type OrderRowPatch,
  type PersonalOrderRow,
} from '../services/personalOrderService'
import {
  fetchFulfillmentData,
  fetchOrderCartKeys,
  fetchOrderCartQty,
  PENDING_CART_STATUSES,
  fetchCancelMetaForItems,
  fetchShipmentsWithin,
  fetchShipmentDetails,
  makeFulfillmentKey,
  deriveFulfillmentState,
  deriveFulfillmentStatus,
  EMPTY_AGG,
  type FulfillmentAgg,
  type FulfillmentStatus,
  type OrderItemDetail,
  type ShipmentPickerOption,
  type ShipmentDetailRow,
} from '../services/orderFulfillmentService'
import {
  barcodeLinkTargets,
  fetchRgItemsWithBarcode,
  matchBarcodes,
  saveBarcodes,
} from '../services/barcodeMatchingService'
import {
  parsePdfInvoices,
  splitAndUploadPages,
  printMultipleInvoices,
  fetchInvoiceOrderIds,
  findOrphanInvoiceOrderIds,
  deleteInvoicesByOrderIds,
  type ParsedInvoicePage,
  type InvoiceUploadSummary,
} from '../services/invoiceService'
import {
  sendPersonalOrdersPre,
  fetchCarts,
  type CartOption,
  type CartTarget,
} from '../services/orderSendService'
import { StockService } from '../services/stockService'
import {
  EXTRA_SHIP_EXCEL_PREFIX,
  EXTRA_SHIP_LABEL,
  EXTRA_SHIP_TAB_STATUS,
  extraShipQtyOf,
  isExtraShipPending,
  isPreInvoiceStatus,
  planExtraShipPatches,
  releaseExtraShipPatch,
} from '../services/extraShipmentService'
import {
  allocateOutbound,
  OUTBOUND_SHIPMENT_DAYS,
  type OutboundAlloc,
  type OutboundDemand,
  type OutboundPrepSelection,
  type OutboundStockRow,
} from '../services/outboundPrepService'
import type { ProgressStep } from '../components/common/ProgressModal'
import type { AuthUser } from '../types/auth'

// ── 상수 ──────────────────────────────────────────────────────────
export const PAGE_SIZE = 100

/** 주문 상태 탭 */
export const ORDER_STATUS_TABS = [
  '전체',
  '결제완료',
  '상품준비중',
  '배송지시',
  '배송중',
  '배송완료',
  '업체직송',
] as const

export type OrderStatusTab = (typeof ORDER_STATUS_TABS)[number]

/**
 * 테이블 컬럼 정의
 * - 2026-11-11: '상태'(fulfillment 점·🛒) 는 상품정보 칸의 상품명 바로 뒤로, '합배송' 배지는 수취인 칸으로 옮겼다.
 *   두 열이 비운 폭(36px + 56px)은 상품정보(268→336px) · 수취인(80→104px)에 나눠 줬다.
 */
export const COLUMNS = [
  { key: 'order_id',       label: '주문번호',   width: '70px'  },
  { key: 'barcode',        label: '바코드',    width: '70px'  },
  { key: 'invoice_no',     label: '운송장번호', width: '100px' },
  { key: 'product_info',   label: '상품정보',  width: '336px' },
  { key: 'receiver_name',  label: '수취인',    width: '104px' },
  { key: 'shipping_count', label: '수량',      width: '50px'  },
  { key: 'status_label',   label: '주문상태',  width: '82px'  },
  { key: 'estimated_shipping_date', label: '출고예정', width: '60px' },
  { key: 'ordered_at_label', label: '주문일', width: '60px' },
  { key: 'stock',          label: '재고',      width: '44px'  },
  { key: 'ff_arrival',     label: '입고',      width: '36px'  },
  { key: 'ff_packed',      label: '포장',      width: '36px'  },
  { key: 'ff_cancel',      label: '취소',      width: '36px'  },
  { key: 'ff_shipped',     label: '출고',      width: '36px'  },
] as const

// ── 상태 점 설정 ──────────────────────────────────────────────────
// 상태 판정 로직은 orderFulfillmentService.deriveFulfillmentStatus 로 공유
export type StatusType = FulfillmentStatus

export const STATUS_DOT_LABELS: Record<StatusType, string> = {
  shipped: '출고완료',
  green: '포장완료',
  red: '전량취소',
  gray: '미발송',
  multi: '확인 필요 (중복 주문·세트 일부 취소)',
  cart: '카트',
  none: '미주문',
}

// ── 주문상태 배지 색상 ────────────────────────────────────────────
//   쿠팡 API 상태코드(row.status) 기준 — 한글 라벨이 바뀌어도 안전하도록
//   STATUS_MAP 의 key 를 그대로 사용한다. 미정의 코드는 gray 로 처리.
export type StatusBadgeTone = 'gray' | 'yellow' | 'orange' | 'green'

export const STATUS_BADGE_TONE: Record<string, StatusBadgeTone> = {
  ACCEPT:         'gray',    // 결제완료
  INSTRUCT:       'yellow',  // 상품준비중
  DEPARTURE:      'orange',  // 배송지시
  DELIVERING:     'green',   // 배송중
  FINAL_DELIVERY: 'green',   // 배송완료
  NONE_TRACKING:  'gray',    // 업체직송
}

// ── 유틸 ──────────────────────────────────────────────────────────

/** 날짜 포맷 (yyyy-MM-dd HH:mm) */
export function formatDateTime(isoStr: string | null): string {
  if (!isoStr) return ''
  try {
    const d = new Date(isoStr)
    const yyyy = d.getFullYear()
    const MM = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const HH = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    return `${yyyy}-${MM}-${dd} ${HH}:${mm}`
  } catch {
    return ''
  }
}

/** 날짜만 포맷 (yyyy-MM-dd) — 시간 제외 */
export function formatDate(isoStr: string | null): string {
  return formatDateTime(isoStr).slice(0, 10)
}

// ── 쿠팡 DeliveryList 엑셀 헤더 ────────────────────────────────────
const DELIVERY_HEADERS = [
  '번호', '묶음배송번호', '주문번호', '택배사', '운송장번호',
  '분리배송 Y/N', '분리배송 출고예정일', '주문시 출고예정일',
  '출고일(발송일)', '주문일', '등록상품명', '등록옵션명',
  '노출상품명(옵션명)', '노출상품ID', '옵션ID',
  '최초등록등록상품명/옵션명', '업체상품코드', '바코드',
  '결제액', '배송비구분', '배송비', '도서산간 추가배송비',
  '구매수(수량)', '옵션판매가(판매단가)', '구매자', '구매자전화번호',
  '수취인이름', '수취인전화번호', '우편번호', '수취인 주소',
  '배송메세지', '상품별 추가메시지', '주문자 추가메시지',
  '배송완료일', '구매확정일자', '개인통관번호(PCCC)',
  '통관용수취인전화번호', '기타', '결제위치', '배송유형',
]

/** 대기 운송장(pending_invoice_number) 글자색 — 화면 표(주황 #C2410C)와 동일 */
const PENDING_INVOICE_ARGB = 'FFC2410C'

/** 출고엑셀 Delivery/합배송 시트의 택배사 고정값 */
const OUTBOUND_CARRIER_NAME = 'CJ 대한통운'

/**
 * 운송장번호 셀 — 화면 표(PersonalOrder invoice_no 열)와 동일한 규칙.
 *   확정 운송장 > 대기 운송장(주황) > 빈칸
 * withPending=false 면 기존 동작(확정 운송장만)을 유지한다.
 */
function buildInvoiceCell(r: PersonalOrderRow, withPending: boolean): CellInput {
  const inv = (r.invoice_number ?? '').trim()
  if (inv) return inv
  if (!withPending) return r.invoice_number
  const pending = (r.pending_invoice_number ?? '').trim()
  return pending ? { v: pending, color: PENDING_INVOICE_ARGB } : ''
}

interface DeliveryAoAOptions {
  /** 등록상품명 앞에 붙일 박스 접두 */
  boxPrefixOf?: (r: PersonalOrderRow) => string
  /**
   * 운송장번호 열을 화면 표와 동일하게 출력.
   * 확정 운송장이 없으면 대기 운송장을 주황색으로 채운다.
   * (일반 [엑셀] 은 XLSX 로 저장돼 서식 셀을 못 다루므로 기본 false)
   */
  pendingInvoice?: boolean
  /** 택배사 열 고정값 — 미지정 시 주문 데이터의 택배사를 그대로 사용 */
  carrierName?: string
  /** 구매수(수량) 칸 값 — 미지정 시 주문 수량. 추가출고건은 이번에 보낼 수량을 적는다 */
  qtyOf?: (r: PersonalOrderRow) => number
  /**
   * 운송장번호 칸을 비울 행 — 추가출고건은 주문에 이미 나간 송장이 적혀 있어
   * 그대로 두면 새 송장을 뽑지 못한다
   */
  blankInvoice?: (r: PersonalOrderRow) => boolean
}

/**
 * DeliveryList aoa 생성 (헤더 + 행).
 * - 기존 [엑셀] 과 출고엑셀 Delivery/합배송 시트가 공유.
 */
function buildDeliveryAoA(
  rows: PersonalOrderRow[],
  opts: DeliveryAoAOptions = {},
): CellInput[][] {
  const { boxPrefixOf, pendingInvoice = false, carrierName, qtyOf, blankInvoice } = opts

  const body = rows.map((r, i) => [
    i + 1, r.shipment_box_id, r.order_id,
    carrierName ?? r.delivery_company_name,
    blankInvoice?.(r) ? '' : buildInvoiceCell(r, pendingInvoice),
    r.split_shipping || 'N', r.planned_shipping_date ?? '',
    r.estimated_shipping_date ?? '',
    r.in_transit_date_time ? formatDateTime(r.in_transit_date_time) : '',
    r.ordered_at ? formatDateTime(r.ordered_at) : '',
    (boxPrefixOf ? boxPrefixOf(r) : '') + r.item_name, r.option_name, r.product_name, r.product_id, r.vendor_item_id,
    `${r.item_name},${r.option_name}`, r.external_vendor_sku_code, r.barcode,
    r.order_price_units, '무료', 0, 0, qtyOf ? qtyOf(r) : r.shipping_count, r.sales_price_units,
    r.orderer_name, r.receiver_safe_number, r.receiver_name, r.receiver_safe_number,
    r.receiver_post_code, r.receiver_address, r.parcel_print_message, '', '',
    r.delivered_date ? formatDateTime(r.delivered_date) : '', '', '', '', '',
    r.refer, r.shipment_type,
  ])
  return [DELIVERY_HEADERS, ...body]
}

/** 행 데이터 → 테이블 표시용 값 추출 */
export function getCellValue(row: PersonalOrderRow, key: string): string {
  switch (key) {
    case 'product_info':
      return row.item_name + (row.option_name ? ` / ${row.option_name}` : '')
    case 'status_label':
      return STATUS_MAP[row.status] ?? row.status
    case 'ordered_at_label':
      return formatDate(row.ordered_at)
    case 'estimated_shipping_date':
      return row.estimated_shipping_date ?? ''
    default:
      return String((row as any)[key] ?? '')
  }
}

// ── 행 유일 키 헬퍼 ───────────────────────────────────────────────
//   selectedIds / focusedCell.rowKey 의 통일된 키.
//   row.id (uuid) 우선, 없으면 (shipment_box_id|vendor_item_id) fallback.
export function getRowKey(r: PersonalOrderRow): string {
  return r.id ?? `${r.shipment_box_id}|${r.vendor_item_id ?? ''}`
}

/** 주문일 → ms (선착순 정렬용). 없거나 읽을 수 없으면 0 */
function orderedAtMs(r: PersonalOrderRow): number {
  const t = r.ordered_at ? new Date(r.ordered_at).getTime() : 0
  return Number.isFinite(t) ? t : 0
}

// ── 출고준비 배정 (rowKey → 값) ─────────────────────────────────────
//   형식 · 규칙은 services/outboundPrepService.ts (OutboundAlloc)
//   boxStr 은 출고엑셀 등록상품명 접두(boxPrefixOf) — 형식을 바꾸면 엑셀이 바뀐다

// ── 드로어 선택 아이템 타입 ─────────────────────────────────────────
export interface DrawerItemState {
  ids: string[]                 // ft_order_items.id 배열 (재주문 등 복수)
  itemName: string | null
  optionName: string | null
  orderNo: string | null        // 표시/송장용 (ft_order_items.order_no)
  itemNo: string | null
  productNo: string | null
  sellerProductId: string | null // 등록id (드로어 상품명 아래 표시)
  vendorItemId: string | null    // 옵션id (드로어 상품명 아래 표시)
  noteOrderNo: string | null    // 비고 키 = 화면 order_id
  noteOptionId: string | null   // 비고 키 = 화면 vendor_item_id
}

// ══════════════════════════════════════════════════════════════════
// 커스텀 훅
// ══════════════════════════════════════════════════════════════════

export function usePersonalOrder() {
  // ── 상태 ──────────────────────────────────────────────────────
  // 배송 탭 다중 선택 — 빈 Set = '전체'(모든 상태). 기본 '상품준비중'
  const [selectedTabs, setSelectedTabs] = useState<Set<OrderStatusTab>>(new Set(['상품준비중']))
  const [searchValue, setSearchValue] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [items, setItems] = useState<PersonalOrderRow[]>([])
  const [loading, setLoading] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [acknowledging, setAcknowledging] = useState(false)
  const [showUnorderedOnly, setShowUnorderedOnly] = useState(false)
  const [showReleaseStopOnly, setShowReleaseStopOnly] = useState(false)
  const [showNoInvoiceOnly, setShowNoInvoiceOnly] = useState(false)
  const [showReorderOnly, setShowReorderOnly] = useState(false)
  // 📌 노트 필터: 고객주문 비고(note) 데이터가 있는 행만 보기
  const [showNoteOnly, setShowNoteOnly] = useState(false)
  // 🛒 카트 필터: status='ORDER' 카트에 담긴(미주문) 행만 보기
  const [showCartOnly, setShowCartOnly] = useState(false)
  // 상태 점(green/red/gray) 필터 — 멀티 선택(OR). 빈 Set = 필터 없음
  const [selectedStatuses, setSelectedStatuses] = useState<Set<StatusType>>(new Set())

  // ── 송장 파일 매칭 Set (Storage 에서 일괄 로드) ───────────
  const [invoiceOrderIds, setInvoiceOrderIds] = useState<Set<string>>(new Set())

  // ── 송장 xlsx 운송장 번호 (si_personal_order_tracking) ────
  const [trackingMap, setTrackingMap] = useState<Map<string, string>>(new Map())

  // ── 재고 (si_stocks) — barcode → 총수량(모든 로케이션 합산) ────
  const [stockMap, setStockMap] = useState<Map<string, number>>(new Map())

  // ── 송장 통합 업로드(엑셀+PDF) 모달 상태 ──────────────────
  const [invoiceUploadModalOpen, setInvoiceUploadModalOpen] = useState(false)
  const [invoiceUploading, setInvoiceUploading] = useState(false)
  const [invoiceUpdating, setInvoiceUpdating] = useState(false)
  // PDF 파싱은 비용이 크므로 동일 File 재파싱을 피하기 위한 캐시 (분석/업로드 공용).
  // PDF 는 분할되어 여러 개가 올라올 수 있으므로 File 별로 캐싱한다.
  const parsedPdfCacheRef = useRef<Map<File, ParsedInvoicePage[]>>(new Map())

  // ── fulfillment 상태 (키: `${order_id}|${option_id}`) ─────────
  const [aggMap, setAggMap] = useState<Map<string, FulfillmentAgg>>(new Map())
  // ft_order_items.id → 행별 집계 (재주문 세대·세트 구성품 단위 판정용)
  const [itemAggMap, setItemAggMap] = useState<Map<string, FulfillmentAgg>>(new Map())
  const [orderItemsMap, setOrderItemsMap] = useState<Map<string, OrderItemDetail[]>>(new Map())
  const [reorderCountMap, setReorderCountMap] = useState<Map<string, number>>(new Map())
  // 카트에 담긴 줄 (복합 키: order_id|vendor_item_id → 담긴 수량) — '카트(🛒)' 판정 · 출고준비 재고 배정용
  //   장바구니(NEW) · 주문대기(ORDER) 카트를 모두 본다 (PENDING_CART_STATUSES — 서버 자동 주문과 같은 기준).
  //   자동 주문이 만든 카트는 [주문] 을 누를 때까지 장바구니에 있어서, 주문대기만 보면 방금 담긴 줄이
  //   '미주문' 으로 보인다. 수량까지 읽는 이유: 자동 주문은 재고만큼 빼고 담으므로(재고 1 + 카트 2)
  //   모자란 만큼은 [출고준비] '재고 — 미주문건만' 이 재고에서 배정해야 한다.
  const [cartQtyMap, setCartQtyMap] = useState<Map<string, number>>(new Map())
  const cartKeySet = useMemo(() => new Set(cartQtyMap.keys()), [cartQtyMap])
  // 위 fulfillment 값을 지금 주문 목록 기준으로 다 받았는가 — 조회 중 · 실패면 false.
  //   false 면 모든 줄이 '미주문'으로 보이므로 [출고준비] '재고 — 미주문건만' 을 막는다
  const [fulfillmentReady, setFulfillmentReady] = useState(false)

  // ── 드로어 선택 상태 ──────────────────────────────────────────
  const [selectedDrawerItem, setSelectedDrawerItem] = useState<DrawerItemState | null>(null)

  // ── 고객주문 비고(note) Map<`${order_id}|${vendor_item_id}`, note> ──
  const [noteMap, setNoteMap] = useState<Map<string, string>>(new Map())

  // ── 출고준비 (쉽먼트 입고분 → 재고 순서로 주문 바코드에 배정) ──────────
  const [outboundActive, setOutboundActive] = useState(false)        // 배정 적용 상태
  const [outboundLoading, setOutboundLoading] = useState(false)
  const [outboundModalOpen, setOutboundModalOpen] = useState(false)
  const [shipmentOptions, setShipmentOptions] = useState<ShipmentPickerOption[]>([])
  // rowKey → { boxStr, displayStr, matched } (OutboundAlloc 참고)
  const [outboundAllocMap, setOutboundAllocMap] = useState<Map<string, OutboundAlloc>>(new Map())
  // 이번 출고준비에서 배정 대상이었던 행 키 — 출고엑셀 때 추가발송 기록 범위 (planExtraShipPatches)
  const [outboundDemandKeys, setOutboundDemandKeys] = useState<Set<string>>(new Set())
  // 엑셀 shipment_list 시트용: 상세 + 출고(allocated)
  const [outboundShipmentRows, setOutboundShipmentRows] = useState<Array<ShipmentDetailRow & { allocated: number }>>([])
  // 엑셀 재고출고 시트용: 배정된 재고 행 + 출고(allocated)
  const [outboundStockRows, setOutboundStockRows] = useState<Array<OutboundStockRow & { allocated: number }>>([])

  // ── 진행 모달 상태 (업데이트/바코드연결/송장연결 공용) ─────
  const [progressOpen, setProgressOpen] = useState(false)
  const [progressTitle, setProgressTitle] = useState('처리 중')
  const [progressSteps, setProgressSteps] = useState<ProgressStep[]>([])
  const [progressStatus, setProgressStatus] = useState('')

  /**
   * 단계 배열의 idx 번째를 state 로, detail 로 갱신 (immutable)
   * - 이전 단계가 pending 이면 자동으로 done 처리 (선형 진행 가정)
   */
  const updateStep = useCallback(
    (idx: number, state: ProgressStep['state'], detail?: string) => {
      setProgressSteps((prev) => {
        if (!prev[idx]) return prev
        return prev.map((s, i) => {
          if (i < idx && s.state === 'pending') return { ...s, state: 'done' }
          if (i === idx) return { ...s, state, detail }
          return s
        })
      })
    },
    [],
  )

  /** 모달 닫기 + 상태 초기화 */
  const closeProgress = useCallback(() => {
    setProgressOpen(false)
    setProgressSteps([])
    setProgressStatus('')
  }, [])

  // ── 사용자 정보 ───────────────────────────────────────────────
  const getUserInfo = useCallback((): { userId: string; vendorId: string; orderUserId: string } => {
    const raw = localStorage.getItem('user')
    if (!raw) return { userId: '', vendorId: '', orderUserId: '' }
    const user: AuthUser = JSON.parse(raw)
    return {
      userId: user.id ?? '',
      vendorId: user.vendor_id ?? '',
      orderUserId: user.order_user_id ?? '',
    }
  }, [])

  // ── fulfillment 집계 헬퍼 (복합 키: order_id|option_id) ──────
  const getAgg = useCallback((row: PersonalOrderRow): FulfillmentAgg => {
    if (!row.order_id) return EMPTY_AGG
    const key = makeFulfillmentKey(row.order_id, row.vendor_item_id)
    return aggMap.get(key) ?? EMPTY_AGG
  }, [aggMap])

  // ── 상태 점 판별 ──────────────────────────────────────────────
  //   판정 규칙은 orderFulfillmentService.deriveFulfillmentStatus 한 곳에 둔다
  //   (재주문 세대·세트 구성품 단위로 유효 수량/출고 수량을 계산).
  const getRowStatus = useCallback(
    (row: PersonalOrderRow): StatusType =>
      deriveFulfillmentStatus(row.order_id, row.vendor_item_id, row.shipping_count ?? 0, {
        aggMap, itemAggMap, orderItemsMap, cartKeys: cartKeySet, cartQtyMap,
      }),
    [aggMap, itemAggMap, orderItemsMap, cartKeySet, cartQtyMap],
  )

  // ── fulfillment 데이터 로드 ─────────────────────────────────────
  const loadFulfillmentData = useCallback(async (orderRows: PersonalOrderRow[]) => {
    const { orderUserId } = getUserInfo()
    if (!orderUserId || orderRows.length === 0) {
      setAggMap(new Map())
      setItemAggMap(new Map())
      setOrderItemsMap(new Map())
      setReorderCountMap(new Map())
      setCartQtyMap(new Map())
      setFulfillmentReady(true)    // 주문 계정이 없거나 주문이 없음 — 비어 있는 것이 맞는 값
      return
    }

    setFulfillmentReady(false)
    try {
      const orderIds = Array.from(new Set(orderRows.map((r) => r.order_id).filter(Boolean)))
      // fulfillment 집계 + 카트(장바구니 · 주문대기)에 담긴 줄 병렬 조회
      const [result, cartQty] = await Promise.all([
        fetchFulfillmentData(orderIds, orderUserId),
        fetchOrderCartQty(orderIds, orderUserId, PENDING_CART_STATUSES),
      ])
      setAggMap(result.aggMap)
      setItemAggMap(result.itemAggMap)
      setOrderItemsMap(result.orderItemsMap)
      setReorderCountMap(result.reorderCountMap)
      setCartQtyMap(cartQty)
      setFulfillmentReady(true)
    } catch (err) {
      console.error('[PersonalOrder] fulfillment 조회 실패:', err)
    }
  }, [getUserInfo])

  // ── DB 에서 화면 자료 읽기 — 처음 들어올 때, 그리고 서버가 자료를 바꾼 뒤 ──
  //   쿠팡을 부르지 않고 DB 에 저장된 값만 다시 읽는다 ([주문 업데이트] 와 다르다).
  //   자동 주문([자동 설정])은 서버가 주문 상태 · 바코드를 바꾸므로, 실행이 끝나면 이 함수로 표를 맞춘다
  //   — 그대로 두면 이미 상품준비중이 된 줄이 결제완료로 보인다. 선택도 비운다(줄의 상태가 달라졌으므로).
  const reloadFromDb = useCallback(async () => {
    const { userId } = getUserInfo()
    if (!userId) return
    setLoading(true)
    try {
      // DB 주문 조회 + Storage 송장 파일 목록 + xlsx 운송장 번호 + 재고 (병렬)
      const [data, invIds, trkMap, notes, stkMap] = await Promise.all([
        fetchPersonalOrders(userId),
        fetchInvoiceOrderIds(userId),
        fetchTrackingNumbers(userId),
        fetchOrderNotes(userId),
        StockService.getStockQtyByBarcode(userId),
      ])
      setItems(data)
      setInvoiceOrderIds(invIds)
      setTrackingMap(trkMap)
      setNoteMap(notes)
      setStockMap(stkMap)
      setSelectedIds(new Set())
      await loadFulfillmentData(data)
    } catch (err) {
      console.error('데이터 로드 실패:', err)
    } finally {
      setLoading(false)
    }
  }, [getUserInfo, loadFulfillmentData])

  // ── 초기 데이터 로드 ──────────────────────────────────────────
  useEffect(() => {
    void reloadFromDb()
  }, [reloadFromDb])

  // ── 재고 다시 읽기 — [재고처리] 로 재고를 바꾼 뒤 표의 재고 수량 · 출고준비 요약을 맞춘다 ──
  const refreshStockMap = useCallback(async () => {
    const { userId } = getUserInfo()
    if (!userId) return
    try {
      setStockMap(await StockService.getStockQtyByBarcode(userId))
    } catch (err) {
      console.error('[PersonalOrder] 재고 다시 읽기 실패:', err)
    }
  }, [getUserInfo])

  // ── [주문 업데이트] 본문 ─────────────────────────────────────────
  //   성공하면 다시 읽은 주문 목록, 실패·취소면 null 을 돌려준다.
  //   성공 뒤 진행 모달을 닫을지는 호출 측이 정한다 — [주문 & 바코드] 는 닫지 않고 바코드 연결로 잇는다.
  const runOrderUpdate = useCallback(async (): Promise<PersonalOrderRow[] | null> => {
    const { userId, vendorId } = getUserInfo()
    if (!userId || !vendorId) {
      alert('로그인 정보를 확인해 주세요.')
      return null
    }

    // ── 진행 모달 초기화 ──────────────────────────────────────
    setProgressTitle('개인주문 업데이트')
    setProgressSteps([
      { label: '쿠팡 발주서 조회', state: 'pending' },
      { label: '출고중지/반품 조회', state: 'pending' },
      { label: '데이터 변환', state: 'pending' },
      { label: 'DB 저장 (바코드 이월)', state: 'pending' },
      { label: '재조회', state: 'pending' },
      { label: '부속 데이터 정리 (운송장·비고·송장 PDF)', state: 'pending' },
      { label: '진행상황(fulfillment) 조회', state: 'pending' },
    ])
    setProgressStatus('')
    setProgressOpen(true)
    setUpdating(true)

    try {
      // STEP 1: 쿠팡 발주서 API
      updateStep(0, 'active')
      const apiData = await fetchAllOrdersheets((msg) => {
        updateStep(0, 'active', msg)
      })
      updateStep(0, 'done', `${apiData.length}건`)

      // STEP 2: 출고중지/반품 요청 조회
      updateStep(1, 'active')
      const releaseStopSet = await fetchAllReturnRequests((msg) => {
        updateStep(1, 'active', msg)
      })
      updateStep(1, 'done', `${releaseStopSet.size}건`)

      // STEP 3: 변환 (release_stop 플래그 주입)
      updateStep(2, 'active')
      const rows = mapOrderToRows(apiData, vendorId, userId, releaseStopSet)
      updateStep(2, 'done', `${rows.length}건`)

      // STEP 4: 저장 — 기존 바코드 이월 + prune 안전장치
      updateStep(3, 'active', `${rows.length}건 저장 중`)
      let result = await savePersonalOrders(rows, userId)
      if (result.needsPruneConfirm) {
        // 쿠팡이 일부 상태를 빈 응답으로 준 경우일 수 있다 — 저장 전 사용자 확인
        const { toDelete, existing } = result.needsPruneConfirm
        const ok = confirm(
          `기존 주문 ${existing}건 중 ${toDelete}건이 이번 조회에 없어 삭제 대상입니다.\n` +
          `쿠팡 조회가 일부만 성공했을 수 있습니다.\n\n` +
          `그래도 삭제하고 저장하시겠습니까? (취소하면 DB 는 변경되지 않습니다)`,
        )
        if (!ok) {
          updateStep(3, 'error', '사용자 취소')
          setProgressStatus('저장을 취소했습니다. DB 는 변경되지 않았습니다.')
          setTimeout(() => closeProgress(), 1500)
          return null
        }
        result = await savePersonalOrders(rows, userId, { forcePrune: true })
      }
      if (!result.success) {
        updateStep(3, 'error')
        setProgressStatus(`저장 실패: ${result.error}`)
        alert(`저장 실패: ${result.error}`)
        return null
      }
      updateStep(
        3,
        'done',
        `${result.count}건 저장 · ${result.pruned}건 정리` +
        (result.pruneErrors > 0 ? ` · 정리 실패 ${result.pruneErrors}건` : ''),
      )

      // STEP 5: 재조회
      updateStep(4, 'active')
      const freshData = await fetchPersonalOrders(userId)
      setItems(freshData)
      setCurrentPage(1)
      setSelectedIds(new Set())
      updateStep(4, 'done', `${freshData.length}건`)

      // STEP 6: 부속 데이터 정리 — 주문이 사라진 order_id 의 운송장·비고·송장 PDF
      //   운송장·비고는 자동, PDF 는 되돌릴 수 없으므로 건수를 보여주고 확인받는다.
      updateStep(5, 'active')
      const validOrderIds = new Set(freshData.map((r) => r.order_id).filter(Boolean))
      const cleanupParts: string[] = []

      const { deleted: trackingDeleted } = await cleanupStaleTracking(userId, validOrderIds)
      if (trackingDeleted > 0) {
        cleanupParts.push(`운송장 ${trackingDeleted}`)
        setTrackingMap((prev) => {
          const next = new Map(prev)
          for (const key of next.keys()) {
            if (!validOrderIds.has(key)) next.delete(key)
          }
          return next
        })
      }

      const notesResult = await cleanupStaleNotes(userId, validOrderIds)
      if (notesResult.deleted > 0) cleanupParts.push(`비고 ${notesResult.deleted}`)
      if (notesResult.errors > 0) cleanupParts.push(`비고 실패 ${notesResult.errors}`)
      if (notesResult.deleted > 0) {
        setNoteMap((prev) => {
          const next = new Map(prev)
          for (const key of next.keys()) {
            const oid = key.split('|')[0]
            if (!validOrderIds.has(oid)) next.delete(key)
          }
          return next
        })
      }

      const orphanPdfIds = await findOrphanInvoiceOrderIds(userId, validOrderIds)
      if (orphanPdfIds.length > 0) {
        const ok = confirm(
          `주문이 더 이상 없는 송장 PDF 가 ${orphanPdfIds.length}건 있습니다.\n` +
          `삭제하면 되돌릴 수 없습니다. 삭제하시겠습니까?`,
        )
        if (ok) {
          const { deleted, errors } = await deleteInvoicesByOrderIds(userId, orphanPdfIds)
          cleanupParts.push(`PDF ${deleted}`)
          if (errors.length > 0) cleanupParts.push(`PDF 실패 ${errors.length}`)
          setInvoiceOrderIds((prev) => {
            const next = new Set(prev)
            for (const oid of orphanPdfIds) next.delete(oid)
            return next
          })
        } else {
          cleanupParts.push(`PDF ${orphanPdfIds.length}건 보류`)
        }
      }
      updateStep(5, 'done', cleanupParts.length > 0 ? cleanupParts.join(' · ') : '정리 대상 없음')

      // STEP 7: fulfillment
      updateStep(6, 'active')
      await loadFulfillmentData(freshData)
      updateStep(6, 'done')

      setProgressStatus(`${result.count}건 업데이트 완료`)
      return freshData
    } catch (err: any) {
      console.error('업데이트 실패:', err)
      setProgressSteps((prev) =>
        prev.map((s) => (s.state === 'active' ? { ...s, state: 'error' } : s)),
      )
      setProgressStatus(`실패: ${err.message}`)
      alert(`업데이트 실패: ${err.message}`)
      return null
    } finally {
      setUpdating(false)
    }
  }, [getUserInfo, loadFulfillmentData, updateStep, closeProgress])

  // ── [주문 업데이트] 핸들러 — 완료 메시지를 잠깐 보여준 후 자동 닫기 ──
  const handleUpdate = useCallback(async () => {
    if (await runOrderUpdate()) setTimeout(() => closeProgress(), 1200)
  }, [runOrderUpdate, closeProgress])

  // ── [주문확인] 핸들러 (결제완료 → 상품준비중) ──────────────────
  const handleAcknowledge = useCallback(async () => {
    if (selectedIds.size === 0) {
      alert('주문을 선택해 주세요.')
      return
    }

    const { userId } = getUserInfo()
    if (!userId) {
      alert('로그인 정보를 확인해 주세요.')
      return
    }

    // selectedIds = row.id 집합 → 선택된 행에서 shipment_box_id 만 추출 (dedup)
    const selectedRows = items.filter((r) => selectedIds.has(getRowKey(r)))
    const shipmentBoxIds = Array.from(new Set(selectedRows.map((r) => r.shipment_box_id)))

    if (!confirm(`${shipmentBoxIds.length}건을 상품준비중으로 변경하시겠습니까?`)) {
      return
    }

    setAcknowledging(true)
    try {
      const result = await acknowledgeOrders(shipmentBoxIds)

      if (result.success > 0) {
        await updateOrderStatusToInstruct(shipmentBoxIds, userId)
        const boxSet = new Set(shipmentBoxIds)
        setItems((prev) =>
          prev.map((row) =>
            boxSet.has(row.shipment_box_id)
              ? { ...row, status: 'INSTRUCT' }
              : row,
          ),
        )
      }

      setSelectedIds(new Set())
      if (result.failed === 0) {
        alert(`${result.success}건 주문확인 완료`)
      } else {
        alert(
          `성공: ${result.success}건, 실패: ${result.failed}건\n\n` +
          result.errors.slice(0, 5).join('\n'),
        )
      }
    } catch (err: any) {
      console.error('주문확인 실패:', err)
      alert(`주문확인 실패: ${err.message}`)
    } finally {
      setAcknowledging(false)
    }
  }, [selectedIds, items, getUserInfo])

  // ── 쿠팡에서 처리가 끝난 줄 → 화면 행 반영 ([배송준비] · [출고중지] 공용) ──
  //   줄(묶음배송번호 + 옵션ID)마다 서비스가 정한 값(patch)을 그대로 덮는다:
  //   · 배송준비 — 송장이 나간 줄은 배송지시 + 운송장, 분리배송에서 나중에 보낼 줄은 분리배송 표시 + 출고예정일
  //   · 출고중지 — 취소 접수된 줄은 canceled + 취소 수량
  //   상태·화면 흐름은 components/personal-order 의 useDeliveryInstruct · useShipmentStop 이 맡고,
  //   이 훅은 items 갱신만 한다 (DB 는 personalOrderService.saveOrderRowPatches 가 같은 값으로 고친다).
  const applyRowPatches = useCallback((patches: OrderRowPatch[]) => {
    if (patches.length === 0) return
    const patchByKey = new Map(
      patches.map((r) => [`${r.shipmentBoxId}|${r.vendorItemId}`, r.patch]),
    )
    setItems((prev) =>
      prev.map((row) => {
        const patch = patchByKey.get(`${row.shipment_box_id}|${row.vendor_item_id}`)
        return patch ? { ...row, ...patch } : row
      }),
    )
  }, [])

  // ── 추가발송 해제 — 상품정보 칸의 [추가발송 N] 표시를 눌렀을 때 (확인 후 화면 · DB 같이) ──
  //   자동으로는 풀지 않는다. 실제로 보낸 뒤 사람이 지운다 (extraShipmentService).
  const handleExtraShipRelease = useCallback(async (row: PersonalOrderRow) => {
    const qty = extraShipQtyOf(row)
    if (qty <= 0) return
    const { userId } = getUserInfo()
    if (!userId) { alert('로그인 정보를 확인해 주세요.'); return }
    const ok = window.confirm(
      `${EXTRA_SHIP_LABEL} ${qty}개를 해제할까요?\n\n`
      + `${row.receiver_name} · ${row.item_name} / ${row.option_name}\n`
      + '해제하면 다음 출고준비에서 이 주문에 더 배정하지 않습니다.',
    )
    if (!ok) return
    const patch = releaseExtraShipPatch(row)
    const { failedBoxIds } = await saveOrderRowPatches(userId, [patch], EXTRA_SHIP_LABEL)
    if (failedBoxIds.length > 0) {
      alert(`${EXTRA_SHIP_LABEL} 해제를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.`)
      return
    }
    applyRowPatches([patch])
  }, [getUserInfo, applyRowPatches])

  // ── 탭 전환 (다중 선택) ───────────────────────────────────────
  //   '전체' 선택 → 비움(= 모든 상태). 그 외 → 토글. 모두 해제 시 = 전체.
  const handleTabChange = useCallback((tab: OrderStatusTab) => {
    setSelectedTabs((prev) => {
      if (tab === '전체') return new Set()
      const next = new Set(prev)
      if (next.has(tab)) next.delete(tab)
      else next.add(tab)
      return next
    })
    setCurrentPage(1)
    setSelectedIds(new Set())
    setShowUnorderedOnly(false)
    setShowCartOnly(false)
    setShowReleaseStopOnly(false)
    setShowNoInvoiceOnly(false)
    setShowReorderOnly(false)
    setShowNoteOnly(false)
    setSelectedStatuses(new Set())
  }, [])

  // ── 미주문 필터 토글 ──────────────────────────────────────────
  const toggleUnorderedOnly = useCallback(() => {
    setShowUnorderedOnly((prev) => !prev)
    setCurrentPage(1)
  }, [])

  // ── 🛒 카트 필터 토글 ─────────────────────────────────────────
  const toggleCartOnly = useCallback(() => {
    setShowCartOnly((prev) => !prev)
    setCurrentPage(1)
  }, [])

  // ── 출고중지 필터 토글 ────────────────────────────────────────
  const toggleReleaseStopOnly = useCallback(() => {
    setShowReleaseStopOnly((prev) => !prev)
    setCurrentPage(1)
  }, [])

  // ── 송장 미연결 필터 토글 ────────────────────────────────────
  const toggleNoInvoiceOnly = useCallback(() => {
    setShowNoInvoiceOnly((prev) => !prev)
    setCurrentPage(1)
  }, [])

  // ── 재주문 필터 토글 (2차 이상) ──────────────────────────────
  const toggleReorderOnly = useCallback(() => {
    setShowReorderOnly((prev) => !prev)
    setCurrentPage(1)
  }, [])

  // ── 📌 노트 필터 토글 (비고 데이터 있는 행) ──────────────────
  const toggleNoteOnly = useCallback(() => {
    setShowNoteOnly((prev) => !prev)
    setCurrentPage(1)
  }, [])

  // ── 상태 점(green/red/gray) 필터 토글 — 멀티 선택(OR) ─────
  const toggleStatusFilter = useCallback((status: StatusType) => {
    setSelectedStatuses((prev) => {
      const next = new Set(prev)
      if (next.has(status)) next.delete(status)
      else next.add(status)
      return next
    })
    setCurrentPage(1)
  }, [])

  // ── 검색 제출 (Enter 키) ────────────────────────────────────────
  const handleSearchSubmit = useCallback(() => {
    setAppliedSearch(searchValue.trim())
    setCurrentPage(1)
  }, [searchValue])

  // ── 필터링 (선택 탭 다중 + 검색 + 미주문 필터 + 주문일시 오름차순) ──
  const filteredItems = useMemo(() => {
    // 선택 탭이 비어있으면 '전체'. 아니면 선택된 상태코드들로 OR 필터.
    let result = items
    if (selectedTabs.size > 0) {
      const codes = new Set(
        Array.from(selectedTabs).map((t) => STATUS_REVERSE_MAP[t]).filter(Boolean),
      )
      // 진행 중인 추가발송 줄은 쿠팡 상태(배송지시 ~)와 무관하게 상품준비중 탭에도 보인다
      const showExtraShip = codes.has(EXTRA_SHIP_TAB_STATUS)
      result = items.filter((row) =>
        codes.has(row.status) || (showExtraShip && isExtraShipPending(row)))
    }

    // 검색 필터 (Enter로 적용된 검색어 기준)
    if (appliedSearch) {
      const keyword = appliedSearch.toLowerCase()
      result = result.filter((row) => {
        const targets = [
          row.order_id,
          row.item_name,
          row.option_name,
          row.product_name,
          row.receiver_name,
        ]
        return targets.some((v) => v && v.toLowerCase().includes(keyword))
      })
    }

    // ── 상태 점 판정은 getRowStatus(= deriveFulfillmentStatus) 공유 ──

    // 미주문 필터 (카트 행은 별도 상태 → 제외됨)
    if (showUnorderedOnly) {
      result = result.filter((row) => getRowStatus(row) === 'none')
    }

    // 🛒 카트 필터
    if (showCartOnly) {
      result = result.filter((row) => getRowStatus(row) === 'cart')
    }

    // 출고중지 필터
    if (showReleaseStopOnly) {
      result = result.filter((row) => row.release_stop)
    }

    // 송장 미연결 필터 (PDF 송장, xlsx 운송장, API 운송장 모두 없는 행)
    if (showNoInvoiceOnly) {
      result = result.filter(
        (row) =>
          !!row.order_id
          && !invoiceOrderIds.has(row.order_id)
          && !trackingMap.has(row.order_id)
          && !row.invoice_number
          && !row.pending_invoice_number,
      )
    }

    // 상태 점 필터 (멀티 선택 OR)
    if (selectedStatuses.size > 0) {
      result = result.filter((row) => selectedStatuses.has(getRowStatus(row)))
    }

    // 재주문 필터 (2차 이상)
    if (showReorderOnly) {
      result = result.filter((row) => {
        if (!row.order_id) return false
        const key = makeFulfillmentKey(row.order_id, row.vendor_item_id)
        return (reorderCountMap.get(key) ?? 1) >= 2
      })
    }

    // 📌 노트 필터 (비고 데이터 있는 행)
    if (showNoteOnly) {
      result = result.filter((row) => {
        if (!row.order_id) return false
        const key = makeFulfillmentKey(row.order_id, row.vendor_item_id)
        return noteMap.has(key)
      })
    }

    return result.sort((a, b) => {
      const dateA = a.ordered_at ? new Date(a.ordered_at).getTime() : 0
      const dateB = b.ordered_at ? new Date(b.ordered_at).getTime() : 0
      return dateA - dateB
    })
  }, [items, selectedTabs, appliedSearch, showUnorderedOnly, showCartOnly, showReleaseStopOnly, showNoInvoiceOnly, showReorderOnly, showNoteOnly, selectedStatuses, invoiceOrderIds, trackingMap, getRowStatus, reorderCountMap, noteMap])

  // ── 합배송: 주문번호별 라인(상품) 개수 (전체 items 기준) ──────────
  //   1개면 단일주문, 2개 이상이면 합배송(여러 상품 한 주문)
  const orderItemCountMap = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of items) {
      if (!r.order_id) continue
      m.set(r.order_id, (m.get(r.order_id) ?? 0) + 1)
    }
    return m
  }, [items])

  // ── [엑셀 다운] 핸들러 (쿠팡 DeliveryList 양식) ────────────────
  const handleExcelDownload = useCallback(() => {
    const targetRows =
      selectedIds.size > 0
        ? filteredItems.filter((r) => selectedIds.has(getRowKey(r)))
        : filteredItems

    if (targetRows.length === 0) {
      alert('다운로드할 데이터가 없습니다.')
      return
    }

    const ws = XLSX.utils.aoa_to_sheet(buildDeliveryAoA(targetRows))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Delivery')

    const today = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(wb, `DeliveryList(${today}).xlsx`)
  }, [filteredItems, selectedIds])

  // ── [복사] 구글 시트 클립보드 복사 ──────────────────────────
  //   기본: A~V 22열 TSV (Q열 빈 값)
  //   '전량취소' 상태 필터(red) 활성 시: red 행 한정 Q열에
  //     "취소사유1 / 취소사유2\nsite_url" (TSV 큰따옴표 감쌈)
  const handleOrderCopy = useCallback(async () => {
    const targetRows =
      selectedIds.size > 0
        ? filteredItems.filter((r) => selectedIds.has(getRowKey(r)))
        : filteredItems

    if (targetRows.length === 0) {
      alert('복사할 데이터가 없습니다.')
      return
    }

    // ── 전량취소(red) 필터 활성 시 Q열용 메타 사전 fetch ─────
    //   rowKey(=row.id, getRowKey) → Q열 셀(이미 TSV 인코딩된 문자열)
    let qByRowKey: Map<string, string> | null = null
    if (selectedStatuses.has('red')) {
      const { orderUserId } = getUserInfo()
      const redItemIds: string[] = []
      const redRowMeta: { rowKey: string; itemIds: string[] }[] = []
      for (const r of targetRows) {
        if (getRowStatus(r) !== 'red' || !r.order_id) continue
        const key = makeFulfillmentKey(r.order_id, r.vendor_item_id)
        const ids = (orderItemsMap.get(key) ?? []).map((oi) => oi.id)
        if (ids.length === 0) continue
        redItemIds.push(...ids)
        redRowMeta.push({ rowKey: getRowKey(r), itemIds: ids })
      }
      if (redItemIds.length > 0 && orderUserId) {
        try {
          const meta = await fetchCancelMetaForItems(redItemIds, orderUserId)
          qByRowKey = new Map()
          for (const { rowKey, itemIds } of redRowMeta) {
            const reasons: string[] = []
            let siteUrl: string | null = null
            for (const id of itemIds) {
              const m = meta.get(id)
              if (!m) continue
              reasons.push(...m.cancelReasons)
              if (!siteUrl && m.siteUrl) siteUrl = m.siteUrl
            }
            // TSV 셀 안 줄바꿈 보존: 큰따옴표 wrap + 내부 " → "" 이스케이프
            const body = `${reasons.join(' / ')}\n${siteUrl ?? ''}`
            qByRowKey.set(rowKey, `"${body.replace(/"/g, '""')}"`)
          }
        } catch (err) {
          console.error('[handleOrderCopy] 취소 메타 조회 실패:', err)
          // 메타 조회 실패해도 기본 복사는 진행
        }
      }
    }

    // ── TSV 행 생성 (A~V = 22열) ──
    //   GAP 14열: G~T (인덱스 0~13). Q = GAP[10] (G=7번째 컬럼 → 17-7=10)
    const lines = targetRows.map((r) => {
      const gap = new Array(14).fill('')
      const q = qByRowKey?.get(getRowKey(r))
      if (q) gap[10] = q                            // Q열에만 채움
      const cols = [
        '',                                         // A
        '',                                         // B
        r.item_name,                                // C
        r.option_name,                              // D
        r.shipping_count,                           // E
        r.barcode,                                  // F
        ...gap,                                     // G~T
        r.vendor_item_id,                           // U
        `P-${r.order_id} ${r.receiver_name}`,       // V
      ]
      return cols.join('\t')
    })
    const tsv = lines.join('\n')

    // ── 클립보드 복사 (Electron 호환) ──
    const el = document.createElement('textarea')
    el.value = tsv
    el.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0'
    document.body.appendChild(el)
    el.select()
    document.execCommand('copy')
    document.body.removeChild(el)

    alert(`${targetRows.length}건 클립보드에 복사되었습니다.`)
  }, [filteredItems, selectedIds, selectedStatuses, getRowStatus, orderItemsMap, getUserInfo])

  // ── [주문 전송] 핸들러 — ft_carts + ft_cart_items 일괄 insert ───
  //   기본 흐름: [주문 전송] 클릭 → 사전 검증 → CartSelectModal 오픈
  //               → 사용자가 cart_name 입력 후 [저장] → 실제 전송
  const [orderSending, setOrderSending] = useState(false)
  const [orderSendModalOpen, setOrderSendModalOpen] = useState(false)
  // 장바구니 선택 모달용 — 기존 카트 목록
  const [carts, setCarts] = useState<CartOption[]>([])
  const [cartsLoading, setCartsLoading] = useState(false)

  /** [주문 전송] 버튼 onClick — 검증 통과 시 모달만 오픈 */
  const handleOrderSend = useCallback(async () => {
    if (selectedIds.size === 0) {
      alert('전송할 주문을 선택해 주세요.')
      return
    }
    const { orderUserId } = getUserInfo()
    if (!orderUserId) {
      alert('주문 계정 정보가 없습니다. 관리자에게 문의하세요.')
      return
    }
    const targetRows = filteredItems.filter((r) => selectedIds.has(getRowKey(r)))
    if (targetRows.length === 0) {
      alert('전송할 주문이 없습니다.')
      return
    }

    // ── 중복 전송 가드 ──────────────────────────────────────────
    //   같은 건을 신규·재주문 카트에 각각 보내 두 번 구매되는 사고를 막는다.
    //   이미 구매주문이 진행 중(미발송/포장/출고/확인필요)이거나 아직 처리 전인
    //   카트(NEW·ORDER)에 담긴 행이 섞여 있으면 확인을 받는다.
    //   미주문(none)·전량취소(red) 는 정상 전송 대상.
    let dupRows: PersonalOrderRow[] = []
    try {
      const orderIds = Array.from(new Set(targetRows.map((r) => r.order_id).filter(Boolean)))
      const pendingCartKeys = await fetchOrderCartKeys(orderIds, orderUserId, PENDING_CART_STATUSES)
      dupRows = targetRows.filter((r) => {
        const st = getRowStatus(r)
        if (st !== 'none' && st !== 'red') return true
        return !!r.order_id && pendingCartKeys.has(makeFulfillmentKey(r.order_id, r.vendor_item_id))
      })
    } catch (err) {
      // 검사 실패 시에도 전송 자체는 막지 않는다 (사용자 판단)
      console.error('[주문 전송] 중복 검사 실패:', err)
    }
    if (dupRows.length > 0) {
      const sample = dupRows.slice(0, 5).map((r) => `· ${r.order_id} ${r.item_name}`).join('\n')
      const ok = confirm(
        `이미 주문이 진행 중이거나 카트에 담긴 행이 ${dupRows.length}건 있습니다.\n` +
        `그대로 보내면 중복 주문이 됩니다. 계속하시겠습니까?\n\n${sample}${dupRows.length > 5 ? '\n…' : ''}`,
      )
      if (!ok) return
    }

    setOrderSendModalOpen(true)

    // 기존 카트 목록 조회 (실패해도 '신규' 생성은 가능하도록 모달은 유지)
    setCartsLoading(true)
    // 아직 처리 전(NEW) 카트만 추가 대상으로 노출한다
    void fetchCarts(orderUserId, { onlyNew: true })
      .then(setCarts)
      .catch((err) => {
        console.error('[카트 목록] 조회 실패:', err)
        setCarts([])
      })
      .finally(() => setCartsLoading(false))
  }, [selectedIds, filteredItems, getUserInfo, getRowStatus])

  /** 모달에서 [저장] 클릭 시 — 실제 전송 + 사용자 알림 */
  const handleConfirmOrderSend = useCallback(async (target: CartTarget) => {
    const { orderUserId } = getUserInfo()
    if (!orderUserId) {
      alert('주문 계정 정보가 없습니다. 관리자에게 문의하세요.')
      return
    }
    const targetRows = filteredItems.filter((r) => selectedIds.has(getRowKey(r)))
    if (targetRows.length === 0) {
      alert('전송할 주문이 없습니다.')
      return
    }

    setOrderSending(true)
    try {
      const { count, cartName } = await sendPersonalOrdersPre(targetRows, orderUserId, target)
      setSelectedIds(new Set())
      setOrderSendModalOpen(false)
      alert(`${count}건 전송 완료 (${cartName})`)
    } catch (err: any) {
      console.error('[주문 전송] 실패:', err)
      alert(`주문 전송 실패: ${err.message}`)
      // 모달은 그대로 → 사용자가 다시 선택/입력해 재시도 가능
    } finally {
      setOrderSending(false)
    }
  }, [selectedIds, filteredItems, getUserInfo])

  // ── 행 클릭 → 드로어 열기 ────────────────────────────────────
  //   주문 이력(ft_order_items)이 없는 행(미주문 등)도 비고 입력을 위해 모두 열림.
  const handleRowClick = useCallback((row: PersonalOrderRow) => {
    if (!row.order_id) return
    const key = makeFulfillmentKey(row.order_id, row.vendor_item_id)
    const oitems = orderItemsMap.get(key) ?? []
    const first = oitems[0]  // 이력 없으면 undefined → 행 값으로 폴백
    setSelectedDrawerItem({
      ids: oitems.map((oi) => oi.id),
      itemName: first?.item_name ?? row.item_name,
      optionName: first?.option_name ?? row.option_name,
      orderNo: first?.order_no ?? row.order_id,
      itemNo: first?.item_no ?? null,
      productNo: first?.product_no ?? null,
      sellerProductId: row.seller_product_id || null,
      vendorItemId: row.vendor_item_id || null,
      noteOrderNo: row.order_id,
      noteOptionId: row.vendor_item_id,
    })
  }, [orderItemsMap])

  // ── 비고 저장 (드로어 입력폼 blur) ──────────────────────────
  const handleSaveNote = useCallback(async (orderNo: string, optionId: string | null, note: string) => {
    const { userId } = getUserInfo()
    if (!userId || !orderNo) return
    const key = makeFulfillmentKey(orderNo, optionId)
    const trimmed = note.trim()
    // 로컬 Map 선반영 (낙관적)
    setNoteMap((prev) => {
      const next = new Map(prev)
      if (trimmed === '') next.delete(key)
      else next.set(key, trimmed)
      return next
    })
    try {
      await saveOrderNote(userId, orderNo, optionId ?? '', trimmed)
    } catch {
      alert('비고 저장에 실패했습니다. (coupang_personal_orders_details 테이블 생성 여부를 확인하세요)')
    }
  }, [getUserInfo])

  // ── 출고준비 토글: 활성→해제 / 비활성→배정 원천(쉽먼트 · 재고) 선택 모달 ──
  //   주문 계정(order_user_id)이 없으면 쉽먼트 목록은 비우고 재고만 고를 수 있다
  const handleOutboundToggle = useCallback(async () => {
    if (outboundActive) {
      setOutboundActive(false)
      setOutboundAllocMap(new Map())
      setOutboundDemandKeys(new Set())
      setOutboundShipmentRows([])
      setOutboundStockRows([])
      return
    }
    const { orderUserId } = getUserInfo()
    setOutboundLoading(true)
    try {
      setShipmentOptions(orderUserId ? await fetchShipmentsWithin(orderUserId, OUTBOUND_SHIPMENT_DAYS) : [])
      setOutboundModalOpen(true)
    } catch (e: any) {
      alert('쉽먼트 목록 조회 실패: ' + (e?.message ?? ''))
    } finally {
      setOutboundLoading(false)
    }
  }, [outboundActive, getUserInfo])

  // ── 모달 [준비] → 쉽먼트 상세 · 재고 조회 → 배정 (규칙: outboundPrepService) ──
  //   배정 대상: 선택 탭의 주문 중 취소 안 된 줄 (취소 = 쿠팡 발주서 값 · [출고중지] 반영값)
  //   + 진행 중인 추가발송 줄(이미 송장이 나간 주문의 남은 수량) — 상품준비중 탭(또는 전체)일 때,
  //     배정 수량은 주문 수량이 아니라 남은 수량(extra_ship_qty)
  //   '재고 — 미주문건만' 의 줄별 상한 = 수량 − 중국 주문으로 채워지는 수량 (deriveFulfillmentState)
  const handleOutboundConfirm = useCallback(async ({ shipmentIds, shipmentTypes, stockMode }: OutboundPrepSelection) => {
    if (shipmentIds.length === 0 && !stockMode) return
    if (shipmentIds.length > 0 && shipmentTypes.length === 0) { alert('쉽먼트에서 배정할 유형(PERSONAL · DIRECT)을 하나 이상 골라 주세요.'); return }
    const { userId, orderUserId } = getUserInfo()
    if (shipmentIds.length > 0 && !orderUserId) { alert('주문 계정(order_user_id)이 없습니다.'); return }
    if (stockMode && !userId) { alert('로그인 정보를 확인해 주세요.'); return }
    if (stockMode === 'uncoveredOnly' && !fulfillmentReady) {
      // 주문 진행 상태를 못 받은 채 배정하면 모든 줄이 '미주문'으로 보여 재고를 잘못 쓴다
      alert('주문 진행 상태(입고·취소)를 아직 받지 못했습니다.\n잠시 뒤 다시 시도하거나 [주문 업데이트] 후 다시 해 주세요.')
      return
    }

    setOutboundLoading(true)
    try {
      const [detailLists, stockRows] = await Promise.all([
        Promise.all(shipmentIds.map((sid) => fetchShipmentDetails(sid, orderUserId))),
        stockMode ? StockService.getAllocatableStocks(userId) : Promise.resolve<OutboundStockRow[]>([]),
      ])
      const details = detailLists.flat()

      // ── 배정할 주문 ──
      const codes = selectedTabs.size > 0
        ? new Set(Array.from(selectedTabs).map((t) => STATUS_REVERSE_MAP[t]).filter(Boolean))
        : null
      const fulfillmentMaps = { aggMap, itemAggMap, orderItemsMap, cartKeys: cartKeySet, cartQtyMap }
      const includeExtraShip = !codes || codes.has(EXTRA_SHIP_TAB_STATUS)
      const demands: OutboundDemand[] = items
        .filter((r) => {
          if (r.canceled) return false
          if (isExtraShipPending(r)) return includeExtraShip
          return !codes || codes.has(r.status)
        })
        .map((r) => {
          const orderQty = r.shipping_count ?? 0
          const { coveredUnits } = deriveFulfillmentState(r.order_id, r.vendor_item_id, orderQty, fulfillmentMaps)
          return {
            key: getRowKey(r),
            barcode: r.barcode ?? '',
            // 추가발송 줄은 남은 수량만 — 배정분은 이미 출고됐다
            qty: isExtraShipPending(r) ? extraShipQtyOf(r) : orderQty,
            orderedAt: orderedAtMs(r),
            uncoveredUnits: orderQty - coveredUnits,
          }
        })

      const result = allocateOutbound({
        demands,
        shipmentDetails: details,
        shipmentTypes,
        stock: stockMode ? { rows: stockRows, mode: stockMode } : null,
      })

      setOutboundAllocMap(result.allocMap)
      setOutboundDemandKeys(new Set(demands.map((d) => d.key)))
      // shipment_list 시트: PERSONAL + DIRECT 만
      setOutboundShipmentRows(
        details
          .map((d, idx) => ({ ...d, allocated: result.shipmentAllocated[idx] }))
          .filter((d) => d.shipment_type === 'PERSONAL' || d.shipment_type === 'DIRECT'),
      )
      // 재고출고 시트: 배정된 재고 행만, 위치 → 바코드 순
      setOutboundStockRows(
        stockRows
          .filter((st) => (result.stockAllocated.get(st.id) ?? 0) > 0)
          .map((st) => ({ ...st, allocated: result.stockAllocated.get(st.id) ?? 0 }))
          .sort((a, b) =>
            (a.location ?? '').localeCompare(b.location ?? '') || a.barcode.localeCompare(b.barcode)),
      )
      setOutboundActive(true)
      setOutboundModalOpen(false)
    } catch (e: any) {
      alert('출고준비 배정 실패: ' + (e?.message ?? ''))
    } finally {
      setOutboundLoading(false)
    }
  }, [getUserInfo, items, selectedTabs, aggMap, itemAggMap, orderItemsMap, cartKeySet, cartQtyMap, fulfillmentReady])

  // ── 출고준비 모달의 재고 요약 (페이지에 읽어 둔 재고 — 바코드 종류 · 수량 합, 수량 > 0 만) ──
  const stockSummary = useMemo(() => {
    let barcodes = 0
    let units = 0
    for (const qty of stockMap.values()) {
      if (qty <= 0) continue
      barcodes += 1
      units += qty
    }
    return { barcodes, units }
  }, [stockMap])

  // ── 출고엑셀: Delivery · 합배송(배정된 주문) + shipment_list · 남은상품 + 재고출고 ──
  //   받을 때 수량이 모자란 줄(추가★)을 추가발송으로 기록한다 (planExtraShipPatches)
  const handleOutboundExcel = useCallback(() => {
    // 배정된 주문 (주문일 오름차순)
    const deliveryRows = items
      .filter((r) => outboundAllocMap.get(getRowKey(r))?.matched)
      .slice()
      .sort((a, b) => orderedAtMs(a) - orderedAtMs(b))

    if (deliveryRows.length === 0 && outboundShipmentRows.length === 0 && outboundStockRows.length === 0) {
      alert('내보낼 데이터가 없습니다.')
      return
    }

    // ── Delivery / 합배송 나누기 ────────────────────────────────
    //   Delivery : ① 추가출고건(이미 송장이 나간 주문의 남은 수량) — 맨 위, 등록상품명 앞에 [추가출고건]
    //              ② 단품 주문 ③ 합배송인데 이번에 전부 나가는 주문
    //   합배송   : 한 주문에 상품이 2줄 이상인데 이번에 전부는 못 나가는 주문만
    //              (송장 전인 줄 중 배정이 없거나 모자란 줄이 있음) — 따로 보고 판단하도록
    const allocOf = (r: PersonalOrderRow) => outboundAllocMap.get(getRowKey(r))
    const boxPrefixOf = (r: PersonalOrderRow) => {
      const a = allocOf(r)
      const box = a?.boxStr ? `${a.boxStr} ` : ''
      return isExtraShipPending(r) ? `${EXTRA_SHIP_EXCEL_PREFIX} ${box}` : box
    }
    // 주문번호 → 이번에 전부 나가지 못하는 주문인지 (송장 전 · 취소 안 된 줄 기준)
    const incompleteOrderIds = new Set<string>()
    for (const r of items) {
      if (r.canceled || !isPreInvoiceStatus(r.status)) continue
      const a = allocOf(r)
      if (!a?.matched || a.shortageQty > 0) incompleteOrderIds.add(r.order_id)
    }
    const goesToCombinedSheet = (r: PersonalOrderRow) =>
      (orderItemCountMap.get(r.order_id) ?? 1) > 1 && incompleteOrderIds.has(r.order_id)

    const extraRows = deliveryRows.filter(isExtraShipPending)
    const normalRows = deliveryRows.filter((r) => !isExtraShipPending(r))

    //   운송장번호: 화면 표와 동일(대기 운송장은 주황) / 택배사: CJ 대한통운 고정
    //   추가출고건: 수량 = 이번에 보낼 수량, 운송장 칸은 비움(주문의 송장은 먼저 나간 것)
    const deliveryOpts: DeliveryAoAOptions = {
      boxPrefixOf,
      pendingInvoice: true,
      carrierName: OUTBOUND_CARRIER_NAME,
      qtyOf: (r) => (isExtraShipPending(r) ? allocOf(r)?.allocatedQty ?? 0 : r.shipping_count),
      blankInvoice: isExtraShipPending,
    }
    const aoaDelivery = buildDeliveryAoA(
      [...extraRows, ...normalRows.filter((r) => !goesToCombinedSheet(r))],
      deliveryOpts,
    )
    const aoaCombined = buildDeliveryAoA(normalRows.filter(goesToCombinedSheet), deliveryOpts)

    // 시트3: shipment_list (구성 컬럼 + 출고/잔여)
    const SHIPMENT_HEADERS = [
      'box_code', 'shipment_no', 'product_no', 'barcode', 'item_name', 'option_name',
      'china_option1', 'china_option2', 'price_cny', 'shipment_size', '수량', '출고', '잔여', 'composition',
    ]
    const buildShipmentAoA = (
      rows: Array<ShipmentDetailRow & { allocated: number }>,
    ): (string | number)[][] => [
      SHIPMENT_HEADERS,
      ...rows.map((d) => [
        d.box_code ?? '', d.shipment_no ?? '', d.product_no ?? '', d.barcode ?? '',
        d.item_name ?? '', d.option_name ?? '', d.china_option1 ?? '', d.china_option2 ?? '',
        d.price_cny ?? '', d.shipment_size ?? '', d.quantity ?? 0,
        d.allocated, (d.quantity ?? 0) - d.allocated, d.composition ?? '',
      ]),
    ]

    // 시트4: 남은상품 — Delivery/합배송 으로 빠지고 남은 쉽먼트 입고분(잔여 > 0)
    const leftover = outboundShipmentRows.filter((d) => (d.quantity ?? 0) - d.allocated > 0)

    // 시트5: 재고출고 — 배정에 쓴 재고 행 (위치에서 꺼낼 목록). 재고를 쓰지 않았으면 시트를 만들지 않는다
    const STOCK_HEADERS = ['로케이션', '바코드', '상품명', '옵션명', '재고', '출고', '잔여']
    const stockAoa: (string | number)[][] = [
      STOCK_HEADERS,
      ...outboundStockRows.map((s) => [
        s.location ?? '', s.barcode, s.item_name ?? '', s.option_name ?? '',
        s.qty ?? 0, s.allocated, (s.qty ?? 0) - s.allocated,
      ]),
    ]

    // 헤더 서식(회색 배경) + 자동 열너비가 필요하므로 exceljs 기반 서비스 사용
    const today = new Date().toISOString().slice(0, 10)
    downloadStyledWorkbook(
      [
        { name: 'Delivery',      aoa: aoaDelivery,                    headerFill: true },
        { name: '합배송',         aoa: aoaCombined,                    headerFill: true },
        { name: 'shipment_list', aoa: buildShipmentAoA(outboundShipmentRows) },
        { name: '남은상품',       aoa: buildShipmentAoA(leftover) },
        ...(outboundStockRows.length > 0 ? [{ name: '재고출고', aoa: stockAoa, headerFill: true }] : []),
      ],
      `출고준비(${today}).xlsx`,
    ).catch((err) => {
      console.error('[출고엑셀] 생성 실패:', err)
      alert(`출고엑셀 생성 실패: ${err.message}`)
    })

    // ── 추가발송 기록 — 모자란 줄(추가★)의 남은 수량을 화면 · DB 에 같이 ──
    //   같은 배정으로 엑셀을 다시 받아도 값이 같다 (배정 결과에서 다시 계산)
    const extraPatches = planExtraShipPatches({
      rows: items,
      rowKeyOf: getRowKey,
      allocMap: outboundAllocMap,
      demandKeys: outboundDemandKeys,
    })
    if (extraPatches.length > 0) {
      const { userId } = getUserInfo()
      saveOrderRowPatches(userId, extraPatches, EXTRA_SHIP_LABEL)
        .then(({ failedBoxIds }) => {
          const failed = new Set(failedBoxIds)
          applyRowPatches(extraPatches.filter((x) => !failed.has(x.shipmentBoxId)))
          if (failed.size > 0) {
            alert(`${EXTRA_SHIP_LABEL} 기록 ${failed.size}건을 저장하지 못했습니다.\n[출고엑셀] 을 다시 받아 주세요.`)
          }
        })
        .catch((err) => {
          console.error(`[${EXTRA_SHIP_LABEL}] 기록 실패:`, err)
          alert(`${EXTRA_SHIP_LABEL} 기록 실패: ${err?.message ?? ''}\n[출고엑셀] 을 다시 받아 주세요.`)
        })
    }
  }, [items, outboundAllocMap, outboundDemandKeys, outboundShipmentRows, outboundStockRows, orderItemCountMap, getUserInfo, applyRowPatches])

  // ── [바코드 연결] 핸들러 ──────────────────────────────────────────
  const [barcodeLoading, setBarcodeLoading] = useState(false)

  //   rows 를 받는 이유: [주문 & 바코드] 는 업데이트 직후의 목록으로 돌려야 하는데,
  //   그 시점의 items 는 아직 업데이트 전 값(클로저)이라 다시 읽은 목록을 직접 넘긴다.
  const runBarcodeLink = useCallback(async (rows: PersonalOrderRow[]) => {
    const { userId } = getUserInfo()
    if (!userId) {
      alert('로그인 정보를 확인해 주세요.')
      return
    }

    const targets = barcodeLinkTargets(rows)
    if (targets.length === 0) {
      alert('바코드가 없는 주문이 없습니다.')
      return
    }

    // ── 진행 모달 초기화 ──────────────────────────────────────
    setProgressTitle('바코드 연결')
    setProgressSteps([
      { label: '로켓그로스 상품(si_rg_items) 조회', state: 'pending' },
      { label: '6단계 규칙 매칭', state: 'pending' },
      { label: 'DB 저장', state: 'pending' },
    ])
    setProgressStatus(`대상 ${targets.length}건`)
    setProgressOpen(true)
    setBarcodeLoading(true)

    try {
      // STEP 1: 로켓그로스 상품 조회
      updateStep(0, 'active')
      const rgItems = await fetchRgItemsWithBarcode(userId)
      if (rgItems.length === 0) {
        updateStep(0, 'error')
        alert('로켓그로스 상품(si_rg_items)에 바코드 데이터가 없습니다.')
        closeProgress()
        return
      }
      updateStep(0, 'done', `${rgItems.length}건`)

      // STEP 2: 매칭
      updateStep(1, 'active')
      const matches = matchBarcodes(targets, rgItems)
      if (matches.size === 0) {
        updateStep(1, 'error')
        alert(`매칭 결과: 0건\n대상 ${targets.length}건 중 매칭된 바코드가 없습니다.`)
        closeProgress()
        return
      }
      updateStep(1, 'done', `${matches.size}/${targets.length}건`)

      // STEP 3: DB 저장
      updateStep(2, 'active')
      const saveResult = await saveBarcodes(matches, userId)
      updateStep(2, 'done', `${saveResult.updated}건`)

      // 로컬 상태 업데이트
      setItems((prev) =>
        prev.map((row) => {
          if (row.id && matches.has(row.id)) {
            return { ...row, barcode: matches.get(row.id)! }
          }
          return row
        }),
      )

      const unmatched = targets.length - matches.size
      setProgressStatus(`성공 ${matches.size} / 실패 ${unmatched} / 저장 ${saveResult.updated}`)
      setTimeout(() => closeProgress(), 1500)
    } catch (err: any) {
      console.error('[바코드 연결] 실패:', err)
      setProgressSteps((prev) =>
        prev.map((s) => (s.state === 'active' ? { ...s, state: 'error' } : s)),
      )
      setProgressStatus(`실패: ${err.message}`)
      alert(`바코드 연결 실패: ${err.message}`)
    } finally {
      setBarcodeLoading(false)
    }
  }, [getUserInfo, updateStep, closeProgress])

  const handleBarcodeLink = useCallback(() => runBarcodeLink(items), [items, runBarcodeLink])

  // ── [주문 & 바코드] 핸들러 — [주문 업데이트] → [바코드 연결] 을 차례로 ──
  //   업데이트가 실패·취소되면 바코드 연결로 넘어가지 않는다.
  //   업데이트 뒤 바코드가 빈 주문이 없으면 바코드 연결은 건너뛰고 그대로 닫는다.
  const handleUpdateAndBarcodeLink = useCallback(async () => {
    const freshData = await runOrderUpdate()
    if (!freshData) return
    if (barcodeLinkTargets(freshData).length === 0) {
      setProgressStatus((prev) => `${prev} · 바코드 연결 대상 없음`)
      setTimeout(() => closeProgress(), 1200)
      return
    }
    await runBarcodeLink(freshData)
  }, [runOrderUpdate, runBarcodeLink, closeProgress])

  // ── [바코드 재연결 (선택)] 핸들러 ────────────────────────────────
  //   [업데이트] 가 바코드를 보존하게 되면서 잘못 붙은 바코드도 남는다.
  //   선택 행을 바코드 유무와 무관하게 다시 매칭해 덮어쓴다.
  //   매칭에 실패한 행은 기존 값을 지우지 않고 건수만 보고한다.
  const handleBarcodeRelink = useCallback(async () => {
    const { userId } = getUserInfo()
    if (!userId) {
      alert('로그인 정보를 확인해 주세요.')
      return
    }
    const targets = items.filter((r) => selectedIds.has(getRowKey(r)))
    if (targets.length === 0) {
      alert('재연결할 주문을 선택해 주세요.')
      return
    }

    setProgressTitle('바코드 재연결 (선택)')
    setProgressSteps([
      { label: '로켓그로스 상품(si_rg_items) 조회', state: 'pending' },
      { label: '6단계 규칙 재매칭', state: 'pending' },
      { label: 'DB 저장', state: 'pending' },
    ])
    setProgressStatus(`대상 ${targets.length}건`)
    setProgressOpen(true)
    setBarcodeLoading(true)

    try {
      updateStep(0, 'active')
      const rgItems = await fetchRgItemsWithBarcode(userId)
      if (rgItems.length === 0) {
        updateStep(0, 'error')
        alert('로켓그로스 상품(si_rg_items)에 바코드 데이터가 없습니다.')
        closeProgress()
        return
      }
      updateStep(0, 'done', `${rgItems.length}건`)

      updateStep(1, 'active')
      const matches = matchBarcodes(targets, rgItems)
      const unmatched = targets.length - matches.size
      // 값이 실제로 바뀌는 행만 저장 (같은 바코드면 write 생략)
      const changed = new Map<string, string>()
      for (const r of targets) {
        if (!r.id) continue
        const next = matches.get(r.id)
        if (next && next !== r.barcode) changed.set(r.id, next)
      }
      if (matches.size === 0) {
        updateStep(1, 'error')
        alert(`매칭 결과: 0건\n선택 ${targets.length}건 모두 매칭되지 않아 기존 바코드를 유지합니다.`)
        closeProgress()
        return
      }
      updateStep(1, 'done', `매칭 ${matches.size} / 미매칭 ${unmatched} / 변경 ${changed.size}`)

      updateStep(2, 'active')
      const saveResult = changed.size > 0
        ? await saveBarcodes(changed, userId)
        : { updated: 0, errors: [] as string[] }
      updateStep(2, 'done', `${saveResult.updated}건`)

      if (changed.size > 0) {
        setItems((prev) =>
          prev.map((row) =>
            row.id && changed.has(row.id) ? { ...row, barcode: changed.get(row.id)! } : row,
          ),
        )
      }

      setProgressStatus(
        `매칭 ${matches.size} / 미매칭 ${unmatched} (기존 유지) / 변경 저장 ${saveResult.updated}` +
        (saveResult.errors.length > 0 ? ` / 저장 실패 ${saveResult.errors.length}` : ''),
      )
      setTimeout(() => closeProgress(), 1800)
    } catch (err: any) {
      console.error('[바코드 재연결] 실패:', err)
      setProgressSteps((prev) =>
        prev.map((s) => (s.state === 'active' ? { ...s, state: 'error' } : s)),
      )
      setProgressStatus(`실패: ${err.message}`)
      alert(`바코드 재연결 실패: ${err.message}`)
    } finally {
      setBarcodeLoading(false)
    }
  }, [items, selectedIds, getUserInfo, updateStep, closeProgress])

  // ══════════════════════════════════════════════════════════════════
  // 송장 통합 업로드 (엑셀 운송장번호 + PDF 라벨) — 동시 등록
  // ══════════════════════════════════════════════════════════════════

  // ── 엑셀 행 파싱: C열(주문번호) → E열(운송장번호), F열 'N' = 저장 제외 ──
  const readInvoiceXlsx = useCallback(async (file: File): Promise<Map<string, string>> => {
    const binaryStr = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = (ev) => resolve(ev.target?.result as string)
      reader.onerror = () => reject(new Error('엑셀 파일 읽기 실패'))
      reader.readAsBinaryString(file)
    })
    const workbook = XLSX.read(binaryStr, { type: 'binary' })
    const worksheet = workbook.Sheets[workbook.SheetNames[0]]
    const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 }) as any[][]

    const map = new Map<string, string>()   // order_id → invoice_number (유효 행 전체)
    // 1행은 헤더이므로 제외한다.
    //   헤더의 C열('주문번호')·E열('운송장번호')이 비어있지 않아 그냥 돌리면
    //   유효 행으로 잡혀 집계 건수가 1 늘어난다.
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i]
      if (!row) continue
      const orderId = row[2] != null ? String(row[2]).trim() : ''
      const invoiceNum = row[4] != null ? String(row[4]).trim() : ''
      const skipFlag = row[5] != null ? String(row[5]).trim().toUpperCase() : ''
      if (!orderId || !invoiceNum || skipFlag === 'N') continue
      map.set(orderId, invoiceNum)
    }
    return map
  }, [])

  // ── PDF 파싱 (File 별 재파싱 방지 캐시) ────────────────────────
  const parsePdfCached = useCallback(async (file: File): Promise<ParsedInvoicePage[]> => {
    const cached = parsedPdfCacheRef.current.get(file)
    if (cached) return cached
    const pages = await parsePdfInvoices(file)
    parsedPdfCacheRef.current.set(file, pages)
    return pages
  }, [])

  // ── 업로드 계획 수립 (분석 미리보기 + 실제 업로드 공용) ────────
  //   요약(summary) + 엑셀 등록 대상(registerMap) + 업로드 대상 PDF(matchedPages)
  const buildInvoicePlan = useCallback(async (
    xlsxFile: File,
    pdfFiles: File[],
  ): Promise<{
    summary: InvoiceUploadSummary
    registerMap: Map<string, string>
    /** PDF 는 여러 개일 수 있고 pageIndex 는 각 파일 기준이므로 파일별로 묶어 둔다 */
    matchedByFile: { file: File; pages: ParsedInvoicePage[] }[]
    matchedCount: number
  }> => {
    // (1) 엑셀 파싱 → 유효 운송장 맵
    const xlsxMap = await readInvoiceXlsx(xlsxFile)
    const excelTotal = xlsxMap.size

    const orderIdSet = new Set(items.map((r) => r.order_id).filter(Boolean))
    const pendingSet = new Set(items.filter((r) => r.pending_invoice_number).map((r) => r.order_id))
    const releaseStopSet = new Set(items.filter((r) => r.release_stop).map((r) => r.order_id))
    const isCombined = (oid: string) => (orderItemCountMap.get(oid) ?? 1) > 1

    // 이미 입고된 주문 — 송장이 출력되어 실물에 부착된 상태이므로 재등록 대상이 아니다.
    //   입고 집계는 (order_id|option_id) 단위라, 한 라인이라도 입고면 주문 전체를 제외한다.
    const arrivedSet = new Set(
      items
        .filter((r) =>
          r.order_id
          && (aggMap.get(makeFulfillmentKey(r.order_id, r.vendor_item_id))?.arrival ?? 0) > 0)
        .map((r) => r.order_id),
    )

    // (2) 엑셀 운송장 등록 대상 — 주문 존재 + 합배송 아님 + 입고 전
    const registerMap = new Map<string, string>()
    for (const [oid, inv] of xlsxMap) {
      if (!orderIdSet.has(oid)) continue
      if (isCombined(oid)) continue
      if (arrivedSet.has(oid)) continue
      registerMap.set(oid, inv)
    }

    // (3) PDF 파싱 → 업로드 대상 판정 (여러 PDF 순회)
    //     조건: 주문 존재 + 합배송 아님 + 출고중지 아님 + 운송장번호 존재(xlsx/기존)
    const hasTracking = (oid: string) =>
      xlsxMap.has(oid) || trackingMap.has(oid) || pendingSet.has(oid) || invoiceOrderIds.has(oid)

    // (3-1) 전체 PDF 를 먼저 파싱하고 주문번호 등장 횟수를 집계한다.
    //       → 동일 주문번호가 2건 이상이면 어느 라벨이 맞는지 알 수 없으므로
    //         '첫 건만 업로드'가 아니라 해당 주문 전체를 업로드 대상에서 제외한다.
    const parsedPerFile: { file: File; pages: ParsedInvoicePage[] }[] = []
    const orderIdCount = new Map<string, number>()
    let pdfTotal = 0

    for (const pdfFile of pdfFiles) {
      const pages = await parsePdfCached(pdfFile)
      parsedPerFile.push({ file: pdfFile, pages })
      pdfTotal += pages.length
      for (const p of pages) {
        orderIdCount.set(p.orderId, (orderIdCount.get(p.orderId) ?? 0) + 1)
      }
    }

    // (3-2) 업로드 대상 판정
    const matchedByFile: { file: File; pages: ParsedInvoicePage[] }[] = []
    let matchedCount = 0
    let combinedSkip = 0
    let cancelSkip = 0
    let duplicateSkip = 0
    let arrivedSkip = 0
    const duplicateReported = new Set<string>()   // 실패 목록에 주문당 1줄만
    const failures: { orderId: string; reason: string }[] = []

    for (const { file, pages } of parsedPerFile) {
      const matched: ParsedInvoicePage[] = []
      for (const p of pages) {
        if (!orderIdSet.has(p.orderId)) { failures.push({ orderId: p.orderId, reason: '주문 없음' }); continue }
        if (isCombined(p.orderId)) { combinedSkip++; continue }
        if (releaseStopSet.has(p.orderId)) { cancelSkip++; continue }
        // 이미 입고 = 송장이 실물에 부착됨 → 재등록하지 않는다
        if (arrivedSet.has(p.orderId)) { arrivedSkip++; continue }
        if (!hasTracking(p.orderId)) { failures.push({ orderId: p.orderId, reason: '운송장번호 없음' }); continue }

        // 동일 주문번호 2건 이상 → 전부 업로드 제외
        const dupCount = orderIdCount.get(p.orderId) ?? 0
        if (dupCount > 1) {
          duplicateSkip++
          if (!duplicateReported.has(p.orderId)) {
            duplicateReported.add(p.orderId)
            failures.push({ orderId: p.orderId, reason: `주문번호 중복 ${dupCount}건 — 업로드 제외` })
          }
          continue
        }

        matched.push(p)
      }

      if (matched.length > 0) {
        matchedByFile.push({ file, pages: matched })
        matchedCount += matched.length
      }
    }

    const summary: InvoiceUploadSummary = {
      excelTotal,
      excelRegister: registerMap.size,
      pdfTotal,
      pdfMatch: matchedCount,
      combinedSkip,
      cancelSkip,
      duplicateSkip,
      arrivedSkip,
      failures,
    }
    return { summary, registerMap, matchedByFile, matchedCount }
  }, [items, orderItemCountMap, trackingMap, invoiceOrderIds, aggMap, readInvoiceXlsx, parsePdfCached])

  // ── 모달 요약 분석 (파일 2개 준비되면 자동 호출) ──────────────
  const analyzeInvoiceFiles = useCallback(async (xlsxFile: File, pdfFiles: File[]): Promise<InvoiceUploadSummary> => {
    const { summary } = await buildInvoicePlan(xlsxFile, pdfFiles)
    return summary
  }, [buildInvoicePlan])

  // ── [업로드] 실행 — 엑셀 운송장 등록 + PDF Storage 업로드 ──────
  const handleInvoiceUpload = useCallback(async (xlsxFile: File, pdfFiles: File[]) => {
    const { userId } = getUserInfo()
    if (!userId) {
      alert('로그인 정보를 확인해 주세요.')
      return
    }

    setProgressTitle('송장 업로드')
    setProgressSteps([
      { label: '파일 분석 (엑셀·PDF 매칭)', state: 'pending' },
      { label: '엑셀 운송장번호 등록', state: 'pending' },
      { label: 'PDF Storage 업로드', state: 'pending' },
    ])
    setProgressStatus(
      `${xlsxFile.name} · PDF ${pdfFiles.length}개`,
    )
    setProgressOpen(true)
    setInvoiceUploading(true)

    try {
      // STEP 1: 분석
      updateStep(0, 'active')
      const { summary, registerMap, matchedByFile, matchedCount } =
        await buildInvoicePlan(xlsxFile, pdfFiles)
      if (registerMap.size === 0 && matchedCount === 0) {
        updateStep(0, 'error')
        alert('등록할 항목이 없습니다.')
        closeProgress()
        return
      }
      updateStep(0, 'done', `엑셀 ${registerMap.size} · PDF ${matchedCount}`)

      // STEP 2: 엑셀 운송장번호 등록 (pending_invoice_number)
      updateStep(1, 'active', `0/${registerMap.size}`)
      let regResult = { success: 0, errors: 0 }
      if (registerMap.size > 0) {
        regResult = await updatePendingInvoiceNumbers(userId, registerMap)
        setItems((prev) =>
          prev.map((row) =>
            row.order_id && registerMap.has(row.order_id)
              ? { ...row, pending_invoice_number: registerMap.get(row.order_id)! }
              : row,
          ),
        )
      }
      updateStep(1, 'done', `${regResult.success}건`)

      // STEP 3: PDF Storage 업로드 (order_id 별 분리 저장)
      //   pageIndex 는 각 PDF 기준이므로 파일 단위로 나눠 업로드한다.
      updateStep(2, 'active', `0/${matchedCount}`)
      const upResult = { success: 0, failed: 0, errors: [] as string[] }
      const uploadedOrderIds: string[] = []

      for (const { file, pages } of matchedByFile) {
        const r = await splitAndUploadPages(file, pages, userId)
        upResult.success += r.success
        upResult.failed += r.failed
        upResult.errors.push(...r.errors)
        if (r.success > 0) uploadedOrderIds.push(...pages.map((p) => p.orderId))
        updateStep(2, 'active', `${upResult.success}/${matchedCount}`)
      }

      if (uploadedOrderIds.length > 0) {
        setInvoiceOrderIds((prev) => {
          const next = new Set(prev)
          for (const oid of uploadedOrderIds) next.add(oid)
          return next
        })
      }
      updateStep(2, 'done', `${upResult.success}건`)

      setProgressStatus(
        `완료 — 엑셀 ${regResult.success}, PDF ${upResult.success}` +
        (summary.combinedSkip > 0 ? `, 합배송 ${summary.combinedSkip}` : '') +
        (summary.cancelSkip > 0 ? `, 출고중지 ${summary.cancelSkip}` : '') +
        (summary.duplicateSkip > 0 ? `, 중복제외 ${summary.duplicateSkip}` : '') +
        (summary.arrivedSkip > 0 ? `, 입고제외 ${summary.arrivedSkip}` : '') +
        (summary.failures.length > 0 ? `, 실패 ${summary.failures.length}` : '') +
        (upResult.failed > 0 ? `, 업로드실패 ${upResult.failed}` : ''),
      )
      setInvoiceUploadModalOpen(false)
      setTimeout(() => closeProgress(), 1500)
    } catch (err: any) {
      console.error('[송장 업로드] 실패:', err)
      setProgressSteps((prev) =>
        prev.map((s) => (s.state === 'active' ? { ...s, state: 'error' } : s)),
      )
      setProgressStatus(`실패: ${err.message}`)
      alert(`송장 업로드 실패: ${err.message}`)
    } finally {
      setInvoiceUploading(false)
    }
  }, [getUserInfo, buildInvoicePlan, updateStep, closeProgress])

  // ══════════════════════════════════════════════════════════════════
  // 송장 업데이트 — 출고중지 + 배송완료 정리 (storage 라벨 삭제)
  //   · 출고중지(release_stop) 주문: 더 이상 출고하지 않으므로 라벨 삭제
  //   · 배송완료만 남은 주문(활성 상태 없음): 라벨 보관 불필요
  // ══════════════════════════════════════════════════════════════════
  const handleInvoiceUpdate = useCallback(async () => {
    const { userId } = getUserInfo()
    if (!userId) {
      alert('로그인 정보를 확인해 주세요.')
      return
    }

    const ACTIVE_STATUSES = new Set(['INSTRUCT', 'DEPARTURE'])
    const TERMINAL_STATUS = 'FINAL_DELIVERY'

    // order_id → status Set, 출고중지 order 집합
    const orderStatuses = new Map<string, Set<string>>()
    const releaseStopOrders = new Set<string>()
    for (const row of items) {
      if (!row.order_id) continue
      const s = orderStatuses.get(row.order_id) ?? new Set<string>()
      s.add(row.status)
      orderStatuses.set(row.order_id, s)
      if (row.release_stop) releaseStopOrders.add(row.order_id)
    }

    // 삭제 대상 = (출고중지 ∪ 배송완료-only) ∩ storage 파일 존재
    const deleteSet = new Set<string>()
    for (const oid of releaseStopOrders) {
      if (invoiceOrderIds.has(oid)) deleteSet.add(oid)
    }
    for (const [oid, statuses] of orderStatuses) {
      const hasActive = [...statuses].some((st) => ACTIVE_STATUSES.has(st))
      const hasTerminal = statuses.has(TERMINAL_STATUS)
      if (!hasActive && hasTerminal && invoiceOrderIds.has(oid)) deleteSet.add(oid)
    }

    if (deleteSet.size === 0) {
      alert('삭제할 송장 파일이 없습니다.\n(출고중지·배송완료 정리 대상 없음)')
      return
    }
    if (!window.confirm(`송장 파일 ${deleteSet.size}건을 삭제합니다.\n(출고중지·배송완료 정리 대상)\n계속하시겠습니까?`)) return

    setInvoiceUpdating(true)
    try {
      const deleteIds = Array.from(deleteSet)
      const { deleted, errors } = await deleteInvoicesByOrderIds(userId, deleteIds)
      if (deleted > 0) {
        setInvoiceOrderIds((prev) => {
          const next = new Set(prev)
          for (const id of deleteIds) next.delete(id)
          return next
        })
      }
      alert(`송장 업데이트 완료 — ${deleted}건 삭제${errors.length > 0 ? `\n오류 ${errors.length}건` : ''}`)
    } catch (err: any) {
      console.error('[송장 업데이트] 실패:', err)
      alert(`송장 업데이트 실패: ${err.message}`)
    } finally {
      setInvoiceUpdating(false)
    }
  }, [items, invoiceOrderIds, getUserInfo])

  // ── [송장 인쇄] 핸들러 (체크된 주문 일괄 인쇄) ───────────────────
  const [invoicePrinting, setInvoicePrinting] = useState(false)

  const handleInvoicePrint = useCallback(async () => {
    if (selectedIds.size === 0) {
      alert('주문을 선택해 주세요.')
      return
    }

    const { userId } = getUserInfo()
    if (!userId) {
      alert('로그인 정보를 확인해 주세요.')
      return
    }

    // 선택된 행(row.id) → order_id 매핑 (중복 제거)
    const orderIds = Array.from(
      new Set(
        items
          .filter((r) => selectedIds.has(getRowKey(r)))
          .map((r) => r.order_id)
          .filter(Boolean),
      ),
    )

    if (orderIds.length === 0) {
      alert('선택된 주문의 주문번호를 찾을 수 없습니다.')
      return
    }

    setInvoicePrinting(true)
    try {
      const result = await printMultipleInvoices(userId, orderIds)

      // 결과 요약 (인쇄 창은 서비스에서 열림)
      const parts = [`인쇄 준비 완료\n- 선택: ${orderIds.length}건\n- 성공: ${result.success}건`]
      if (result.missing.length > 0) {
        parts.push(`- 송장 미등록: ${result.missing.length}건\n  (${result.missing.slice(0, 5).join(', ')}${result.missing.length > 5 ? '...' : ''})`)
      }
      if (result.failed.length > 0) {
        parts.push(`- 처리 실패: ${result.failed.length}건`)
      }
      if (result.success === 0) {
        alert(parts.join('\n'))
      } else if (result.missing.length > 0 || result.failed.length > 0) {
        alert(parts.join('\n'))
      }
    } catch (err: any) {
      console.error('[송장 인쇄] 실패:', err)
      alert(`송장 인쇄 실패: ${err.message}`)
    } finally {
      setInvoicePrinting(false)
    }
  }, [selectedIds, items, getUserInfo])

  // ── 페이지네이션 ──────────────────────────────────────────────
  const filteredCount = filteredItems.length
  const totalPages = Math.max(1, Math.ceil(filteredCount / PAGE_SIZE))
  const pagedItems = filteredItems.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  )

  // ── 체크박스 핸들러 ───────────────────────────────────────────
  //   selectedIds 키 = row.id (uuid). 한 송장박스(shipment_box_id)에 여러
  //   아이템이 들어있는 케이스에서 행 하나만 선택 가능하도록 행별 유일 키 사용.
  //   id 가 없는 행은 (shipment_box_id|vendor_item_id) fallback.

  const handleSelectAll = useCallback(
    (checked: boolean) => {
      if (checked) {
        const ids = new Set(pagedItems.map(getRowKey))
        setSelectedIds(ids)
      } else {
        setSelectedIds(new Set())
      }
    },
    [pagedItems],
  )

  const handleSelectRow = useCallback(
    (rowKey: string, checked: boolean) => {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        if (checked) next.add(rowKey)
        else next.delete(rowKey)
        return next
      })
    },
    [],
  )

  const isAllSelected =
    pagedItems.length > 0 && pagedItems.every((r) => selectedIds.has(getRowKey(r)))

  // ── 페이지네이션 헬퍼 ──────────────────────────────────────────
  const getPageNumbers = useCallback(() => {
    const pages: (number | 'ellipsis')[] = []
    if (totalPages <= 5) {
      for (let i = 1; i <= totalPages; i++) pages.push(i)
    } else {
      pages.push(1)
      if (currentPage > 3) pages.push('ellipsis')
      const start = Math.max(2, currentPage - 1)
      const end = Math.min(totalPages - 1, currentPage + 1)
      for (let i = start; i <= end; i++) pages.push(i)
      if (currentPage < totalPages - 2) pages.push('ellipsis')
      pages.push(totalPages)
    }
    return pages
  }, [currentPage, totalPages])

  // ── 반환 ──────────────────────────────────────────────────────
  return {
    // 상태
    selectedTabs,
    searchValue,
    setSearchValue,
    currentPage,
    setCurrentPage,
    loading,
    updating,
    selectedIds,
    acknowledging,
    showUnorderedOnly,
    showCartOnly,
    showReleaseStopOnly,
    showNoInvoiceOnly,
    showReorderOnly,
    showNoteOnly,
    selectedStatuses,
    invoiceOrderIds,
    selectedDrawerItem,
    setSelectedDrawerItem,
    noteMap,
    handleSaveNote,

    // [배송준비] · [출고중지] — useDeliveryInstruct · useShipmentStop 에 넘길 원천 데이터 + 반영 콜백
    items,
    getUserInfo,
    applyRowPatches,
    handleExtraShipRelease,

    // 출고준비 / 출고엑셀
    outboundActive,
    outboundLoading,
    outboundModalOpen,
    setOutboundModalOpen,
    shipmentOptions,
    stockSummary,
    outboundAllocMap,
    handleOutboundToggle,
    handleOutboundConfirm,
    handleOutboundExcel,

    // 진행 모달
    progressOpen,
    progressTitle,
    progressSteps,
    progressStatus,

    // 필터/페이지네이션
    filteredCount,
    totalPages,
    pagedItems,
    isAllSelected,
    getPageNumbers,

    // 핸들러
    handleSearchSubmit,
    handleTabChange,
    handleUpdate,
    handleAcknowledge,
    handleExcelDownload,
    handleOrderCopy,
    handleOrderSend,
    orderSending,
    orderSendModalOpen,
    setOrderSendModalOpen,
    handleConfirmOrderSend,
    carts,
    cartsLoading,
    handleRowClick,
    handleBarcodeLink,
    handleBarcodeRelink,
    handleUpdateAndBarcodeLink,
    barcodeLoading,
    trackingMap,
    stockMap,
    refreshStockMap,
    reloadFromDb,
    // 송장 통합 업로드 모달
    invoiceUploadModalOpen,
    setInvoiceUploadModalOpen,
    invoiceUploading,
    analyzeInvoiceFiles,
    handleInvoiceUpload,
    // 송장 업데이트 (출고중지·배송완료 정리)
    handleInvoiceUpdate,
    invoiceUpdating,
    handleInvoicePrint,
    invoicePrinting,
    handleSelectAll,
    handleSelectRow,
    toggleUnorderedOnly,
    toggleCartOnly,
    toggleReleaseStopOnly,
    toggleNoInvoiceOnly,
    toggleReorderOnly,
    toggleNoteOnly,
    toggleStatusFilter,

    // fulfillment 헬퍼
    getAgg,
    getRowStatus,
    reorderCountMap,
    orderItemCountMap,
  }
}
