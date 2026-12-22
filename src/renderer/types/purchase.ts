/* ================================================================
   사입관리 (PurchaseManagement) 타입 정의
   - si_rg_items 테이블 매핑 인터페이스
   - 쿠팡 로켓그로스 API 응답 인터페이스
   ================================================================ */

// ── si_rg_items 테이블 행 인터페이스 ──────────────────────────────
export interface RgItem {
  id?: string
  created_at?: string
  seller_product_id: string
  /** 노출상품 ID (상품 목록 API productId) — 승인 전 상품·예전 행은 null. 쿠팡 상품 링크용 */
  product_id?: string | null
  status_name: string | null
  seller_product_name: string | null
  sale_started_at: string | null
  display_product_name: string | null
  general_product_name: string | null
  option_name: string | null
  img_url: string | null
  seller_product_item_id: string | null
  vendor_item_id: string | null             // 쿠팡 vendorItemId → DB vendor_item_id
  barcode: string | null
  external_vendor_sku: string | null
  sale_price: number | null
  /** 앱에서 가격을 변경한 시각 (ISO). 쿠팡 윙에서 직접 바꾼 건은 기록되지 않는다.
   *  API 매핑(mapListItemToRgItems 등)에서는 채우지 않으므로 optional. */
  price_updated_at?: string | null
  input: number | null                     // 사용자 입력 수량
  in_qty: number | null                   // 출고 수량 (창고에서 내보낼 수량 — 화면 이름 '출고', DB 칼럼명은 in_qty 그대로)
  out_qty: number | null                  // 반출 수량
  order_qty: number | null                // 주문 수량 (주문 🔗 적용 시 영속화, net = 주문-취소-출고)
  cart_qty: number | null                 // 🛒 카트 수량 (선택 카트의 ft_cart_items.order_qty 합)
  // ── 비고 3종 (docs/sql/2026-12-22_outbound_boxes_and_notes.sql) ──
  //   📌 note = 사입요청 · 💌 order_note = 주문요청(장바구니 요청사항) · 🚀 ship_note = 출고요청(출고리스트)
  //   *_shared = 같은 등록상품의 모든 옵션에 같은 내용으로 들어 있다
  //   새 칼럼은 API 매핑(mapListItemToRgItems 등)이 채우지 않으므로 optional
  note: string | null                     // 📌 사입요청
  order_note?: string | null              // 💌 주문요청
  ship_note?: string | null               // 🚀 출고요청
  note_shared?: boolean
  order_note_shared?: boolean
  ship_note_shared?: boolean
  item_status: string | null              // 상품 상태 ('NOT_AVAILABLE'=비활성화, null/그외=활성)
  weight: number | null
  width: number | null
  length: number | null
  height: number | null
  user_id: string | null
}

/** si_rg_item_data.item_winner 값 — 아이템위너가 아님 (사입 화면의 빨간 점) */
export const NOT_ITEM_WINNER = '아이템위너 아님'

// ── si_rg_item_data 테이블 행 인터페이스 (재고 SKU 엑셀) ────────
export interface RgItemData {
  id?: string
  created_at?: string
  user_id: string
  item_id: number | null
  option_id: number | null
  sku_id: number | null
  item_name: string | null
  option_name: string | null
  offer_condition: string | null
  orderable_qty: number | null
  pending_inbounds: number | null
  item_winner: string | null
  recent_sales_7d: number | null          // numeric
  recent_sales_30d: number | null         // numeric
  recent_sales_qty_7d: number | null      // bigint
  recent_sales_qty_30d: number | null     // bigint
  recommended_inbound_qty: number | null  // bigint
  recommended_inbound_date: string | null
  days_of_cover: string | null
  monthly_storage_fee: number | null      // numeric
  sku_age_1_30d: number | null            // bigint
  sku_age_31_45d: number | null           // bigint
  sku_age_46_60d: number | null           // bigint
  sku_age_61_120d: number | null          // bigint
  sku_age_121_180d: number | null         // bigint
  sku_age_181_plus: number | null         // bigint
  customer_returns_30d: number | null     // integer
  season: string | null
  product_listing_date: string | null
}

// ── 사입관리로 넘어올 때 함께 받는 값 (react-router location.state) ──
//   상품 랭킹 카드처럼 다른 화면에서 "이 검색어로 열기"를 할 때 쓴다.
export interface PurchaseManagementLocationState {
  /** 화면이 열리자마자 적용할 상품검색어 */
  search?: string
}

// ── si_coupang_shipment_size 테이블 행 인터페이스 ───────────────────
export interface ShipmentSize {
  id?: string
  item_id: string                        // NOT NULL (xlsx A col)
  option_id: string | null               // B col — upsert 키 (유저별)
  sku_id: string | null                  // C col
  item_name: string | null               // D col
  option_name: string | null             // E col
  shipment_size_before: string | null    // F col
  shipment_size_after: string | null     // G col
  user_id: string | null                 // 로그인 유저
}

// ── 쿠팡 상품 목록 API 응답 (단일 상품) ───────────────────────────
export interface CoupangProductListItem {
  sellerProductId: number
  /** 노출상품 ID — 승인된 상품에만 값이 있다 (승인 전·반려는 null) */
  productId?: number | null
  sellerProductName: string
  statusName: string
  saleStartedAt: string
  items: {
    itemName: string
    rocketGrowthItemData?: {
      sellerProductItemId: number
      vendorItemId: number
    }
  }[]
}

// ── 쿠팡 상품 상세 API 응답 ───────────────────────────────────────
// 로켓그로스 상품은 ID가 직접 또는 rocketGrowthItemData 안에 위치할 수 있음
// 노출상품 ID(productId)는 이 응답에 없다 — 목록 API 에만 있어 si_rg_items.product_id 로 저장해 쓴다
export interface CoupangProductDetail {
  sellerProductId: number
  sellerProductName: string
  displayProductName: string
  generalProductName: string
  statusName: string
  saleStartedAt: string
  items: {
    sellerProductItemId?: number
    vendorItemId?: number
    itemName: string
    salePrice?: number
    barcode?: string | null
    externalVendorSku?: string | null
    rocketGrowthItemData?: {
      sellerProductItemId: number
      vendorItemId: number
      itemId?: number | null          // 아이템 ID (쿠팡 상품 링크 ?itemId= 용)
      barcode?: string | null
      externalVendorSku?: string | null
      priceData?: {
        originalPrice: number
        salePrice: number
        supplyPrice: number
      }
      skuInfo?: {
        weight: number | null
        width: number | null
        length: number | null
        height: number | null
      }
    }
    images?: {
      imageOrder: number
      imageType: string
      cdnPath: string
      vendorPath: string
    }[]
  }[]
}

// ── 사입관리 상품 상세 패널 탭 ──────────────────────────────────────
//   detail = 상품 상세 (쿠팡 상세 API) · orders = 주문상황 (주문 프로젝트 구매주문)
export type ProductDetailTab = 'detail' | 'orders'
