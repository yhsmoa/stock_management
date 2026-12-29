/* ================================================================
   개인주문 — 쿠팡 주문 동기화의 본체 (화면 · 서버 공용)
   - 화면(services/personalOrderService.ts)과 서버 자동 주문(src/server/autoOrder)이
     같은 규칙으로 돌도록, 규칙을 이 파일 한 곳에 둔다.
   - 이 파일은 브라우저 값(localStorage · window)이나 DB 연결을 직접 가져오지 않는다.
     쿠팡 호출과 DB 연결은 부르는 쪽이 인자로 넘긴다:
       · 화면 — 이 서버의 쿠팡 프록시(/api/coupang/*) + 게이트웨이 DB 연결
       · 서버 — 쿠팡 직접 호출 + 비밀 키 DB 연결
   - 들어 있는 것: 상태 표 · 행 타입 · 발주서/반품요청 조회 순서 · 응답 → 행 변환 · 저장(이월 + 정리)
   ================================================================ */

import type { SupabaseClient } from '@supabase/supabase-js'
import { kstDaysAgo } from '../renderer/utils/kstDate'

// ── 상수 ──────────────────────────────────────────────────────────
const SUPABASE_BATCH_SIZE = 500
const SUPABASE_PAGE_SIZE = 1000      // PostgREST 기본 반환 상한 — 조회 루프 단위
const SUPABASE_IN_DELETE_SIZE = 300  // .in() 삭제 청크 (URL 길이 보호)
const ORDERSHEET_MAX_PER_PAGE = 50   // 쿠팡 API 최대값 (1회 요청당 행 수)
const ACKNOWLEDGE_BATCH_SIZE = 50    // 쿠팡 주문확인 API 최대 50개

// ── prune 안전장치 ────────────────────────────────────────────────
//   쿠팡이 에러 없이 일부 상태만 빈 배열로 돌려주면 "안 온 행" 이 대량으로
//   잡혀 기존 주문이 한꺼번에 지워진다. 삭제 대상이 아래 기준을 넘으면 저장하지 않고 돌려준다.
//   · 화면 — 사용자 확인을 받은 뒤 forcePrune 으로 다시 호출
//   · 서버 자동 주문 — 물어볼 사람이 없으므로 그 회차를 멈춘다
//   기준: max(PRUNE_GUARD_MIN, 기존 행수 × PRUNE_GUARD_RATIO)
const PRUNE_GUARD_MIN = 50
const PRUNE_GUARD_RATIO = 0.3
const FETCH_CONCURRENCY = 2          // rate limit 보호용 동시 요청 제한
const MAX_RETRIES = 3                // 요청 실패 시 재시도 횟수
const RETRY_BASE_DELAY_MS = 500      // 지수 백오프 기본 지연 (0.5s, 1s, 2s)

const ORDERS_TABLE = 'coupang_personal_orders'

// ══════════════════════════════════════════════════════════════════
// 동시 실행 제한 러너 — Promise-returning 함수 배열을 limit 만큼만 동시 실행
// - 세마포어/풀 패턴: cursor 기반 워커가 태스크를 하나씩 집어감
// - 실패 전파: 한 건이라도 throw 하면 전체 reject
// - 결과 순서는 입력 순서 유지
// ══════════════════════════════════════════════════════════════════

async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length)
  let cursor = 0

  async function worker() {
    while (true) {
      const idx = cursor++
      if (idx >= tasks.length) return
      results[idx] = await tasks[idx]()
    }
  }

  const workerCount = Math.min(limit, tasks.length)
  await Promise.all(Array.from({ length: workerCount }, worker))
  return results
}

// ══════════════════════════════════════════════════════════════════
// 상태 표 · 행 타입
// ══════════════════════════════════════════════════════════════════

/** 쿠팡 API 상태코드 → 한글 */
export const STATUS_MAP: Record<string, string> = {
  ACCEPT: '결제완료',
  INSTRUCT: '상품준비중',
  DEPARTURE: '배송지시',
  DELIVERING: '배송중',
  FINAL_DELIVERY: '배송완료',
  NONE_TRACKING: '업체직송',
}

/** 한글 → 쿠팡 API 상태코드 */
export const STATUS_REVERSE_MAP: Record<string, string> = Object.fromEntries(
  Object.entries(STATUS_MAP).map(([k, v]) => [v, k])
)

/** 결제완료 · 상품준비중 상태코드 — 주문확인(ACCEPT → INSTRUCT) 전후 */
export const ORDER_STATUS = {
  ACCEPT: 'ACCEPT',
  INSTRUCT: 'INSTRUCT',
} as const

// ── 분리배송 표기 (coupang_personal_orders.split_shipping — DeliveryList 'F열' 값) ──
//   쿠팡 발주서의 두 필드로 정한다 (mapOrderToRows). 송장 등록(deliveryInstructService)이 같은 값으로 판정한다.
export const SPLIT_SHIPPING = {
  /** splitShipping=true — 이미 분리배송을 시작한 주문 */
  IN_PROGRESS: 'Y',
  /** ableSplitShipping=false — 분리배송할 수 없는 주문 (대개 상품 1종) */
  UNAVAILABLE: '분리배송불가',
  /** 분리배송할 수 있지만 아직 하지 않은 주문 */
  AVAILABLE: 'N',
} as const

// ── 개인주문 행 타입 ──────────────────────────────────────────────
export interface PersonalOrderRow {
  id?: string
  user_id: string
  vendor_id: string
  shipment_box_id: string
  order_id: string
  status: string
  seller_product_id: string
  product_id: string
  vendor_item_id: string
  item_name: string
  option_name: string
  product_name: string
  shipping_count: number
  sales_price_units: number
  order_price_units: number
  delivery_company_name: string
  invoice_number: string
  // 이용자가 송장 xlsx로 등록한 운송장번호 (API invoice_number 가 비었을 때 표시).
  // 새로 추가된 컬럼 — [업데이트] 재삽입 시 별도 보존 로직으로 유지.
  pending_invoice_number?: string | null
  estimated_shipping_date: string | null
  planned_shipping_date: string | null
  in_transit_date_time: string | null
  orderer_name: string
  receiver_name: string
  receiver_safe_number: string
  receiver_post_code: string
  receiver_address: string
  ordered_at: string | null
  paid_at: string | null
  delivered_date: string | null
  parcel_print_message: string
  split_shipping: string
  shipment_type: string
  refer: string
  canceled: boolean
  cancel_count: number
  external_vendor_sku_code: string
  // 로켓그로스 바코드 — [바코드 연결] 이 채운다. API 변환 시엔 '' 이지만
  // savePersonalOrders 가 기존 행의 값을 이월하므로 [업데이트] 로 지워지지 않는다.
  barcode: string
  note: string
  release_stop: boolean  // 출고중지요청(RU) 또는 반품접수(UC) 대상 여부
  // 추가발송 남은 수량 (null·0 = 없음) — 쿠팡에 없는 이 앱의 기록 (extraShipmentService).
  // API 변환 행에는 없고, savePersonalOrders 가 기존 행의 값을 이월한다.
  extra_ship_qty?: number | null
  updated_at?: string
}

// ══════════════════════════════════════════════════════════════════
// 쿠팡 호출 — 부르는 쪽이 넘기는 함수
//   인자: 조회 조건(쿼리) / 결과: 쿠팡 응답 본문(JSON) 그대로
//   서버에 닿지 못했거나 본문이 비었으면 throw 한다 (재시도는 이 파일이 한다).
// ══════════════════════════════════════════════════════════════════

export type CoupangListCall = (params: Record<string, string>) => Promise<any>
export type CoupangAcknowledgeCall = (shipmentBoxIds: number[]) => Promise<any>

// ══════════════════════════════════════════════════════════════════
// 날짜 유틸 — 한국 날짜 기준
//   쿠팡 조회 조건은 `yyyy-mm-dd+09:00`(한국 날짜)다. UTC 로 날짜를 자르면 한국 시각 00~09시에
//   '오늘'이 하루 전으로 밀려 그날 새벽 주문이 조회 범위에서 빠진다 (아침에 도는 자동 주문에 치명적).
// ══════════════════════════════════════════════════════════════════

/** N일 전 한국 날짜 yyyy-mm-dd */
const daysAgo = (n: number): string => kstDaysAgo(n)

/** 오늘 한국 날짜 yyyy-mm-dd */
const today = (): string => kstDaysAgo(0)

/** 쿠팡 API용 날짜 포맷: yyyy-mm-dd+09:00 → URL 인코딩 시 %2B */
function toCoupangDate(date: string): string {
  return `${date}+09:00`
}

// ══════════════════════════════════════════════════════════════════
// 쿠팡 응답 검증 — 에러 본문을 '0건'으로 오인하지 않도록
//   쿠팡 프록시는 HTTP 상태와 무관하게 쿠팡 JSON 을 그대로 넘긴다. 인증 실패·IP 미허용·호출 제한 같은
//   쿠팡 에러도 본문으로 오므로, 여기서 걸러내지 않으면
//   "조회 0건" 으로 처리되고 → 저장 단계의 prune 이 기존 주문을 전부 지운다.
//   성공 판정: data 가 배열이거나, 성공 코드(200/SUCCESS)인 경우만.
// ══════════════════════════════════════════════════════════════════

const COUPANG_SUCCESS_CODES = new Set(['200', 'SUCCESS'])

function assertCoupangListResponse(apiData: any, label: string): void {
  if (Array.isArray(apiData?.data)) return
  if (COUPANG_SUCCESS_CODES.has(String(apiData?.code ?? ''))) return
  const detail = apiData?.message
    ?? (apiData == null ? '응답 없음' : JSON.stringify(apiData).slice(0, 200))
  throw new Error(`쿠팡 ${label} 조회 실패: ${detail}`)
}

// ══════════════════════════════════════════════════════════════════
// 목록 조회 공통 — 한 페이지(재시도) · 한 구간(nextToken 페이징)
// ══════════════════════════════════════════════════════════════════

/** 단일 페이지 호출 (재시도 포함) — 빈 응답/500 에러 시 지수 백오프로 재시도 */
async function fetchListPage(
  call: CoupangListCall,
  params: Record<string, string>,
  label: string,
): Promise<any> {
  let lastErr: Error | null = null
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const apiData = await call(params)
      assertCoupangListResponse(apiData, label)
      return apiData
    } catch (err: any) {
      lastErr = err
      if (attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt)
        console.warn(
          `[${label} 재시도] ${attempt + 1}/${MAX_RETRIES} — ${err.message} (${delay}ms 대기)`,
        )
        await new Promise((r) => setTimeout(r, delay))
      }
    }
  }
  throw lastErr ?? new Error(`${label} 조회 실패 (알 수 없는 오류)`)
}

/** 특정 상태 + 기간의 목록 조회 (nextToken 페이징) */
async function fetchListByStatus(
  call: CoupangListCall,
  label: string,
  status: string,
  fromDate: string,
  toDate: string,
): Promise<any[]> {
  let allData: any[] = []
  let nextToken: string | null = null

  do {
    const params: Record<string, string> = {
      createdAtFrom: toCoupangDate(fromDate),
      createdAtTo: toCoupangDate(toDate),
      status,
      maxPerPage: String(ORDERSHEET_MAX_PER_PAGE),
    }
    if (nextToken) params.nextToken = nextToken

    const apiData = await fetchListPage(call, params, label)

    if (apiData?.data && Array.isArray(apiData.data)) {
      allData = allData.concat(apiData.data)
    }

    nextToken = apiData?.nextToken || null
  } while (nextToken)

  return allData
}

// ══════════════════════════════════════════════════════════════════
// 쿠팡 발주서 조회
// ══════════════════════════════════════════════════════════════════

/**
 * 전체 상태 발주서 조회 — 병렬 실행 (FETCH_CONCURRENCY 만큼 동시)
 * - ACCEPT/INSTRUCT/DEPARTURE: 60일 (2분할)
 * - DELIVERING/FINAL_DELIVERY: 30일 (1회)
 */
export async function fetchAllOrdersheetsWith(
  call: CoupangListCall,
  onProgress?: (msg: string) => void,
): Promise<any[]> {
  // ── 태스크 빌드: (status, from, to, label) ─────────────────
  type Task = { status: string; fromDate: string; toDate: string; label: string }

  // 60일(2분할): 장기 체류 가능 상태 / 30일(1회): 배송 이후 상태 + 배송중(단기 체류)
  // NOTE: 'NONE_TRACKING'(업체직송)은 쿠팡 API 응답이 매우 느려 임시 비활성화.
  //        재활성화 시 shortStatuses 에 'NONE_TRACKING' 다시 추가.
  const longStatuses = ['ACCEPT', 'INSTRUCT', 'DEPARTURE']
  const shortStatuses = ['DELIVERING', 'FINAL_DELIVERY']

  const tasks: Task[] = [
    // 60일 상태 — 2분할 (API 31일 제한 대응)
    ...longStatuses.flatMap((status) => [
      { status, fromDate: daysAgo(60), toDate: daysAgo(30), label: `${STATUS_MAP[status]} (1/2)` },
      { status, fromDate: daysAgo(30), toDate: today(),    label: `${STATUS_MAP[status]} (2/2)` },
    ]),
    // 30일 상태 — 1회
    ...shortStatuses.map((status) => ({
      status, fromDate: daysAgo(30), toDate: today(), label: STATUS_MAP[status],
    })),
  ]

  // ── 진행률 카운터 (동시 실행 환경에서 단조 증가) ───────────
  let completed = 0
  const total = tasks.length

  const fns = tasks.map((t) => async (): Promise<any[]> => {
    const rows = await fetchListByStatus(call, '발주서', t.status, t.fromDate, t.toDate)
    completed++
    onProgress?.(`발주서 조회 중... ${completed}/${total} (${t.label})`)
    return rows
  })

  // ── 동시 실행 (rate limit 보호: FETCH_CONCURRENCY) ─────────
  const batched = await runWithConcurrency(fns, FETCH_CONCURRENCY)
  return batched.flat()
}

// ══════════════════════════════════════════════════════════════════
// 반품/취소 요청 조회 (출고중지요청 RU + 반품접수 UC)
//   - API: /v2/providers/openapi/apis/api/v6/vendors/{vendorId}/returnRequests
//   - 최대 31일 / 페이지당 50건 / nextToken 페이징
//   - 60일 2분할 × 2 상태 = 4 태스크, 동시성 FETCH_CONCURRENCY 준수
// ══════════════════════════════════════════════════════════════════

/** 반품/취소 요청 조회 상태 코드 */
export const RETURN_REQUEST_STATUS = {
  /** 출고중지요청 — 상품준비중 주문에 고객이 취소를 요청함 (판매자가 출고중지완료 처리해야 한다) */
  STOP_REQUESTED: 'RU',
  /** 반품접수 */
  RETURN_RECEIVED: 'UC',
} as const
export type ReturnRequestStatus = typeof RETURN_REQUEST_STATUS[keyof typeof RETURN_REQUEST_STATUS]

const RETURN_STATUSES: readonly ReturnRequestStatus[] = [
  RETURN_REQUEST_STATUS.STOP_REQUESTED,
  RETURN_REQUEST_STATUS.RETURN_RECEIVED,
]
const RETURN_STATUS_LABEL: Record<ReturnRequestStatus, string> = {
  RU: '출고중지요청',
  UC: '반품접수',
}

/**
 * 반품/취소 요청 원문 조회 — 상태마다 최근 60일
 * - 60일 기간을 2분할 (31일 제한 대응) — 두 구간이 경계일을 함께 포함하므로 접수번호로 중복을 지운다
 * - 동시성 FETCH_CONCURRENCY 준수, 실패하면 throw
 */
export async function fetchReturnRequestsWith(
  call: CoupangListCall,
  statuses: readonly ReturnRequestStatus[],
  onProgress?: (msg: string) => void,
): Promise<any[]> {
  type Task = { status: ReturnRequestStatus; fromDate: string; toDate: string; label: string }

  // 60일 2분할 × 상태 수
  const tasks: Task[] = statuses.flatMap((status) => [
    { status, fromDate: daysAgo(60), toDate: daysAgo(30), label: `${RETURN_STATUS_LABEL[status]} (1/2)` },
    { status, fromDate: daysAgo(30), toDate: today(),    label: `${RETURN_STATUS_LABEL[status]} (2/2)` },
  ])

  let completed = 0
  const total = tasks.length

  const fns = tasks.map((t) => async (): Promise<any[]> => {
    const rows = await fetchListByStatus(call, '반품요청', t.status, t.fromDate, t.toDate)
    completed++
    onProgress?.(`반품요청 조회 중... ${completed}/${total} (${t.label})`)
    return rows
  })

  const batched = await runWithConcurrency(fns, FETCH_CONCURRENCY)

  // ── 접수번호 중복 제거 (접수번호가 없는 항목은 그대로 둔다) ──
  const byReceipt = new Map<string, any>()
  const withoutReceipt: any[] = []
  for (const request of batched.flat()) {
    const receiptId = request?.receiptId
    if (receiptId === undefined || receiptId === null) withoutReceipt.push(request)
    else byReceipt.set(String(receiptId), request)
  }
  return [...byReceipt.values(), ...withoutReceipt]
}

/**
 * 전체 반품/취소 요청 조회 — 출고중지 대상 shipment_box_id Set 반환
 * - RU(출고중지요청) + UC(반품접수) 양쪽 조회
 */
export async function fetchAllReturnRequestsWith(
  call: CoupangListCall,
  onProgress?: (msg: string) => void,
): Promise<Set<string>> {
  const merged = await fetchReturnRequestsWith(call, RETURN_STATUSES, onProgress)

  // ── shipment_box_id 추출 (returnItems 배열 순회) ───────────
  const stopSet = new Set<string>()
  for (const item of merged) {
    const returnItems: any[] = item?.returnItems ?? []
    for (const ri of returnItems) {
      const sbid = ri?.shipmentBoxId
      if (sbid !== undefined && sbid !== null) {
        stopSet.add(String(sbid))
      }
    }
  }
  return stopSet
}

// ══════════════════════════════════════════════════════════════════
// API 응답 → DB 행 변환
// ══════════════════════════════════════════════════════════════════

/**
 * 발주서 상태 진행 순서 — 같은 묶음배송번호가 두 번 오면 더 진행된 상태를 남긴다.
 * (상태별로 따로·동시에 조회하므로 조회 도중 상태가 바뀐 박스는 두 상태 응답에 다 들어 있다)
 */
const ORDER_STATUS_RANK: Record<string, number> = {
  ACCEPT: 1,
  INSTRUCT: 2,
  DEPARTURE: 3,
  DELIVERING: 4,
  FINAL_DELIVERY: 5,
  NONE_TRACKING: 5,
}

/**
 * 발주서(박스) 중복 제거 — shipmentBoxId 당 1건.
 * 중복이 생기는 경우:
 *   · 60일 상태를 2구간(60~30일 전 · 30일 전~오늘)으로 나눠 조회하는데 두 구간이 경계일(30일 전)을 함께 포함한다
 *   · 조회 도중 상태가 바뀐 박스가 이전·다음 상태 응답에 모두 들어 있다
 * 그대로 저장하면 같은 키(user_id, shipment_box_id, vendor_item_id)가 한 upsert 배치에 두 번 들어가
 * "ON CONFLICT DO UPDATE command cannot affect row a second time" 으로 저장 전체가 실패한다.
 */
function dedupeOrdersheets(apiData: any[]): any[] {
  const byBox = new Map<string, any>()
  for (const order of apiData) {
    const boxId = String(order?.shipmentBoxId ?? '')
    if (!boxId) continue
    const prev = byBox.get(boxId)
    if (!prev || (ORDER_STATUS_RANK[order.status] ?? 0) > (ORDER_STATUS_RANK[prev.status] ?? 0)) {
      byBox.set(boxId, order)
    }
  }
  if (byBox.size < apiData.length) {
    console.log(`[mapOrderToRows] 중복 발주서 ${apiData.length - byBox.size}건 제거 (경계일·조회 중 상태 변경)`)
  }
  return Array.from(byBox.values())
}

/**
 * API 응답 data[] → PersonalOrderRow[] (orderItems 플랫화)
 * - 박스 단위 중복 제거 후 변환 (dedupeOrdersheets)
 * - 한 박스 안에 같은 옵션이 여러 줄이면 실제로 나뉜 주문 줄이므로 수량을 합쳐 1행으로 만든다
 *   (DB 키가 박스+옵션이라 2행으로 둘 수 없다)
 * @param releaseStopSet - 출고중지/반품접수 shipment_box_id 집합 (선택). true면 release_stop = true 로 설정.
 */
export function mapOrderToRows(
  apiData: any[],
  vendorId: string,
  userId: string,
  releaseStopSet?: Set<string>,
): PersonalOrderRow[] {
  const rows: PersonalOrderRow[] = []

  for (const order of dedupeOrdersheets(apiData)) {
    const orderItems = order.orderItems || []
    const shipmentBoxId = String(order.shipmentBoxId ?? '')
    const releaseStop = releaseStopSet?.has(shipmentBoxId) ?? false
    // 박스 안 같은 옵션 → 먼저 만든 행에 수량 합산
    const rowByOption = new Map<string, PersonalOrderRow>()
    for (const item of orderItems) {
      const optionId = String(item.vendorItemId ?? '')
      const same = rowByOption.get(optionId)
      if (same) {
        same.shipping_count += item.shippingCount ?? 0
        same.cancel_count += item.cancelCount ?? 0
        continue
      }
      const row: PersonalOrderRow = {
        user_id: userId,
        vendor_id: vendorId,
        shipment_box_id: shipmentBoxId,
        order_id: String(order.orderId ?? ''),
        status: order.status ?? '',
        seller_product_id: String(item.sellerProductId ?? ''),
        product_id: String(item.productId ?? ''),
        vendor_item_id: optionId,
        item_name: item.sellerProductName ?? '',
        option_name: item.sellerProductItemName ?? '',
        product_name: item.vendorItemName ?? '',
        shipping_count: item.shippingCount ?? 0,
        sales_price_units: item.salesPrice?.units ?? 0,
        order_price_units: item.orderPrice?.units ?? 0,
        delivery_company_name: order.deliveryCompanyName ?? '',
        invoice_number: order.invoiceNumber ?? '',
        estimated_shipping_date: item.estimatedShippingDate || null,
        planned_shipping_date: item.plannedShippingDate || null,
        in_transit_date_time: order.inTrasitDateTime || null,
        orderer_name: order.orderer?.name ?? '',
        receiver_name: order.receiver?.name ?? '',
        receiver_safe_number: order.receiver?.safeNumber ?? '',
        receiver_post_code: order.receiver?.postCode ?? '',
        receiver_address: [order.receiver?.addr1, order.receiver?.addr2].filter(Boolean).join(' '),
        ordered_at: order.orderedAt || null,
        paid_at: order.paidAt || null,
        delivered_date: order.deliveredDate || null,
        parcel_print_message: order.parcelPrintMessage ?? '',
        // 분리배송 표기(쿠팡 DeliveryList 'F열')는 두 API 필드로 결정 (값은 SPLIT_SHIPPING):
        //   splitShipping=true          → 'Y'          (실제 분리배송 처리)
        //   ableSplitShipping=false     → '분리배송불가'  (분리배송 불가 = 대개 단일상품)
        //   그 외                        → 'N'          (가능하나 미처리)
        // ※ 상품 개수 등으로 임의 계산하지 않고 API 값을 그대로 사용.
        split_shipping: order.splitShipping
          ? SPLIT_SHIPPING.IN_PROGRESS
          : (order.ableSplitShipping === false ? SPLIT_SHIPPING.UNAVAILABLE : SPLIT_SHIPPING.AVAILABLE),
        shipment_type: order.shipmentType ?? '',
        refer: order.refer ?? '',
        canceled: item.canceled ?? false,
        cancel_count: item.cancelCount ?? 0,
        external_vendor_sku_code: item.externalVendorSkuCode ?? '',
        barcode: '',   // 기본값 — 저장 단계에서 기존 행의 바코드로 대체됨
        note: '',
        release_stop: releaseStop,
      }
      rowByOption.set(optionId, row)
      rows.push(row)
    }
  }

  return rows
}

// ══════════════════════════════════════════════════════════════════
// 주문확인 (결제완료 → 상품준비중) — 묶음마다 결과를 돌려준다
//   서버 자동 주문이 쓴다. 쿠팡이 묶음별 결과(responseList)를 주지 않은 요청은
//   됐는지 알 수 없으므로 '확인 안 됨'으로 두고, 됐다고 치지 않는다
//   (다음 주문 업데이트가 쿠팡의 실제 상태를 가져온다).
// ══════════════════════════════════════════════════════════════════

export interface AcknowledgeOutcome {
  /** 쿠팡이 성공이라고 답한 묶음배송번호 */
  succeededIds: string[]
  /** 쿠팡이 거절한 묶음 — 사유와 함께 */
  failed: Array<{ shipmentBoxId: string; message: string }>
  /** 결과를 알 수 없는 묶음 (요청 실패 · 응답에 묶음별 결과 없음) */
  unknownIds: string[]
  /** 요청 단위 오류 문구 */
  errors: string[]
}

/** 결제완료 → 상품준비중 (50개씩) */
export async function acknowledgeOrdersWith(
  call: CoupangAcknowledgeCall,
  shipmentBoxIds: string[],
): Promise<AcknowledgeOutcome> {
  const outcome: AcknowledgeOutcome = { succeededIds: [], failed: [], unknownIds: [], errors: [] }

  for (let i = 0; i < shipmentBoxIds.length; i += ACKNOWLEDGE_BATCH_SIZE) {
    const batch = shipmentBoxIds.slice(i, i + ACKNOWLEDGE_BATCH_SIZE)
    const batchSet = new Set(batch)

    let body: any
    try {
      // 쿠팡 API 는 Number 타입을 요구한다
      body = await call(batch.map((id) => Number(id)))
    } catch (err: any) {
      outcome.errors.push(err?.message ?? '주문확인 요청 실패')
      outcome.unknownIds.push(...batch)
      continue
    }

    const responseList: any[] | undefined = body?.data?.responseList
    if (!Array.isArray(responseList)) {
      outcome.errors.push(`쿠팡 주문확인 응답에 묶음별 결과가 없습니다: ${body?.message ?? JSON.stringify(body ?? null).slice(0, 200)}`)
      outcome.unknownIds.push(...batch)
      continue
    }

    const answered = new Set<string>()
    for (const item of responseList) {
      const id = String(item?.shipmentBoxId ?? '')
      if (!batchSet.has(id) || answered.has(id)) continue
      answered.add(id)
      if (item.succeed === true) outcome.succeededIds.push(id)
      else outcome.failed.push({ shipmentBoxId: id, message: String(item?.resultMessage ?? item?.resultCode ?? '사유 없음') })
    }
    for (const id of batch) if (!answered.has(id)) outcome.unknownIds.push(id)
  }

  return outcome
}

/** 주문확인된 묶음의 status 를 INSTRUCT 로 — 실패하면 throw */
export async function markOrdersInstructWith(
  db: SupabaseClient,
  shipmentBoxIds: string[],
  userId: string,
): Promise<void> {
  for (let i = 0; i < shipmentBoxIds.length; i += SUPABASE_IN_DELETE_SIZE) {
    const batch = shipmentBoxIds.slice(i, i + SUPABASE_IN_DELETE_SIZE)
    const { error } = await db
      .from(ORDERS_TABLE)
      .update({ status: ORDER_STATUS.INSTRUCT })
      .eq('user_id', userId)
      .in('shipment_box_id', batch)
    if (error) throw new Error(`주문 상태 반영 실패: ${error.message}`)
  }
}

// ══════════════════════════════════════════════════════════════════
// Supabase — 저장 · 조회
// ══════════════════════════════════════════════════════════════════

export interface SavePersonalOrdersResult {
  success: boolean
  /** upsert 한 행 수 */
  count: number
  /** prune 으로 삭제한 행 수 */
  pruned: number
  /** prune 삭제 배치 실패 건수 (행 수 기준) */
  pruneErrors: number
  /** 안전장치에 걸려 중단됨 — 호출 측이 확인 후 forcePrune 으로 재호출 */
  needsPruneConfirm?: { toDelete: number; existing: number }
  error?: string
}

/**
 * 개인주문 동기화 — 이월(carry-forward) + Upsert + Prune (reconcile)
 *
 * 순서
 *   0. 기존 행 조회 (id, 키, barcode) — 이월과 prune 판정에 함께 사용
 *   1. prune 안전장치 — 삭제 대상이 과다하면 저장 전에 중단하고 확인 요청
 *   2. Upsert (onConflict = 유니크 제약 user_id, shipment_box_id, vendor_item_id)
 *      · payload 의 barcode · extra_ship_qty(추가발송) 는 기존 행 값으로 대체
 *        → [업데이트] 가 바코드 · 추가발송 기록을 지우지 않는다
 *      · id·pending_invoice_number 는 payload 에 없으므로 유지된다
 *   3. Prune — 이번에 안 온 기존 행만 삭제 (누적 없음)
 *      · 추가발송이 남은 행(extra_ship_qty > 0)은 더 보낼 물건이 있으므로 지우지 않는다.
 *        단, 같은 주문 · 옵션이 새 묶음배송번호로 왔으면(분리배송 등) 그 행으로 옮기고 옛 행은 지운다
 *
 * ⚠️ payload 에 id 를 넣지 않는 것이 핵심(넣으면 batch upsert 에서 null-id 위험).
 * ⚠️ 안전장치에 걸려 중단되면 DB 는 아무것도 바뀌지 않는다 (upsert 전 판정).
 */
export async function savePersonalOrdersWith(
  db: SupabaseClient,
  rows: PersonalOrderRow[],
  userId: string,
  opts: { forcePrune?: boolean } = {},
): Promise<SavePersonalOrdersResult> {
  // DB 의 vendor_item_id 는 nullable — null 을 '' 로 맞춰 API 행(String 변환)과 같은 키가 되게 한다
  const keyOf = (r: { shipment_box_id: string; vendor_item_id: string | null }) =>
    `${r.shipment_box_id}|${r.vendor_item_id ?? ''}`
  const fail = (error: string): SavePersonalOrdersResult =>
    ({ success: false, count: 0, pruned: 0, pruneErrors: 0, error })

  try {
    // ── 0. 기존 행 조회 (1000건 루프) ────────────────────────────
    const existingByKey = new Map<string, { id: string; barcode: string; orderId: string; extraShipQty: number }>()
    {
      let from = 0
      while (true) {
        const { data, error } = await db
          .from(ORDERS_TABLE)
          .select('id, shipment_box_id, vendor_item_id, barcode, order_id, extra_ship_qty')
          .eq('user_id', userId)
          .order('id', { ascending: true })
          .range(from, from + SUPABASE_PAGE_SIZE - 1)
        if (error) throw error
        if (!data || data.length === 0) break
        for (const r of data as any[]) {
          existingByKey.set(keyOf(r), {
            id: r.id,
            barcode: r.barcode ?? '',
            orderId: String(r.order_id ?? ''),
            extraShipQty: r.extra_ship_qty ?? 0,
          })
        }
        if (data.length < SUPABASE_PAGE_SIZE) break
        from += SUPABASE_PAGE_SIZE
      }
    }

    // ── 1. prune 대상 산출 + 안전장치 ───────────────────────────
    const newKeys = new Set<string>()
    for (const r of rows) newKeys.add(keyOf(r))

    // 추가발송이 남은 행은 지우지 않는다 — 같은 주문 · 옵션이 새 묶음배송번호로 왔을 때만
    // 그 행으로 수량을 옮기고(extraMovedTo) 옛 행을 지운다
    const newKeysByOrderOption = new Map<string, string[]>()
    for (const r of rows) {
      const orderOption = `${r.order_id}|${r.vendor_item_id ?? ''}`
      const list = newKeysByOrderOption.get(orderOption)
      if (list) list.push(keyOf(r))
      else newKeysByOrderOption.set(orderOption, [keyOf(r)])
    }
    const extraMovedTo = new Map<string, number>() // 새 행 키 → 옮겨 받은 추가발송 수량

    const idsToDelete: string[] = []
    for (const [key, ex] of existingByKey) {
      if (newKeys.has(key)) continue
      if (ex.extraShipQty > 0) {
        const vendorItemId = key.slice(key.indexOf('|') + 1)
        const successors = newKeysByOrderOption.get(`${ex.orderId}|${vendorItemId}`) ?? []
        // 옮길 곳이 정확히 한 행일 때만 옮긴다 (여러 행이면 어느 쪽인지 알 수 없어 옛 행을 남긴다)
        if (successors.length !== 1) continue
        extraMovedTo.set(successors[0], (extraMovedTo.get(successors[0]) ?? 0) + ex.extraShipQty)
      }
      idsToDelete.push(ex.id)
    }

    const guard = Math.max(PRUNE_GUARD_MIN, Math.floor(existingByKey.size * PRUNE_GUARD_RATIO))
    if (!opts.forcePrune && idsToDelete.length > guard) {
      return {
        ...fail('삭제 대상 과다 — 사용자 확인 필요'),
        needsPruneConfirm: { toDelete: idsToDelete.length, existing: existingByKey.size },
      }
    }

    // ── 2. Upsert — barcode 이월 (기존 값 || '') ─────────────────
    //   같은 키가 두 번 있으면 upsert 배치 전체가 실패한다
    //   ("ON CONFLICT DO UPDATE command cannot affect row a second time").
    //   mapOrderToRows 가 이미 중복을 없애지만, 마지막 방어로 키당 마지막 행만 남긴다.
    const now = new Date().toISOString()
    const uniqueByKey = new Map<string, PersonalOrderRow>()
    for (const r of rows) uniqueByKey.set(keyOf(r), r)
    if (uniqueByKey.size < rows.length) {
      console.warn(`[personalOrderCore] 같은 키 ${rows.length - uniqueByKey.size}건 제외 후 저장`)
    }
    //   extra_ship_qty 는 모든 행에 넣는다 — 한 배치의 행은 칼럼 구성이 같아야 하고,
    //   빠진 칼럼은 PostgREST 가 null 로 덮어 기존 추가발송 기록이 지워진다.
    const payload: PersonalOrderRow[] = Array.from(uniqueByKey.values()).map((r) => {
      const key = keyOf(r)
      const extraShipQty = (existingByKey.get(key)?.extraShipQty ?? 0) + (extraMovedTo.get(key) ?? 0)
      return {
        ...r,
        barcode: existingByKey.get(key)?.barcode || '',
        extra_ship_qty: extraShipQty > 0 ? extraShipQty : null,
        updated_at: now,
      }
    })

    let count = 0
    for (let i = 0; i < payload.length; i += SUPABASE_BATCH_SIZE) {
      const batch = payload.slice(i, i + SUPABASE_BATCH_SIZE)
      const { error } = await db
        .from(ORDERS_TABLE)
        .upsert(batch, { onConflict: 'user_id,shipment_box_id,vendor_item_id' })
      if (error) throw error
      count += batch.length
    }

    // ── 3. Prune (id 기준 삭제, 배치 실패는 건수로 보고) ─────────
    let pruned = 0
    let pruneErrors = 0
    for (let i = 0; i < idsToDelete.length; i += SUPABASE_IN_DELETE_SIZE) {
      const batch = idsToDelete.slice(i, i + SUPABASE_IN_DELETE_SIZE)
      const { error } = await db
        .from(ORDERS_TABLE)
        .delete()
        .eq('user_id', userId)
        .in('id', batch)
      if (error) {
        console.error('[personalOrderCore] prune 삭제 오류:', error.message)
        pruneErrors += batch.length
      } else {
        pruned += batch.length
      }
    }

    return { success: true, count, pruned, pruneErrors }
  } catch (err: any) {
    console.error('[personalOrderCore] 저장 실패:', err.message)
    return fail(err.message)
  }
}

/**
 * 계정의 개인주문 전체 조회 — 실패하면 throw.
 * (화면의 fetchPersonalOrders 는 실패해도 받은 데까지 돌려준다. 서버 자동 주문은
 *  일부만 읽은 목록으로 주문확인 · 장바구니를 만들면 안 되므로 이 함수를 쓴다.)
 */
export async function fetchPersonalOrdersStrictWith(
  db: SupabaseClient,
  userId: string,
): Promise<PersonalOrderRow[]> {
  const all: PersonalOrderRow[] = []
  for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
    const { data, error } = await db
      .from(ORDERS_TABLE)
      .select('*')
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) throw new Error(`개인주문 조회 실패: ${error.message}`)
    const rows = (data ?? []) as PersonalOrderRow[]
    all.push(...rows)
    if (rows.length < SUPABASE_PAGE_SIZE) break
  }
  return all
}
