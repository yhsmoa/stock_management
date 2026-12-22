/* ================================================================
   출고 카트 타입 — 사입관리 [처리] › 출고 · 출고리스트 · 모바일 출고리스트
   - 표 정의 · 규칙의 단일 기준: docs/sql/2026-12-22_si_outbound_carts.sql
     · 박스 · 출고요청은 docs/sql/2026-12-22_outbound_boxes_and_notes.sql
   ================================================================ */

// ══════════════════════════════════════════════════════════════════
// DB 행 (칼럼 그대로 — 줄의 boxes 만 si_outbound_cart_item_boxes 를 붙인 것)
// ══════════════════════════════════════════════════════════════════

/** OPEN = 차감 전 (재고 예약 중) · DONE = 재고 차감 완료 (고칠 수 없고 카트 삭제만 된다) */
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

/** si_outbound_cart_boxes — 카트의 박스 (1, 2, 3 … 빈 박스도 있을 수 있다) */
export interface OutboundCartBox {
  cart_id: string
  box_no: number
  created_at: string
}

/** 줄 하나가 박스 하나에 담긴 수량 (si_outbound_cart_item_boxes) */
export interface OutboundItemBox {
  box_no: number
  qty: number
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
  /** 🚀 출고요청 — 카트에 담을 때 사입 화면 값을 복사한 것 */
  ship_note: string | null
  /** 📝 창고 메모 — 모바일에서 적는다 */
  memo: string | null
  picked_by: string | null
  picked_at: string | null
  deducted_qty: number | null
  deducted_at: string | null
  /** 박스마다 담은 수량 (box_no 오름차순). 합 ≤ 찾은 수량 — 남는 만큼은 미배정 */
  boxes: OutboundItemBox[]
}

/** 박스 배분을 바꿀 줄 하나 (si_outbound_cart_boxes_set) */
export interface OutboundItemBoxesEntry {
  itemId: string
  /** 화면이 본 찾은 수량 — 그사이 달라졌으면 DB 가 거절한다 */
  expectedPickedQty: number
  /** 이 줄의 새 배분 전체 (적지 않은 박스에서는 빠진다) */
  boxes: OutboundItemBox[]
}

/** 예약 · 차감 수량 계산에 필요한 칼럼만 — 배정 수량뿐이다 (처리 상태는 수량을 바꾸지 않는다) */
export type OutboundQtyLine = Pick<OutboundCartItem, 'alloc_qty'>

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
  /** 🚀 출고요청 — 묶인 행들의 글이 다르면 ' / ' 로 잇는다 */
  shipNote: string | null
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
  ship_note: string | null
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
  /** 차감한 줄 수 */
  lines: number
  /** 뺀 수량 합 */
  qty: number
}
