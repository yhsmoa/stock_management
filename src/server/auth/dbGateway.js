/* ================================================================
   로그인 · DB 게이트웨이 (CJS 코어 — 개발 dbGatewayProxy.ts · 운영 prodServer.js 공용)

   왜 필요한가
     브라우저 코드(JS)는 누구나 내려받을 수 있으므로 DB 키를 둘 수 없다.
     키는 서버 환경변수에만 있고, 브라우저는 로그인 쿠키로 이 서버를 거쳐서만 DB 에 닿는다.

   하는 일 (connect 미들웨어 하나 — Express · Vite 양쪽에 그대로 붙는다)
     POST /api/auth/login            { username, password } → 세션 쿠키 + 사용자 행(비밀번호 제외)
     POST /api/auth/register         회원가입 (승인 대기 상태로 추가)
     POST /api/auth/logout           세션 쿠키 삭제
     GET  /api/auth/me               세션 확인 → { id, username }
     POST /api/auth/verify-password  { password } → 로그인한 계정의 비밀번호 재확인
     ALL  /api/sb/*                  → 본 DB(Supabase) rest/v1 · storage/v1 중계
     ALL  /api/sb-order/*            → 주문 DB(Supabase) rest/v1 · storage/v1 중계
     그 밖의 /api/*                  로그인 확인만 하고 다음 미들웨어(쿠팡 · QZ · AI)로 넘긴다

   환경변수 (서버 전용 — VITE_ 접두어를 붙이지 않는다)
     SESSION_SECRET             세션 쿠키 서명용 (32자 이상)
     SUPABASE_URL               본 DB 주소 (없으면 VITE_SUPABASE_URL)
     SUPABASE_SECRET_KEY        본 DB 비밀 키 (sb_secret_…)
     ORDER_SUPABASE_URL         주문 DB 주소 (없으면 VITE_ORDER_SUPABASE_URL)
     ORDER_SUPABASE_SECRET_KEY  주문 DB 비밀 키 (없으면 주문 DB 기능만 꺼진다)

   범위 (1단계)
     로그인한 사람만 DB 에 닿게 한다. 로그인한 계정끼리의 행 단위 격리는 아직 화면 코드의
     user_id 조건에 의존한다 — si_users 만 서버가 "자기 행 · 비밀번호 제외"로 강제한다.
   ================================================================ */

const crypto = require('node:crypto')
const { Readable } = require('node:stream')

// ══════════════════════════════════════════════════════════════════
// 설정
// ══════════════════════════════════════════════════════════════════

const SESSION_COOKIE = 'si_session'
/** 세션 유지 기간 — 지나면 다시 로그인 */
const SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60
/** 서명 비밀값 최소 길이 — 짧으면 서버가 로그인을 받지 않는다 */
const SESSION_SECRET_MIN_LEN = 32

/** 로그인 · 회원가입 요청 본문 상한 */
const AUTH_BODY_LIMIT_BYTES = 10 * 1024
/** DB 중계 요청 본문 상한 — 가장 큰 요청은 500행 upsert · 송장 PDF 1장 */
const PROXY_BODY_LIMIT_BYTES = 30 * 1024 * 1024
/** DB 응답 대기 상한 — Supabase statement timeout 보다 길게 */
const PROXY_TIMEOUT_MS = 120 * 1000

/** 같은 IP 의 로그인 · 가입 · 비밀번호 확인 실패 허용 횟수 / 기간 */
const AUTH_FAIL_LIMIT = 10
const AUTH_FAIL_WINDOW_MS = 10 * 60 * 1000

/** 회원가입 입력 길이 상한 */
const REGISTER_FIELD_MAX_LEN = 100
const REGISTER_PASSWORD_MIN_LEN = 6

const AUTH_PREFIX = '/api/auth/'
const API_PREFIX = '/api/'
/** 중계 경로 → 대상 DB */
const PROXY_PREFIXES = [
  { prefix: '/api/sb-order/', target: 'order' },
  { prefix: '/api/sb/', target: 'main' },
]
/** 중계를 허용하는 Supabase 하위 경로 (auth · realtime · functions 는 쓰지 않으므로 막는다) */
const PROXY_ALLOWED_SUBPATHS = ['rest/v1/', 'storage/v1/']

/**
 * 중계 범위 — 대상 DB 마다 "화면이 실제로 쓰는 것" 만 통과시킨다.
 *   서버는 DB 의 secret 키로 요청을 대신 보내므로, 여기서 거르지 않으면 로그인한 계정 하나가
 *   그 DB 의 모든 표 · 보관함을 읽고 쓸 수 있다.
 *
 *   · order(주문 DB): 화면이 쓰는 표만 (ORDER_ALLOWED_TABLES). 함수(rpc) · 보관함(storage)은 쓰지 않으므로 전부 막는다.
 *     이 DB 에는 다른 사이트의 계정 · 직원 정보가 같이 있다 — 표를 새로 쓰게 되면 목록에 추가한다
 *     (화면의 orderSupabase.from('…') 와 같아야 한다).
 *   · main(본 DB): 다른 사이트의 로그인 표(MAIN_DENIED_TABLES)는 막는다. 보관함은 MAIN_ALLOWED_BUCKETS 만.
 *
 *   표 · 함수 이름은 영문 · 숫자 · 밑줄만 받는다 (REST_PATH_PATTERN). '%73' 처럼 글자를 인코딩해
 *   아래 검사를 비켜 가는 주소는 여기서 걸러진다 — DB 는 인코딩을 풀어서 읽기 때문이다.
 */
const REST_PATH_PATTERN = /^rest\/v1\/(rpc\/)?([A-Za-z0-9_]+)$/
const ORDER_ALLOWED_TABLES = new Set([
  'ft_cancel_details', 'ft_cart_items', 'ft_carts',
  'ft_fulfillment_inbounds', 'ft_fulfillment_outbounds',
  'ft_order_items', 'ft_shipment_details', 'ft_shipments',
])
const MAIN_DENIED_TABLES = new Set(['rk_users', 'rk_sessions'])
const MAIN_ALLOWED_BUCKETS = new Set(['personal-order-invoices'])
/** storage/v1/object/[동작/]<보관함>/… — 보관함 이름 앞에 올 수 있는 동작 */
const STORAGE_OBJECT_VERBS = new Set(['list', 'sign', 'public', 'authenticated', 'info'])

/** 브라우저 → DB 로 넘기는 요청 헤더 */
const FORWARD_REQUEST_HEADERS = [
  'accept', 'content-type', 'prefer', 'range', 'range-unit',
  'accept-profile', 'content-profile', 'x-upsert', 'cache-control',
  'x-client-info', 'if-none-match',
]
/** DB → 브라우저로 돌려주는 응답 헤더 */
const FORWARD_RESPONSE_HEADERS = [
  'content-type', 'content-range', 'preference-applied', 'location',
  'content-location', 'content-disposition', 'cache-control', 'etag', 'last-modified',
]

/** si_users 는 화면에서 자기 행 조회만 한다 — 그 밖의 접근은 서버 라우트(/api/auth/*)로만 */
const USERS_TABLE_PATH = 'rest/v1/si_users'
/** 전체 칸(*)과 비밀번호는 어떤 표기(별칭 · 형변환 · 따옴표)로도 읽지 못한다 */
const USERS_FORBIDDEN_SELECT = /\*|password/i
/** 다른 표를 읽으면서 si_users 를 끼워 넣는 것(embed)도 막는다 */
const USERS_EMBED_PATTERN = /si_users/i

/** 환경변수 묶음 → 게이트웨이 설정 */
function readGatewayConfig(env) {
  const trim = (v) => (typeof v === 'string' ? v.trim() : '')
  const stripSlash = (v) => trim(v).replace(/\/+$/, '')
  return {
    sessionSecret: trim(env.SESSION_SECRET),
    main: {
      url: stripSlash(env.SUPABASE_URL || env.VITE_SUPABASE_URL),
      key: trim(env.SUPABASE_SECRET_KEY),
    },
    order: {
      url: stripSlash(env.ORDER_SUPABASE_URL || env.VITE_ORDER_SUPABASE_URL),
      key: trim(env.ORDER_SUPABASE_SECRET_KEY),
    },
  }
}

// ══════════════════════════════════════════════════════════════════
// 공통 헬퍼 — 응답 · 본문 · 쿠키
// ══════════════════════════════════════════════════════════════════

function sendJson(res, status, body, extraHeaders) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
  }
  res.end(JSON.stringify(body))
}

/** 로그인이 필요하다는 응답 — 화면(gatewayFetch)이 이 헤더를 보고 로그인 화면으로 보낸다 */
function sendAuthRequired(res) {
  sendJson(res, 401, { success: false, code: 'AUTH_REQUIRED', message: '로그인이 필요합니다.' }, { 'X-Auth-Required': '1' })
}

/** 요청 본문을 상한까지 읽는다 — 넘으면 null */
function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let over = false
    req.on('data', (chunk) => {
      if (over) return
      size += chunk.length
      if (size > limitBytes) {
        over = true
        chunks.length = 0
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJsonBody(req) {
  const buf = await readBody(req, AUTH_BODY_LIMIT_BYTES)
  if (buf === null) return null
  if (buf.length === 0) return {}
  try {
    const parsed = JSON.parse(buf.toString('utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function parseCookies(header) {
  const out = {}
  if (!header) return out
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const name = part.slice(0, idx).trim()
    if (!name) continue
    try {
      out[name] = decodeURIComponent(part.slice(idx + 1).trim())
    } catch {
      /* 깨진 쿠키 값은 무시 */
    }
  }
  return out
}

/** Railway 등 프록시 뒤에서도 https 여부를 맞게 본다 */
function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
  if (proto) return proto === 'https'
  return Boolean(req.socket && req.socket.encrypted)
}

/**
 * 접속한 쪽의 주소 — 실패 횟수 제한의 기준.
 *   운영(Railway)은 x-real-ip 에 실제 접속 주소를 넣어 준다. x-forwarded-for 는 보내는 쪽이
 *   지어낸 값이 앞에 붙을 수 있어 기준으로 쓰지 않는다 (지어낸 값으로 제한을 비켜 가지 못하게).
 *   x-real-ip 가 없는 환경(로컬 개발)에서만 소켓 주소를 쓴다.
 */
function clientIp(req) {
  const realIp = String(req.headers['x-real-ip'] || '').trim()
  if (realIp) return realIp
  // x-real-ip 가 없으면 x-forwarded-for 의 마지막 값 — 프록시가 직접 붙인 쪽 (앞쪽은 보내는 쪽이 채울 수 있다)
  const hops = String(req.headers['x-forwarded-for'] || '').split(',').map((hop) => hop.trim()).filter(Boolean)
  return hops[hops.length - 1] || (req.socket && req.socket.remoteAddress) || 'unknown'
}

/** 중계 경로가 허용 범위 안인지 — 아니면 false (판정 기준은 위 "중계 범위" 주석) */
function isProxyPathAllowed(target, subPath) {
  if (subPath.startsWith('rest/v1/')) {
    const matched = REST_PATH_PATTERN.exec(subPath)
    if (!matched) return false
    const isRpc = Boolean(matched[1])
    const name = matched[2]
    if (target === 'order') return !isRpc && ORDER_ALLOWED_TABLES.has(name)
    return isRpc || !MAIN_DENIED_TABLES.has(name)
  }
  if (subPath.startsWith('storage/v1/')) {
    if (target !== 'main') return false
    const parts = subPath.split('/')
    if (parts[2] !== 'object') return false
    const bucket = STORAGE_OBJECT_VERBS.has(parts[3]) ? parts[4] : parts[3]
    return MAIN_ALLOWED_BUCKETS.has(bucket)
  }
  return false
}

/**
 * 다른 사이트가 사용자의 쿠키로 요청을 보내는 것(CSRF)을 막는다.
 * 브라우저는 값을 바꾸는 요청에 Origin 을 붙인다 — 있으면 이 서버 주소와 같아야 한다.
 */
function isSameOrigin(req) {
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

// ══════════════════════════════════════════════════════════════════
// 세션 토큰 — "<payload(base64url)>.<HMAC-SHA256(base64url)>"
//   서버에 저장하지 않는다(무상태). 만료 전 강제 로그아웃이 필요하면 SESSION_SECRET 을 바꾼다.
// ══════════════════════════════════════════════════════════════════

function signPayload(payloadB64, secret) {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url')
}

function createSessionToken(user, secret) {
  const payload = {
    uid: user.id,
    un: user.username,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SEC,
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${payloadB64}.${signPayload(payloadB64, secret)}`
}

/** 서명 · 만료를 확인하고 { uid, un } 을 돌려준다. 아니면 null */
function verifySessionToken(token, secret) {
  if (typeof token !== 'string' || !token) return null
  const idx = token.indexOf('.')
  if (idx <= 0) return null
  const payloadB64 = token.slice(0, idx)
  const given = Buffer.from(token.slice(idx + 1))
  const expected = Buffer.from(signPayload(payloadB64, secret))
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
    if (!payload || typeof payload.uid !== 'string' || !payload.uid) return null
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null
    return { uid: payload.uid, un: typeof payload.un === 'string' ? payload.un : '' }
  } catch {
    return null
  }
}

function sessionCookie(value, maxAgeSec, secure) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ]
  if (secure) parts.push('Secure')
  return parts.join('; ')
}

// ══════════════════════════════════════════════════════════════════
// 실패 횟수 제한 (IP 별, 메모리) — 비밀번호 대입을 늦춘다
// ══════════════════════════════════════════════════════════════════

function createFailLimiter() {
  const fails = new Map()   // ip → { count, resetAt }

  const current = (ip) => {
    const entry = fails.get(ip)
    if (!entry) return null
    if (entry.resetAt <= Date.now()) {
      fails.delete(ip)
      return null
    }
    return entry
  }

  return {
    isBlocked(ip) {
      const entry = current(ip)
      return Boolean(entry && entry.count >= AUTH_FAIL_LIMIT)
    },
    recordFail(ip) {
      const entry = current(ip)
      if (entry) entry.count += 1
      else fails.set(ip, { count: 1, resetAt: Date.now() + AUTH_FAIL_WINDOW_MS })
      // 오래된 항목 정리 (메모리가 계속 늘지 않게)
      if (fails.size > 10000) {
        const now = Date.now()
        for (const [key, value] of fails) if (value.resetAt <= now) fails.delete(key)
      }
    },
    clear(ip) {
      fails.delete(ip)
    },
  }
}

// ══════════════════════════════════════════════════════════════════
// Supabase REST 호출 (서버 → DB, 비밀 키)
// ══════════════════════════════════════════════════════════════════

function dbHeaders(key, extra) {
  return { apikey: key, Authorization: `Bearer ${key}`, ...(extra || {}) }
}

/** rest/v1 호출 → { ok, status, data } (data 는 JSON 또는 null) */
async function dbRest(db, method, pathAndQuery, body, extraHeaders) {
  const headers = dbHeaders(db.key, extraHeaders)
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${db.url}/rest/v1/${pathAndQuery}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
  })
  const text = await response.text()
  let data = null
  if (text) {
    try { data = JSON.parse(text) } catch { data = null }
  }
  return { ok: response.ok, status: response.status, data }
}

const eq = (value) => `eq.${encodeURIComponent(value)}`

/** 브라우저로 내려보내는 사용자 행 — 비밀번호는 뺀다 */
function publicUser(row) {
  const { password: _password, ...rest } = row
  return rest
}

// ══════════════════════════════════════════════════════════════════
// 게이트웨이 본체
// ══════════════════════════════════════════════════════════════════

function createDbGateway(config, log) {
  const logger = log || console
  const limiter = createFailLimiter()

  const sessionReady = config.sessionSecret.length >= SESSION_SECRET_MIN_LEN
  const mainReady = Boolean(config.main.url && config.main.key)
  const orderReady = Boolean(config.order.url && config.order.key)

  if (!sessionReady) logger.error(`[db-gateway] SESSION_SECRET 이 없거나 ${SESSION_SECRET_MIN_LEN}자보다 짧아 로그인을 받지 않습니다.`)
  if (!mainReady) logger.error('[db-gateway] SUPABASE_URL / SUPABASE_SECRET_KEY 가 없어 DB 에 연결할 수 없습니다.')
  if (!orderReady) logger.warn('[db-gateway] ORDER_SUPABASE_URL / ORDER_SUPABASE_SECRET_KEY 가 없어 주문 DB 기능이 꺼집니다.')

  /** 요청의 세션 — 없거나 틀리면 null */
  function sessionOf(req) {
    if (!sessionReady) return null
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE]
    return verifySessionToken(token, config.sessionSecret)
  }

  // ── POST /api/auth/login ────────────────────────────────────────
  async function handleLogin(req, res) {
    const ip = clientIp(req)
    if (limiter.isBlocked(ip)) {
      return sendJson(res, 429, { success: false, code: 'TOO_MANY_ATTEMPTS', message: '시도가 너무 많습니다. 잠시 뒤 다시 해 주세요.' })
    }
    const body = await readJsonBody(req)
    const username = body && typeof body.username === 'string' ? body.username : ''
    const password = body && typeof body.password === 'string' ? body.password : ''
    if (!username || !password) {
      return sendJson(res, 400, { success: false, code: 'BAD_REQUEST', message: '아이디와 비밀번호를 입력해 주세요.' })
    }

    // si_users 는 계정당 1행 (1000행 한계와 무관한 단건 조회)
    const result = await dbRest(config.main, 'GET', `si_users?select=*&username=${eq(username)}&password=${eq(password)}&limit=1`)
    if (!result.ok) {
      logger.error('[db-gateway] 로그인 조회 실패:', result.status)
      return sendJson(res, 502, { success: false, code: 'DB_ERROR', message: '로그인 중 오류가 발생했습니다.' })
    }
    const row = Array.isArray(result.data) ? result.data[0] : null
    if (!row) {
      limiter.recordFail(ip)
      return sendJson(res, 401, { success: false, code: 'INVALID_CREDENTIALS', message: '아이디 또는 비밀번호가 올바르지 않습니다.' })
    }
    if (row.account_approval !== 'true') {
      return sendJson(res, 403, { success: false, code: 'PENDING_APPROVAL', message: '관리자의 승인을 기다리고 있습니다.' })
    }

    limiter.clear(ip)
    res.setHeader('Set-Cookie', sessionCookie(createSessionToken(row, config.sessionSecret), SESSION_MAX_AGE_SEC, isSecureRequest(req)))
    sendJson(res, 200, { success: true, user: publicUser(row) })
  }

  // ── POST /api/auth/register ─────────────────────────────────────
  async function handleRegister(req, res) {
    const ip = clientIp(req)
    if (limiter.isBlocked(ip)) {
      return sendJson(res, 429, { success: false, code: 'TOO_MANY_ATTEMPTS', message: '시도가 너무 많습니다. 잠시 뒤 다시 해 주세요.' })
    }
    const body = await readJsonBody(req)
    const fields = ['username', 'password', 'seller_id', 'name', 'phone_number', 'email_address']
    const values = {}
    for (const field of fields) {
      const value = body && typeof body[field] === 'string' ? body[field].trim() : ''
      if (!value || value.length > REGISTER_FIELD_MAX_LEN) {
        return sendJson(res, 400, { success: false, code: 'BAD_REQUEST', message: '입력값을 확인해 주세요.' })
      }
      values[field] = value
    }
    if (values.password.length < REGISTER_PASSWORD_MIN_LEN) {
      return sendJson(res, 400, { success: false, code: 'BAD_REQUEST', message: `비밀번호는 ${REGISTER_PASSWORD_MIN_LEN}자 이상이어야 합니다.` })
    }
    // 가입 요청도 횟수에 넣는다 (승인 대기 행을 무한히 만드는 것을 막는다)
    limiter.recordFail(ip)

    // 다음 index — 지금 가장 큰 값 + 1
    const maxResult = await dbRest(config.main, 'GET', 'si_users?select=index&order=index.desc.nullslast&limit=1')
    if (!maxResult.ok) {
      logger.error('[db-gateway] 가입 index 조회 실패:', maxResult.status)
      return sendJson(res, 502, { success: false, code: 'DB_ERROR', message: '회원가입 중 오류가 발생했습니다.' })
    }
    const maxIndex = Array.isArray(maxResult.data) && maxResult.data[0] ? Number(maxResult.data[0].index) || 0 : 0

    const insert = await dbRest(config.main, 'POST', 'si_users', [{
      id: crypto.randomUUID(),
      ...values,
      index: maxIndex + 1,
      account_approval: 'false',   // 관리자 승인 전
    }], { Prefer: 'return=minimal' })
    if (!insert.ok) {
      const duplicate = insert.status === 409 || (insert.data && insert.data.code === '23505')
      if (duplicate) {
        return sendJson(res, 409, { success: false, code: 'DUPLICATE', message: '이미 사용 중인 아이디입니다.' })
      }
      logger.error('[db-gateway] 가입 저장 실패:', insert.status, insert.data && insert.data.code)
      return sendJson(res, 502, { success: false, code: 'DB_ERROR', message: '회원가입 중 오류가 발생했습니다.' })
    }
    sendJson(res, 200, { success: true })
  }

  // ── POST /api/auth/verify-password ──────────────────────────────
  async function handleVerifyPassword(req, res, session) {
    const ip = clientIp(req)
    if (limiter.isBlocked(ip)) {
      return sendJson(res, 429, { success: false, code: 'TOO_MANY_ATTEMPTS', message: '시도가 너무 많습니다. 잠시 뒤 다시 해 주세요.' })
    }
    const body = await readJsonBody(req)
    const password = body && typeof body.password === 'string' ? body.password : ''
    if (!password) {
      return sendJson(res, 400, { success: false, code: 'BAD_REQUEST', message: '비밀번호를 입력해 주세요.' })
    }
    const result = await dbRest(config.main, 'GET', `si_users?select=id&id=${eq(session.uid)}&password=${eq(password)}&limit=1`)
    if (!result.ok) {
      logger.error('[db-gateway] 비밀번호 확인 조회 실패:', result.status)
      return sendJson(res, 502, { success: false, code: 'DB_ERROR', message: '확인 중 오류가 발생했습니다.' })
    }
    const matched = Array.isArray(result.data) && result.data.length > 0
    if (matched) limiter.clear(ip)
    else limiter.recordFail(ip)
    sendJson(res, 200, { success: true, matched })
  }

  // ── /api/auth/* 분기 ────────────────────────────────────────────
  async function handleAuth(req, res, pathname) {
    const route = pathname.slice(AUTH_PREFIX.length)

    if (route === 'me') {
      if (req.method !== 'GET') return sendJson(res, 405, { success: false, message: 'GET 만 지원합니다.' })
      const session = sessionOf(req)
      if (!session) return sendAuthRequired(res)
      return sendJson(res, 200, { success: true, user: { id: session.uid, username: session.un } })
    }

    if (req.method !== 'POST') return sendJson(res, 405, { success: false, message: 'POST 만 지원합니다.' })
    if (!isSameOrigin(req)) return sendJson(res, 403, { success: false, code: 'BAD_ORIGIN', message: '허용되지 않은 요청입니다.' })

    if (route === 'logout') {
      res.setHeader('Set-Cookie', sessionCookie('', 0, isSecureRequest(req)))
      return sendJson(res, 200, { success: true })
    }

    if (!sessionReady || !mainReady) {
      return sendJson(res, 503, { success: false, code: 'NOT_CONFIGURED', message: '서버 설정이 끝나지 않았습니다. 관리자에게 문의하세요.' })
    }
    if (route === 'login') return handleLogin(req, res)
    if (route === 'register') return handleRegister(req, res)
    if (route === 'verify-password') {
      const session = sessionOf(req)
      if (!session) return sendAuthRequired(res)
      return handleVerifyPassword(req, res, session)
    }
    return sendJson(res, 404, { success: false, message: '찾을 수 없습니다.' })
  }

  // ── si_users 접근 제한: 자기 행 조회만, 비밀번호 제외 ───────────
  //   반환: { search } 또는 { error }
  function guardUsersTable(req, searchParams, session) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return { error: '계정 정보는 화면에서 바꿀 수 없습니다.' }
    }
    const select = searchParams.get('select') || ''
    if (!select || USERS_FORBIDDEN_SELECT.test(select)) {
      return { error: '계정 정보는 필요한 칸만 지정해서 읽어야 합니다.' }
    }
    // 조건은 서버가 정한다 — 화면이 보낸 조건(or · 다른 id)은 버린다
    const forced = new URLSearchParams()
    forced.set('select', select)
    forced.set('id', `eq.${session.uid}`)
    return { search: `?${forced.toString()}` }
  }

  // ── /api/sb/* · /api/sb-order/* 중계 ────────────────────────────
  async function handleProxy(req, res, target, subPath, url) {
    const session = sessionOf(req)
    if (!session) return sendAuthRequired(res)

    const db = target === 'order' ? config.order : config.main
    const ready = target === 'order' ? orderReady : mainReady
    if (!ready) {
      return sendJson(res, 503, { success: false, code: 'NOT_CONFIGURED', message: target === 'order' ? '주문 DB 가 설정되지 않았습니다.' : 'DB 가 설정되지 않았습니다.' })
    }
    if (!PROXY_ALLOWED_SUBPATHS.some((allowed) => subPath.startsWith(allowed)) || subPath.includes('..')) {
      return sendJson(res, 404, { success: false, message: '찾을 수 없습니다.' })
    }
    if (!isProxyPathAllowed(target, subPath)) {
      return sendJson(res, 403, { success: false, code: 'FORBIDDEN', message: '이 화면에서 쓸 수 없는 자료입니다.' })
    }
    const isRead = req.method === 'GET' || req.method === 'HEAD'
    if (!isRead && !isSameOrigin(req)) {
      return sendJson(res, 403, { success: false, code: 'BAD_ORIGIN', message: '허용되지 않은 요청입니다.' })
    }

    let search = url.search
    if (target === 'main' && (subPath === USERS_TABLE_PATH || subPath.startsWith(`${USERS_TABLE_PATH}/`))) {
      const guarded = guardUsersTable(req, url.searchParams, session)
      if (guarded.error) return sendJson(res, 403, { success: false, code: 'FORBIDDEN', message: guarded.error })
      search = guarded.search
    } else if (target === 'main' && subPath.startsWith('rest/v1/') && USERS_EMBED_PATTERN.test(url.searchParams.get('select') || '')) {
      return sendJson(res, 403, { success: false, code: 'FORBIDDEN', message: '계정 정보는 다른 표에 끼워서 읽을 수 없습니다.' })
    }

    // ── 요청 본문 (읽기 요청은 없음) ──
    let body
    if (!isRead) {
      const buf = await readBody(req, PROXY_BODY_LIMIT_BYTES)
      if (buf === null) return sendJson(res, 413, { success: false, code: 'TOO_LARGE', message: '요청이 너무 큽니다.' })
      if (buf.length > 0) body = buf
    }

    // ── 헤더: 허용 목록만 넘기고 키는 서버가 붙인다 ──
    const headers = dbHeaders(db.key)
    for (const name of FORWARD_REQUEST_HEADERS) {
      const value = req.headers[name]
      if (typeof value === 'string' && value) headers[name] = value
    }

    let upstream
    try {
      upstream = await fetch(`${db.url}/${subPath}${search}`, {
        method: req.method,
        headers,
        body,
        signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
      })
    } catch (error) {
      const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError')
      logger.error('[db-gateway] DB 요청 실패:', target, subPath.split('?')[0], error && error.message)
      return sendJson(res, timedOut ? 504 : 502, { success: false, code: 'DB_UNREACHABLE', message: timedOut ? 'DB 응답 시간이 초과되었습니다.' : 'DB 에 연결하지 못했습니다.' })
    }

    res.statusCode = upstream.status
    for (const name of FORWARD_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name)
      if (value) res.setHeader(name, value)
    }
    if (!upstream.headers.get('cache-control')) res.setHeader('Cache-Control', 'no-store')

    if (!upstream.body || req.method === 'HEAD') {
      res.end()
      return
    }
    // 큰 응답(1000행 페이지 · PDF)을 메모리에 쌓지 않고 그대로 흘려보낸다
    const stream = Readable.fromWeb(upstream.body)
    stream.on('error', (error) => {
      logger.error('[db-gateway] DB 응답 전달 중 끊김:', error && error.message)
      res.destroy()
    })
    stream.pipe(res)
  }

  // ── connect 미들웨어 ────────────────────────────────────────────
  return function dbGatewayMiddleware(req, res, next) {
    // Express 가 하위 라우터에 붙였을 때도 원래 경로를 본다
    const rawUrl = req.originalUrl || req.url || '/'
    let url
    try {
      url = new URL(rawUrl, 'http://gateway.local')
    } catch {
      return sendJson(res, 400, { success: false, message: '잘못된 주소입니다.' })
    }
    const pathname = url.pathname
    if (!pathname.startsWith(API_PREFIX)) {
      // Express 는 주소의 대소문자를 가리지 않는다 — '/API/qz/sign' 도 '/api/qz/sign' 라우트로 간다.
      // 소문자로 맞췄을 때 /api/ 인 주소는 입장 확인을 건너뛴 채 넘기지 않고 여기서 끊는다.
      if (pathname.toLowerCase().startsWith(API_PREFIX)) {
        return sendJson(res, 404, { success: false, message: '찾을 수 없습니다.' })
      }
      return next()
    }

    const run = async () => {
      if (pathname.startsWith(AUTH_PREFIX)) return handleAuth(req, res, pathname)

      for (const { prefix, target } of PROXY_PREFIXES) {
        if (pathname.startsWith(prefix)) {
          return handleProxy(req, res, target, pathname.slice(prefix.length), url)
        }
      }

      // 그 밖의 /api/* (쿠팡 · QZ · AI · 자동 주문): 로그인 확인만 하고 넘긴다
      //   누구의 요청인지가 필요한 라우트(자동 주문 [지금 실행])는 req.siSession 을 읽는다
      //   — 계정을 요청 본문으로 받지 않기 위해서다. { uid: si_users.id, un: username }
      const session = sessionOf(req)
      if (!session) return sendAuthRequired(res)
      req.siSession = session
      next()
    }

    run().catch((error) => {
      logger.error('[db-gateway] 처리 중 오류:', error && error.message)
      if (!res.headersSent) sendJson(res, 500, { success: false, code: 'SERVER_ERROR', message: '서버 오류가 발생했습니다.' })
      else res.destroy()
    })
  }
}

module.exports = {
  createDbGateway,
  readGatewayConfig,
  // 테스트 · 진단용
  createSessionToken,
  verifySessionToken,
  SESSION_COOKIE,
}
