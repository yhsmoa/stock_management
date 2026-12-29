/* ================================================================
   개인주문 (PersonalOrder) 서비스 — 화면 쪽
   - 쿠팡 프록시(/api/coupang/*)를 통한 발주서 · 반품요청 조회
   - Supabase coupang_personal_orders 테이블 CRUD
   - 조회 순서 · 응답 → 행 변환 · 저장(이월 + 정리) 규칙의 본체는 src/shared/personalOrderCore.ts
     (서버 자동 주문과 같이 쓴다). 이 파일은 그 본체에 화면의 쿠팡 프록시 · DB 연결을 넘긴다.
   ================================================================ */

import { supabase } from './supabase'
import type { AuthUser } from '../types/auth'
import {
  fetchAllOrdersheetsWith,
  fetchAllReturnRequestsWith,
  fetchReturnRequestsWith,
  savePersonalOrdersWith,
  type CoupangListCall,
  type PersonalOrderRow,
  type ReturnRequestStatus,
  type SavePersonalOrdersResult,
} from '../../shared/personalOrderCore'

// ── 본체의 값 · 타입을 그대로 내보낸다 (이 파일에서 가져다 쓰는 화면 코드가 많다) ──
export {
  STATUS_MAP,
  STATUS_REVERSE_MAP,
  SPLIT_SHIPPING,
  RETURN_REQUEST_STATUS,
  mapOrderToRows,
} from '../../shared/personalOrderCore'
export type {
  PersonalOrderRow,
  ReturnRequestStatus,
  SavePersonalOrdersResult,
} from '../../shared/personalOrderCore'

// ── 상수 ──────────────────────────────────────────────────────────
const SUPABASE_BATCH_SIZE = 500
const SUPABASE_PAGE_SIZE = 1000      // PostgREST 기본 반환 상한 — 조회 루프 단위
const SUPABASE_IN_DELETE_SIZE = 300  // .in() 삭제 청크 (URL 길이 보호)

// ══════════════════════════════════════════════════════════════════
// 쿠팡 인증 (purchaseService.ts와 동일 패턴)
// ══════════════════════════════════════════════════════════════════

function getCoupangCredentials() {
  const raw = localStorage.getItem('user')
  if (!raw) throw new Error('로그인 정보가 없습니다. 다시 로그인해 주세요.')

  const user: AuthUser = JSON.parse(raw)
  if (!user.coupang_access_key || !user.coupang_secret_key || !user.vendor_id) {
    throw new Error('쿠팡 API 키가 설정되지 않았습니다. 관리자에게 문의하세요.')
  }

  return {
    accessKey: user.coupang_access_key,
    secretKey: user.coupang_secret_key,
    vendorCode: user.vendor_id,
  }
}

/** 쿠팡 프록시 요청 헤더 (사용자별 키) — deliveryInstructService(송장 업로드)도 같이 쓴다 */
export function getCoupangHeaders(): Record<string, string> {
  const { accessKey, secretKey, vendorCode } = getCoupangCredentials()
  return {
    'X-Coupang-Access-Key': accessKey,
    'X-Coupang-Secret-Key': secretKey,
    'X-Vendor-Code': vendorCode,
  }
}

// ══════════════════════════════════════════════════════════════════
// 쿠팡 발주서 · 반품요청 조회 — 본체(personalOrderCore)에 이 서버의 쿠팡 프록시를 넘긴다
//   프록시가 Coupang 비JSON 응답을 status=500 + error 로 감싸 주므로 여기서는 JSON 응답이 보장된다.
//   재시도 · 응답 검증 · 기간 분할 · nextToken 페이징은 본체가 한다.
// ══════════════════════════════════════════════════════════════════

/** 프록시 목록 라우트 호출 → 쿠팡 응답 본문 (실패하면 throw) */
function proxyListCall(path: string, label: string): CoupangListCall {
  const headers = getCoupangHeaders()
  return async (params) => {
    const res = await fetch(`${path}?${new URLSearchParams(params).toString()}`, { headers })
    const text = await res.text()
    if (!text) {
      throw new Error(`프록시 응답 비어있음 (status=${res.status})`)
    }
    const json = JSON.parse(text)
    if (!json.success) {
      throw new Error(json.error || `${label} 조회 실패 (status=${res.status})`)
    }
    return json.data
  }
}

/** 전체 상태 발주서 조회 (상태별 기간 분할 — 본체 fetchAllOrdersheetsWith) */
export async function fetchAllOrdersheets(
  onProgress?: (msg: string) => void,
): Promise<any[]> {
  return fetchAllOrdersheetsWith(proxyListCall('/api/coupang/ordersheets', '발주서'), onProgress)
}

/** 반품/취소 요청 원문 조회 — 상태마다 최근 60일 (본체 fetchReturnRequestsWith) */
export async function fetchReturnRequests(
  statuses: readonly ReturnRequestStatus[],
  onProgress?: (msg: string) => void,
): Promise<any[]> {
  return fetchReturnRequestsWith(proxyListCall('/api/coupang/return-requests', '반품요청'), statuses, onProgress)
}

/** 전체 반품/취소 요청 조회 — 출고중지 대상 shipment_box_id Set (RU + UC) */
export async function fetchAllReturnRequests(
  onProgress?: (msg: string) => void,
): Promise<Set<string>> {
  return fetchAllReturnRequestsWith(proxyListCall('/api/coupang/return-requests', '반품요청'), onProgress)
}

// ══════════════════════════════════════════════════════════════════
// 주문확인 (결제완료 → 상품준비중)
// ══════════════════════════════════════════════════════════════════

const ACKNOWLEDGE_BATCH_SIZE = 50 // 쿠팡 API 최대 50개 제한

/** 결제완료 → 상품준비중 상태 변경 (50개씩 배치) */
export async function acknowledgeOrders(
  shipmentBoxIds: string[],
): Promise<{ success: number; failed: number; errors: string[] }> {
  const headers = getCoupangHeaders()
  let totalSuccess = 0
  let totalFailed = 0
  const errors: string[] = []

  // ── 50개씩 분할 호출 ──────────────────────────────────────────
  for (let i = 0; i < shipmentBoxIds.length; i += ACKNOWLEDGE_BATCH_SIZE) {
    const batch = shipmentBoxIds.slice(i, i + ACKNOWLEDGE_BATCH_SIZE)

    // shipmentBoxIds를 Number로 변환 (쿠팡 API는 Number 타입 요구)
    const numericIds = batch.map((id) => Number(id))

    const res = await fetch('/api/coupang/ordersheets-acknowledge', {
      method: 'PUT',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ shipmentBoxIds: numericIds }),
    })

    const json = await res.json()

    if (!json.success) {
      errors.push(json.error || '주문확인 API 호출 실패')
      totalFailed += batch.length
      continue
    }

    // ── 응답 파싱 (responseList) ─────────────────────────────────
    const responseData = json.data?.data
    if (responseData?.responseList) {
      for (const item of responseData.responseList) {
        if (item.succeed) {
          totalSuccess++
        } else {
          totalFailed++
          errors.push(`${item.shipmentBoxId}: ${item.resultMessage}`)
        }
      }
    } else {
      // responseList가 없으면 전체 성공으로 간주
      totalSuccess += batch.length
    }
  }

  return { success: totalSuccess, failed: totalFailed, errors }
}

/** Supabase에서 선택된 주문의 status를 INSTRUCT로 변경 */
export async function updateOrderStatusToInstruct(
  shipmentBoxIds: string[],
  userId: string,
): Promise<void> {
  const { error } = await supabase
    .from('coupang_personal_orders')
    .update({ status: 'INSTRUCT' })
    .eq('user_id', userId)
    .in('shipment_box_id', shipmentBoxIds)

  if (error) {
    console.error('[personalOrderService] 상태 업데이트 실패:', error.message)
  }
}

// ══════════════════════════════════════════════════════════════════
// Supabase CRUD
// ══════════════════════════════════════════════════════════════════

/**
 * 개인주문 동기화 — 이월(carry-forward) + Upsert + Prune.
 * 규칙 · 순서는 본체 savePersonalOrdersWith (src/shared/personalOrderCore.ts) 설명 참고.
 * 안전장치(needsPruneConfirm)에 걸리면 DB 는 바뀌지 않는다 — 확인받은 뒤 forcePrune 으로 다시 부른다.
 */
export async function savePersonalOrders(
  rows: PersonalOrderRow[],
  userId: string,
  opts: { forcePrune?: boolean } = {},
): Promise<SavePersonalOrdersResult> {
  return savePersonalOrdersWith(supabase, rows, userId, opts)
}

// ══════════════════════════════════════════════════════════════════
// 행 단위 반영 — 쿠팡에서 처리가 끝난 줄(묶음배송번호 + 옵션ID)의 값만 고친다
//   [배송준비](deliveryInstructService) · [출고중지](shipmentStopService)가 같이 쓴다.
//   화면(usePersonalOrder.applyRowPatches)과 DB 가 같은 patch 를 받는다.
//   다음 [주문 업데이트] 가 쿠팡 값으로 다시 덮으므로, 그때까지 화면·DB 를 맞춰 두는 용도다.
// ══════════════════════════════════════════════════════════════════

/** DB 반영(update) 동시 실행 수 — updatePendingInvoiceNumbers 와 같은 값 */
const ROW_PATCH_CONCURRENCY = 10

/** 행을 찾는 키(묶음배송번호 + 옵션ID)와 식별 칼럼은 patch 로 바꿀 수 없다 */
export type OrderRowPatchFields = Partial<Omit<
  PersonalOrderRow,
  'id' | 'user_id' | 'vendor_id' | 'shipment_box_id' | 'vendor_item_id' | 'order_id'
>>

/** 한 줄의 반영값 */
export interface OrderRowPatch {
  shipmentBoxId: string
  vendorItemId: string
  patch: OrderRowPatchFields
}

/**
 * 줄별 patch 를 coupang_personal_orders 에 반영한다 (선택한 줄만 — 키 지정 update 라 1000행 제한과 무관).
 * @param label 오류 로그 머리말 (예: '배송준비')
 * @returns 반영에 실패한 묶음배송번호 — 쿠팡에는 이미 처리됐으므로 [주문 업데이트] 로 맞춘다
 */
export async function saveOrderRowPatches(
  userId: string,
  rows: readonly OrderRowPatch[],
  label: string,
): Promise<{ failedBoxIds: string[] }> {
  const failed = new Set<string>()

  for (let i = 0; i < rows.length; i += ROW_PATCH_CONCURRENCY) {
    const chunk = rows.slice(i, i + ROW_PATCH_CONCURRENCY)
    const results = await Promise.all(
      chunk.map(async (row) => {
        const { error } = await supabase
          .from('coupang_personal_orders')
          .update(row.patch)
          .eq('user_id', userId)
          .eq('shipment_box_id', row.shipmentBoxId)
          .eq('vendor_item_id', row.vendorItemId)
        if (error) console.error(`[${label}] DB 반영 오류:`, row.shipmentBoxId, row.vendorItemId, error.message)
        return { boxId: row.shipmentBoxId, ok: !error }
      }),
    )
    for (const r of results) if (!r.ok) failed.add(r.boxId)
  }

  return { failedBoxIds: Array.from(failed) }
}

/** Supabase에서 전체 개인주문 데이터 조회 (user_id 기준, 페이지네이션) */
export async function fetchPersonalOrders(
  userId: string,
): Promise<PersonalOrderRow[]> {
  const allData: PersonalOrderRow[] = []
  const batchSize = 1000
  let from = 0
  let hasMore = true

  while (hasMore) {
    const { data, error } = await supabase
      .from('coupang_personal_orders')
      .select('*')
      .eq('user_id', userId)
      .order('ordered_at', { ascending: false })
      .range(from, from + batchSize - 1)

    if (error) {
      console.error('[personalOrderService] 조회 실패:', error.message)
      return allData
    }

    if (data && data.length > 0) {
      allData.push(...(data as PersonalOrderRow[]))
      from += batchSize
      if (data.length < batchSize) hasMore = false
    } else {
      hasMore = false
    }
  }

  return allData
}

// ══════════════════════════════════════════════════════════════════
// 사입관리 '개인' 열 — 바코드별 개인주문 출고 예정 수량
//   결제완료(ACCEPT)·상품준비중(INSTRUCT) 행의 shipping_count 를 바코드로 합산.
//   취소된 행(canceled)·출고중지 요청(release_stop) 행은 나갈 물량이 아니므로 제외.
//   바코드가 비어 있는 행(바코드 미연결)은 합산 대상이 아니다.
// ══════════════════════════════════════════════════════════════════

const PERSONAL_PENDING_STATUSES = ['ACCEPT', 'INSTRUCT'] as const

/** 바코드 → Σ shipping_count (결제완료·상품준비중, 취소·출고중지 제외) */
export async function fetchPersonalOrderQtyByBarcode(
  userId: string,
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (!userId) return map

  let from = 0
  while (true) {
    const { data, error } = await supabase
      .from('coupang_personal_orders')
      .select('barcode, shipping_count, canceled, release_stop')
      .eq('user_id', userId)
      .in('status', [...PERSONAL_PENDING_STATUSES])
      .neq('barcode', '')
      .not('barcode', 'is', null)
      .range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) throw error
    if (!data || data.length === 0) break

    for (const r of data as {
      barcode: string
      shipping_count: number | null
      canceled: boolean | null
      release_stop: boolean | null
    }[]) {
      if (r.canceled || r.release_stop) continue
      const qty = r.shipping_count ?? 0
      if (qty <= 0) continue
      map.set(r.barcode, (map.get(r.barcode) ?? 0) + qty)
    }

    if (data.length < SUPABASE_PAGE_SIZE) break
    from += SUPABASE_PAGE_SIZE
  }
  return map
}

// ══════════════════════════════════════════════════════════════════
// pending_invoice_number (이용자 등록 운송장번호) — coupang_personal_orders 컬럼
// - 송장 xlsx 업로드 시 order_id 기준으로 UPDATE
// - [업데이트] 삭제+재삽입 시 값이 사라지지 않도록 보존용 조회/재적용 제공
// ══════════════════════════════════════════════════════════════════

/** order_id → pending_invoice_number 일괄 UPDATE (동시성 제한) */
export async function updatePendingInvoiceNumbers(
  userId: string,
  map: Map<string, string>,
): Promise<{ success: number; errors: number }> {
  let success = 0
  let errors = 0
  const entries = Array.from(map.entries())
  const CONCURRENCY = 10

  for (let i = 0; i < entries.length; i += CONCURRENCY) {
    const chunk = entries.slice(i, i + CONCURRENCY)
    const results = await Promise.all(
      chunk.map(async ([orderId, invoiceNumber]) => {
        const { error } = await supabase
          .from('coupang_personal_orders')
          .update({ pending_invoice_number: invoiceNumber })
          .eq('user_id', userId)
          .eq('order_id', orderId)
        if (error) console.error('[pending 송장] update 오류:', orderId, error.message)
        return !error
      }),
    )
    for (const ok of results) ok ? success++ : errors++
  }

  return { success, errors }
}

// ══════════════════════════════════════════════════════════════════
// 송장 xlsx 운송장 번호 (si_personal_order_tracking)
// - 별도 테이블에 저장하여 [업데이트] 시 초기화 방지
// - order_id 기준 upsert → 중복 시 덮어쓰기
// ══════════════════════════════════════════════════════════════════

/** 운송장 번호 upsert (order_id 기준, 배치 500건) */
export async function upsertTrackingNumbers(
  rows: { user_id: string; order_id: string; invoice_number: string }[],
): Promise<{ success: number; errors: number }> {
  let success = 0
  let errors = 0

  for (let i = 0; i < rows.length; i += SUPABASE_BATCH_SIZE) {
    const batch = rows.slice(i, i + SUPABASE_BATCH_SIZE)
    const { error } = await supabase
      .from('si_personal_order_tracking')
      .upsert(batch, { onConflict: 'user_id,order_id' })

    if (error) {
      console.error('[송장 tracking] upsert 오류:', error)
      errors += batch.length
    } else {
      success += batch.length
    }
  }

  return { success, errors }
}

/** 운송장 번호 전체 조회 (order_id → invoice_number Map) — 페이지네이션 루프 */
export async function fetchTrackingNumbers(
  userId: string,
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const batchSize = 1000
  let from = 0

  while (true) {
    const { data, error } = await supabase
      .from('si_personal_order_tracking')
      .select('order_id, invoice_number')
      .eq('user_id', userId)
      .range(from, from + batchSize - 1)

    if (error) {
      console.error('[송장 tracking] 조회 오류:', error)
      break
    }
    if (!data || data.length === 0) break

    for (const row of data) {
      if (row.order_id && row.invoice_number) {
        map.set(row.order_id, row.invoice_number)
      }
    }

    if (data.length < batchSize) break
    from += batchSize
  }

  return map
}

/** 업데이트 후 정리: coupang_personal_orders에 없는 order_id 삭제 */
export async function cleanupStaleTracking(
  userId: string,
  validOrderIds: Set<string>,
): Promise<{ deleted: number }> {
  // STEP 1: 현재 tracking 전체 order_id 조회
  const allTrackingOrderIds: string[] = []
  const batchSize = 1000
  let from = 0

  while (true) {
    const { data, error } = await supabase
      .from('si_personal_order_tracking')
      .select('order_id')
      .eq('user_id', userId)
      .range(from, from + batchSize - 1)

    if (error) {
      console.error('[송장 tracking] 정리 조회 오류:', error)
      break
    }
    if (!data || data.length === 0) break

    for (const row of data) {
      if (row.order_id) allTrackingOrderIds.push(row.order_id)
    }

    if (data.length < batchSize) break
    from += batchSize
  }

  // STEP 2: validOrderIds에 없는 stale order_id 수집
  const staleIds = allTrackingOrderIds.filter((id) => !validOrderIds.has(id))
  if (staleIds.length === 0) return { deleted: 0 }

  // STEP 3: 배치 삭제 (Supabase .in() 최대 약 300건 권장)
  let deleted = 0
  const deleteBatch = 300

  for (let i = 0; i < staleIds.length; i += deleteBatch) {
    const batch = staleIds.slice(i, i + deleteBatch)
    const { error } = await supabase
      .from('si_personal_order_tracking')
      .delete()
      .eq('user_id', userId)
      .in('order_id', batch)

    if (error) {
      console.error('[송장 tracking] 정리 삭제 오류:', error)
    } else {
      deleted += batch.length
    }
  }

  return { deleted }
}

// ══════════════════════════════════════════════════════════════════
// 고객주문 비고(note) — coupang_personal_orders_details
//   - 컬럼명은 coupang_personal_orders 와 동일하게 order_id / vendor_item_id 사용
//   - 매칭 키: (order_id, vendor_item_id)
//   - 불러오기 때 주문 데이터는 초기화되지만, note 는 이 테이블에서 별도
//     fetch → Map join 으로 보존된다.
//   - 권장 스키마: UNIQUE(user_id, order_id, vendor_item_id) (upsert onConflict 용)
//   - 테이블 미생성 시에도 페이지 로드가 깨지지 않도록 fetch 는 방어적 처리.
// ══════════════════════════════════════════════════════════════════

/** 사용자 비고 전체 조회 → Map<`${order_id}|${vendor_item_id}`, note> (1000건 루프) */
export async function fetchOrderNotes(userId: string): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (!userId) return map

  try {
    let from = 0
    const SIZE = 1000
    while (true) {
      const { data, error } = await supabase
        .from('coupang_personal_orders_details')
        .select('order_id, vendor_item_id, note')
        .eq('user_id', userId)
        .range(from, from + SIZE - 1)
      if (error) {
        // 테이블 미생성 등 → 경고만 남기고 빈 Map 반환 (로드 비차단)
        console.warn('[fetchOrderNotes] 조회 실패(테이블 미생성?):', error.message)
        break
      }
      const rows = (data ?? []) as { order_id: string | null; vendor_item_id: string | null; note: string | null }[]
      for (const r of rows) {
        if (!r.order_id || !r.note) continue
        map.set(`${r.order_id}|${r.vendor_item_id ?? ''}`, r.note)
      }
      if (rows.length < SIZE) break
      from += SIZE
    }
  } catch (e) {
    console.warn('[fetchOrderNotes] 예외(테이블 미생성?):', e)
  }
  return map
}

/**
 * 업데이트 후 정리: 주문(coupang_personal_orders)이 더 이상 없는 order_id 의 비고 삭제
 * - 비고는 별도 표라 주문이 prune 돼도 남아 영구 누적된다 → 업데이트마다 정리
 * - 테이블 미생성 등 조회 실패 시 0건 처리 (업데이트 흐름 비차단)
 */
export async function cleanupStaleNotes(
  userId: string,
  validOrderIds: Set<string>,
): Promise<{ deleted: number; errors: number }> {
  if (!userId) return { deleted: 0, errors: 0 }

  // STEP 1: 비고 order_id 전체 조회 (1000건 루프, 중복 제거)
  const staleSet = new Set<string>()
  let from = 0
  while (true) {
    const { data, error } = await supabase
      .from('coupang_personal_orders_details')
      .select('order_id')
      .eq('user_id', userId)
      .range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) {
      console.warn('[cleanupStaleNotes] 조회 실패(테이블 미생성?):', error.message)
      return { deleted: 0, errors: 0 }
    }
    if (!data || data.length === 0) break
    for (const r of data as { order_id: string | null }[]) {
      if (r.order_id && !validOrderIds.has(r.order_id)) staleSet.add(r.order_id)
    }
    if (data.length < SUPABASE_PAGE_SIZE) break
    from += SUPABASE_PAGE_SIZE
  }
  if (staleSet.size === 0) return { deleted: 0, errors: 0 }

  // STEP 2: order_id 청크 삭제 (한 order_id 에 여러 옵션 행이 있을 수 있어 건수는 행 기준 아님)
  const staleIds = Array.from(staleSet)
  let deleted = 0
  let errors = 0
  for (let i = 0; i < staleIds.length; i += SUPABASE_IN_DELETE_SIZE) {
    const batch = staleIds.slice(i, i + SUPABASE_IN_DELETE_SIZE)
    const { error } = await supabase
      .from('coupang_personal_orders_details')
      .delete()
      .eq('user_id', userId)
      .in('order_id', batch)
    if (error) {
      console.error('[cleanupStaleNotes] 삭제 오류:', error.message)
      errors += batch.length
    } else {
      deleted += batch.length
    }
  }
  return { deleted, errors }
}

/** 비고 저장 (upsert) — note 빈 값이면 null 로 저장 */
export async function saveOrderNote(
  userId: string,
  orderId: string,
  vendorItemId: string,
  note: string,
): Promise<void> {
  const trimmed = note.trim()
  const { error } = await supabase
    .from('coupang_personal_orders_details')
    .upsert(
      {
        user_id: userId,
        order_id: orderId,
        vendor_item_id: vendorItemId,
        note: trimmed === '' ? null : trimmed,
      },
      { onConflict: 'user_id,order_id,vendor_item_id' },
    )
  if (error) {
    console.error('[saveOrderNote] 저장 실패:', error)
    throw error
  }
}
