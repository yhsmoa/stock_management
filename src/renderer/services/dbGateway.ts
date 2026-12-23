/* ================================================================
   DB 게이트웨이 (브라우저 쪽)
   - 브라우저에는 Supabase 키가 없다. DB 요청은 이 서버의 /api/sb/* · /api/sb-order/* 로 보내고,
     서버(src/server/auth/dbGateway.js)가 로그인 쿠키를 확인한 뒤 비밀 키를 붙여 대신 보낸다.
   - supabase-js 는 주소만 서버로 바꿔 그대로 쓴다 (화면 · 서비스 코드의 조회 문법은 그대로).
   - 로그인이 풀렸으면(401 + X-Auth-Required) 저장된 로그인 정보를 지우고 로그인 화면으로 보낸다.
   ================================================================ */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// ── 경로 — 서버 PROXY_PREFIXES 와 같아야 한다 ─────────────────────
const MAIN_DB_PATH = '/api/sb'
const ORDER_DB_PATH = '/api/sb-order'

/** supabase-js 가 요구하는 키 자리 — 실제 키가 아니다 (서버가 버리고 진짜 키를 붙인다) */
const GATEWAY_PLACEHOLDER_KEY = 'gateway'

/** 서버가 "로그인 필요"를 알릴 때 붙이는 헤더 */
const AUTH_REQUIRED_HEADER = 'X-Auth-Required'
/** 로그인 화면 경로 · 저장 키 (App.tsx · Login.tsx 와 같아야 한다) */
export const LOGIN_PATH = '/login'
export const USER_STORAGE_KEY = 'user'

// ══════════════════════════════════════════════════════════════════
// 로그인 풀림 처리
// ══════════════════════════════════════════════════════════════════

/** 저장된 로그인 정보를 지우고 로그인 화면으로 — 이미 로그인 화면이면 이동하지 않는다 */
export function redirectToLogin(): void {
  try {
    localStorage.removeItem(USER_STORAGE_KEY)
  } catch {
    /* 저장소를 못 쓰는 환경은 무시 */
  }
  if (window.location.pathname !== LOGIN_PATH) window.location.assign(LOGIN_PATH)
}

/** 응답이 "로그인 필요"인지 */
export function isAuthRequired(response: Response): boolean {
  return response.status === 401 && response.headers.has(AUTH_REQUIRED_HEADER)
}

/**
 * 이 서버의 /api/* 로 보내는 fetch — 로그인이 풀렸으면 로그인 화면으로 보낸다.
 * supabase-js 의 fetch 로 넘기고, 화면에서 서버를 직접 부를 때도 쓴다.
 */
export const gatewayFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, { ...init, credentials: 'same-origin' })
  if (isAuthRequired(response)) redirectToLogin()
  return response
}

// ══════════════════════════════════════════════════════════════════
// supabase-js 클라이언트 생성
// ══════════════════════════════════════════════════════════════════

function createGatewayClient(path: string): SupabaseClient {
  return createClient(`${window.location.origin}${path}`, GATEWAY_PLACEHOLDER_KEY, {
    // Supabase Auth 는 쓰지 않는다 — 로그인은 이 서버의 쿠키 세션
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: gatewayFetch },
  })
}

/** 본 DB (si_* · label_* 등) */
export const createMainDbClient = (): SupabaseClient => createGatewayClient(MAIN_DB_PATH)
/** 주문 DB (ft_*) */
export const createOrderDbClient = (): SupabaseClient => createGatewayClient(ORDER_DB_PATH)
