/// <reference types="vite/client" />

/**
 * 렌더러(브라우저)에서 읽는 환경변수 타입.
 * VITE_ 로 시작하는 값은 빌드 결과(JS)에 그대로 들어가 누구나 볼 수 있다 — 키 · 비밀값은 절대 두지 않는다.
 * DB 키는 서버 환경변수(SUPABASE_SECRET_KEY 등)에만 있다 (src/server/auth/dbGateway.js).
 */
interface ImportMetaEnv {
  /** 주문 DB 주소 — 주문 DB 기능을 켤지 표시하는 용도 (비밀 아님) */
  readonly VITE_ORDER_SUPABASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
