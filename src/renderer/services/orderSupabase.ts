/* ================================================================
   주문 프로젝트 Supabase 클라이언트
   - purchase_agent 프로젝트와 동일한 DB 인스턴스에 접속
   - fulfillment 데이터(입고/포장/취소/출고) 조회 + 주문 전송(ft_carts · ft_cart_items)
   - 브라우저에는 키가 없다 — 요청은 이 서버(/api/sb-order)를 거친다 (services/dbGateway.ts)
   ================================================================ */

import { createOrderDbClient } from './dbGateway'

// ── 주문 DB 사용 여부 ─────────────────────────────────────────
//   주소(VITE_ORDER_SUPABASE_URL)는 비밀이 아니라 빌드에 들어가도 된다 — 화면이 주문 DB 기능을
//   켤지 미리 알기 위한 표시로만 쓴다. 키는 서버 환경변수(ORDER_SUPABASE_SECRET_KEY)에만 있고,
//   서버에 키가 없으면 요청이 503 으로 돌아온다.
export const isOrderSupabaseConfigured = Boolean(import.meta.env.VITE_ORDER_SUPABASE_URL)

if (!isOrderSupabaseConfigured) {
  console.warn('[orderSupabase] 주문 DB 환경변수가 설정되지 않아 비활성화됩니다.')
}

export const orderSupabase = createOrderDbClient()
