/* ================================================================
   로그인 · 회원가입 · 세션 (서버 /api/auth/*)
   - 비밀번호 확인은 서버가 한다. 브라우저는 si_users 의 비밀번호를 읽지 않는다.
   - 로그인하면 서버가 HttpOnly 쿠키(세션)를 심는다 — 화면은 쿠키를 볼 수 없고,
     화면 표시 · 쿠팡 키 조달용 사용자 정보만 localStorage['user'] 에 둔다(비밀번호 제외).
   - 서버 구현: src/server/auth/dbGateway.js
   ================================================================ */

import type { AuthUser } from '../types/auth'
import { USER_STORAGE_KEY } from './dbGateway'

// ── 서버 응답 코드 (dbGateway.js 의 code 와 같아야 한다) ───────────
export type AuthErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'PENDING_APPROVAL'
  | 'TOO_MANY_ATTEMPTS'
  | 'DUPLICATE'
  | 'BAD_REQUEST'
  | 'NOT_CONFIGURED'
  | 'AUTH_REQUIRED'
  | 'UNKNOWN'

export interface AuthResult<T = undefined> {
  ok: boolean
  data?: T
  code?: AuthErrorCode
  message?: string
}

export interface RegisterInput {
  username: string
  password: string
  seller_id: string
  name: string
  phone_number: string
  email_address: string
}

const UNKNOWN_ERROR_MESSAGE = '서버에 연결하지 못했습니다. 잠시 뒤 다시 해 주세요.'

// ══════════════════════════════════════════════════════════════════
// 내부 헬퍼 — /api/auth/* 호출
// ══════════════════════════════════════════════════════════════════

interface AuthResponseBody {
  success?: boolean
  code?: AuthErrorCode
  message?: string
  user?: AuthUser
  matched?: boolean
}

async function callAuth(route: string, method: 'GET' | 'POST', body?: unknown): Promise<{ status: number; body: AuthResponseBody }> {
  try {
    const response = await fetch(`/api/auth/${route}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const parsed = (await response.json().catch(() => ({}))) as AuthResponseBody
    return { status: response.status, body: parsed }
  } catch (error) {
    console.error(`[authService] /api/auth/${route} 호출 실패:`, error)
    return { status: 0, body: { success: false, code: 'UNKNOWN', message: UNKNOWN_ERROR_MESSAGE } }
  }
}

function failure<T>(body: AuthResponseBody): AuthResult<T> {
  return { ok: false, code: body.code ?? 'UNKNOWN', message: body.message ?? UNKNOWN_ERROR_MESSAGE }
}

// ══════════════════════════════════════════════════════════════════
// 로그인 · 로그아웃 · 회원가입
// ══════════════════════════════════════════════════════════════════

/** 로그인 — 성공하면 세션 쿠키가 심기고 사용자 정보를 localStorage 에 둔다 */
export async function login(username: string, password: string): Promise<AuthResult<AuthUser>> {
  const { body } = await callAuth('login', 'POST', { username, password })
  if (!body.success || !body.user) return failure(body)
  localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(body.user))
  return { ok: true, data: body.user }
}

/** 로그아웃 — 서버 쿠키와 저장된 사용자 정보를 지운다 (서버 호출이 실패해도 화면 쪽은 지운다) */
export async function logout(): Promise<void> {
  await callAuth('logout', 'POST', {})
  localStorage.removeItem(USER_STORAGE_KEY)
}

/** 회원가입 — 승인 대기 상태로 추가된다 */
export async function register(input: RegisterInput): Promise<AuthResult> {
  const { body } = await callAuth('register', 'POST', input)
  return body.success ? { ok: true } : failure(body)
}

// ══════════════════════════════════════════════════════════════════
// 세션 확인 · 비밀번호 재확인
// ══════════════════════════════════════════════════════════════════

export type SessionState = 'valid' | 'invalid' | 'unreachable'

/**
 * 서버 세션이 살아 있고, 저장된 사용자와 같은 계정인지.
 * - invalid     : 세션 없음 · 만료 · 다른 계정 → 다시 로그인
 * - unreachable : 서버에 닿지 못함 (세션이 틀렸다고 단정하지 않는다)
 */
export async function checkSession(expectedUserId: string | undefined): Promise<SessionState> {
  const { status, body } = await callAuth('me', 'GET')
  if (status === 0) return 'unreachable'
  if (!body.success || !body.user?.id) return 'invalid'
  if (expectedUserId && body.user.id !== expectedUserId) return 'invalid'
  return 'valid'
}

/** 로그인한 계정의 비밀번호가 맞는지 (파괴적 작업 전 재확인) */
export async function verifyPassword(password: string): Promise<AuthResult<boolean>> {
  const { body } = await callAuth('verify-password', 'POST', { password })
  if (!body.success) return failure(body)
  return { ok: true, data: body.matched === true }
}
