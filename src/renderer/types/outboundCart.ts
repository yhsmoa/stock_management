/* ================================================================
   출고 카트 타입 — 사입관리 [처리] › 출고 · 출고리스트 · 모바일 출고리스트
   - 표 정의 · 규칙의 단일 기준: docs/sql/2026-12-22_si_outbound_carts.sql
   ================================================================ */

// ══════════════════════════════════════════════════════════════════
// DB 행 (칼럼 그대로)
// ══════════════════════════════════════════════════════════════════

/** OPEN = 차감 전 (재고 예약 중) · DONE = 재고 차감 완료 (더 바꿀 수 없음) */
export type OutboundCartStatus = 'OPEN' | 'DONE'

/** 줄 처리 상태 — null(대기)은 칼럼 쪽에서 `| null` 로 표시한다 */
export type OutboundPickStatus = 'FOUND' | 'SHORT' | 'NONE'

/** si_outbound_carts */
export interface OutboundCart {
  id: string
  created_at: string
  user_id: string
  cart_name: string
  status: OutboundCartStatus
  deducted_at: string | null
  deducted_by: string | null
}

/** si_outbound_cart_items — 한 줄 = 바코드 × 재고 위치 배정 1건 */
export interface OutboundCartItem {
  id: string
  created_at: string
  cart_id: string
  user_id: string
  line_seq: number
  barcode: string
  item_name: string | null
  option_name: string | null
  img_url: string | null
  vendor_item_id: string | null
  coupang_shipment_size: string | null
  /** 꺼낼 재고 위치 (앞뒤 공백 없음, 위치 없는 재고는 '') */
  location: string
  alloc_qty: number
  /** null = 대기 */
  pick_status: OutboundPickStatus | null
  picked_qty: number | null
  box_no: number | null
  memo: string | null
  picked_by: string | null
  picked_at: string | null
  deducted_qty: number | null
  deducted_at: string | null
}

/** 예약 · 차감 수량 계산에 필요한 칼럼만 */
export type OutboundQtyLine = Pick<OutboundCartItem, 'pick_status' | 'picked_qty' | 'alloc_qty'>

/** 재고 부족 판정에 필요한 칼럼만 */
export type OutboundStockCheckLine = OutboundQtyLine
  & Pick<OutboundCartItem, 'id' | 'line_seq' | 'barcode' | 'location' | 'deducted_at'>

/** 재고가 모자란 줄 하나 */
export interface OutboundStockShortage {
  /** 그 줄에서 뺄 수량 */
  neededQty: number
  /** 그 줄 차례에 남아 있는 재고 (같은 카트의 앞 줄이 쓴 만큼 뺀 값) */
  availableQty: number
}

/** 카트별 진행 요약 */
export interface OutboundCartProgress {
  /** 줄 수 */
  lineCount: number
  /** 처리한 줄 수 (pick_status 가 null 이 아님) */
  doneCount: number
  /** 배정 수량 합 */
  allocQty: number
}

// ══════════════════════════════════════════════════════════════════
// 배정 계획 (사입 화면 → 카트 저장 전)
// ══════════════════════════════════════════════════════════════════

/** 묶음에 들어온 사입 화면 행 (si_rg_items) */
export interface OutboundRequestSource {
  rgItemId: string
  qty: number
}

/** 출고 요청 — 바코드 하나 (같은 바코드의 사입 행을 합친 것) */
export interface OutboundRequest {
  barcode: string
  /** 출처 행 수량의 합 */
  qty: number
  sources: OutboundRequestSource[]
  // 이름 · 이미지 · 옵션 ID 는 묶음의 첫 행 것
  itemName: string | null
  optionName: string | null
  imgUrl: string | null
  vendorItemId: string | null
  coupangShipmentSize: string | null
}

/** 출고 카트에 담을 수 없어 뺀 사입 화면 행 */
export interface OutboundExcludedRow {
  rgItemId: string | null
  itemName: string | null
  optionName: string | null
  qty: number
  reason: string
}

/** 배정에 쓰는 재고 행 (si_stocks 의 일부) */
export interface OutboundStockInput {
  location: string | null
  barcode: string | null
  qty: number | null
}

/** 위치 하나의 배정 */
export interface OutboundAllocationLine {
  location: string
  /** 그 위치의 재고 (같은 위치 + 바코드 행이 여러 개면 합) */
  stockQty: number
  /** 차감 전 카트들이 이미 잡아 둔 수량 */
  reservedQty: number
  allocQty: number
}

/** 요청 하나의 배정 결과 */
export interface OutboundAllocation {
  request: OutboundRequest
  lines: OutboundAllocationLine[]
  allocated: number
  shortage: number
  /** 이 바코드의 재고 · 예약 합계 — 배정하지 못한 위치까지 포함 (부족한 이유 안내용) */
  totalStockQty: number
  totalReservedQty: number
}

export interface OutboundAllocationPlan {
  allocations: OutboundAllocation[]
  requestedQty: number
  allocatedQty: number
  shortageQty: number
}

// ══════════════════════════════════════════════════════════════════
// DB 함수에 보내는 모양 (이름은 SQL 과 같아야 한다)
// ══════════════════════════════════════════════════════════════════

/** si_outbound_cart_add 의 p_lines 한 줄 */
export interface OutboundCartLineInput {
  barcode: string
  location: string
  qty: number
  item_name: string | null
  option_name: string | null
  img_url: string | null
  vendor_item_id: string | null
  coupang_shipment_size: string | null
}

/** si_outbound_cart_add 의 p_rg_updates 한 줄 — 저장 뒤 그 행에 남길 출고 수량 */
export interface OutboundRgUpdate {
  id: string
  in_qty: number | null
}

export interface OutboundCartAddResult {
  cartId: string
  cartName: string
  lines: number
  qty: number
}

export interface OutboundCartDeductResult {
  /** 차감한 줄 수 (0개짜리 포함) */
  lines: number
  /** 뺀 수량 합 */
  qty: number
}
