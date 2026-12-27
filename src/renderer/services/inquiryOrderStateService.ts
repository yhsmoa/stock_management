/* ================================================================
   고객문의 — 주문의 '지금 상태' (inquiryOrderStateService)
   - AI 답변이 문의 글만 보고 답하지 않도록, 문의가 걸린 주문 줄의 상태를 모은다.
       · 고객 출고중지 요청(RU) — 고객이 쿠팡에서 먼저 취소를 누른 주문. 문의 글에 '취소'가 없어도
         답은 "취소 처리 도와드렸습니다" 다 (2026-12-28 사용자 기준 · customerInquiryGuide.md 0장)
       · 반품 접수(UC)           — 이미 반품이 접수된 주문 (회수 안내로 답한다)
       · 공급 진행 단계           — 주문 DB(ft_*)의 입고 · 포장 · 출고. 개인주문 '상태' 색 점과 같은 판정
   - 접수 건 조회는 개인주문 [출고중지] 와 같은 길을 쓴다:
       personalOrderService.fetchReturnRequests(최근 60일) → shipmentStopService.parseStopRequestReceipts
     (출고중지요청 · 반품접수 응답은 모양이 같아 같은 파서로 읽는다)
   - 조회에 실패하면 '모름(null)' 으로 남긴다 — 없다고 단정하지 않는다.
   ================================================================ */

import { fetchReturnRequests, RETURN_REQUEST_STATUS } from './personalOrderService'
import { parseStopRequestReceipts } from './shipmentStopService'
import type { FulfillmentAgg, FulfillmentStatus } from './orderFulfillmentService'

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 접수 건 종류 */
export type InquiryClaimKind = 'stop' | 'return'

/** 주문 줄에 걸린 접수 건 (같은 줄에 여러 건이면 수량을 합친다) */
export interface InquiryClaim {
  /** 쿠팡 접수번호 — WING 에서 찾거나 출고중지완료 처리에 쓴다 */
  receiptIds: string[]
  /** 접수된 수량 합 */
  quantity: number
}

/** 조회 한 번의 결과 — 키는 claimKey(주문번호, 옵션 ID) */
export interface InquiryClaimStates {
  stop: ReadonlyMap<string, InquiryClaim>
  return: ReadonlyMap<string, InquiryClaim>
  loadedAt: number
}

/**
 * 공급 진행 단계 (AI 에게 넘기는 값 — customerInquiryGuide.md 3장의 표와 같아야 한다)
 * 주문 DB 는 '공급처 주문 → 입고 → 포장 → 출고' 축만 본다. 쿠팡 배송상태와는 별개다.
 */
export type InquirySupplyStage =
  | 'NOT_ORDERED'   // 공급 주문 기록 없음 (국내 재고로 나가는 건일 수 있다)
  | 'IN_CART'       // 주문 준비 중 (카트)
  | 'WAITING'       // 주문됨 · 입고 전
  | 'ARRIVED'       // 입고 기록 있음 · 포장 전
  | 'PACKED'        // 포장 완료
  | 'SHIPPED'       // 출고 완료
  | 'CANCELED'      // 공급 주문 전량 취소
  | 'CHECK'         // 판단 불가 (중복 주문 · 세트 일부 취소)

/** 문의 한 건의 주문 상태 묶음 — true/false 는 확인된 값, null 은 모름 */
export interface InquiryOrderState {
  stopRequested: boolean | null
  returnRequested: boolean | null
  supplyStage: InquirySupplyStage | null
}

export const UNKNOWN_ORDER_STATE: InquiryOrderState = {
  stopRequested: null,
  returnRequested: null,
  supplyStage: null,
}

// ══════════════════════════════════════════════════════════════════
// 접수 건 (출고중지요청 · 반품접수)
// ══════════════════════════════════════════════════════════════════

/** 접수 건 키 — 주문번호 + 옵션 ID */
export function claimKey(orderId: string, vendorItemId: string): string {
  return `${orderId}|${vendorItemId}`
}

/** 접수 건 목록 → 주문 줄별 묶음 (순수 함수) */
function groupClaims(raw: readonly any[]): Map<string, InquiryClaim> {
  const map = new Map<string, InquiryClaim>()
  for (const receipt of parseStopRequestReceipts(raw)) {
    for (const item of receipt.items) {
      const key = claimKey(receipt.orderId, item.vendorItemId)
      const cur = map.get(key) ?? { receiptIds: [], quantity: 0 }
      if (!cur.receiptIds.includes(receipt.receiptId)) cur.receiptIds.push(receipt.receiptId)
      cur.quantity += item.cancelCount
      map.set(key, cur)
    }
  }
  return map
}

/**
 * 출고중지요청 + 반품접수 조회 (최근 60일) — 실패하면 throw.
 * 두 상태를 한 번에 받으면 어느 쪽인지 구분할 수 없어 따로 받는다(상태당 2회 호출).
 */
export async function fetchInquiryClaimStates(): Promise<InquiryClaimStates> {
  const [stopRaw, returnRaw] = await Promise.all([
    fetchReturnRequests([RETURN_REQUEST_STATUS.STOP_REQUESTED]),
    fetchReturnRequests([RETURN_REQUEST_STATUS.RETURN_RECEIVED]),
  ])
  return { stop: groupClaims(stopRaw), return: groupClaims(returnRaw), loadedAt: Date.now() }
}

/** 주문 줄에 걸린 접수 건 — 접수 건 조회 결과가 없으면(null) 모름 */
export function claimOf(
  states: InquiryClaimStates | null,
  kind: InquiryClaimKind,
  orderId: string,
  vendorItemId: string,
): InquiryClaim | null {
  if (!states || !orderId || !vendorItemId) return null
  return states[kind].get(claimKey(orderId, vendorItemId)) ?? null
}

// ══════════════════════════════════════════════════════════════════
// 공급 진행 단계 (순수 함수)
// ══════════════════════════════════════════════════════════════════

/**
 * 색 점 판정(deriveFulfillmentStatus) + 입고 수량 → 공급 진행 단계.
 * 색 점은 '미발송' 하나로 입고 전후를 가르지 않아서, 입고 기록이 있으면 ARRIVED 로 나눈다.
 */
export function deriveSupplyStage(status: FulfillmentStatus, agg: FulfillmentAgg | undefined): InquirySupplyStage {
  switch (status) {
    case 'none': return 'NOT_ORDERED'
    case 'cart': return 'IN_CART'
    case 'gray': return (agg?.arrival ?? 0) > 0 ? 'ARRIVED' : 'WAITING'
    case 'green': return 'PACKED'
    case 'shipped': return 'SHIPPED'
    case 'red': return 'CANCELED'
    case 'multi': return 'CHECK'
  }
}

// ══════════════════════════════════════════════════════════════════
// 묶음
// ══════════════════════════════════════════════════════════════════

/**
 * 문의 한 건의 주문 상태
 * @param states       접수 건 조회 결과 (null = 조회 실패 · 아직 안 받음)
 * @param orderId      주문번호 (없으면 전부 모름)
 * @param vendorItemId 주문 줄의 옵션 ID (문의의 옵션이 주문에 없으면 페이지가 고른 줄의 값)
 * @param supplyStage  공급 진행 단계 (null = 주문 DB 미연결 · 아직 안 받음)
 */
export function buildInquiryOrderState(
  states: InquiryClaimStates | null,
  orderId: string,
  vendorItemId: string,
  supplyStage: InquirySupplyStage | null,
): InquiryOrderState {
  if (!orderId) return UNKNOWN_ORDER_STATE
  const known = states !== null && vendorItemId !== ''
  return {
    stopRequested: known ? claimOf(states, 'stop', orderId, vendorItemId) !== null : null,
    returnRequested: known ? claimOf(states, 'return', orderId, vendorItemId) !== null : null,
    supplyStage,
  }
}
