/* ================================================================
   개선 요청 챗봇 연동 — 토큰 발급 코어 (개발 reqbotProxy.ts 와 운영 prodServer.js 공용)

   채팅창은 별도 서비스(request-chatbot)의 화면을 iframe 으로 띄운다
   (public/reqbot-loader.js 가 버튼과 틀을 만든다). 그 화면은 이 사이트의 쿠키 · localStorage 를
   읽을 수 없으므로, "지금 로그인한 계정이 누구인지"를 여기서 서명해 짧게 쓰는 토큰으로 넘긴다.

     GET /api/reqbot/token → { url, site, token }
     · 로그인 확인은 게이트웨이(auth/dbGateway.js)가 먼저 한다 — 여기서는 req.siSession 을 읽기만 한다
     · REQBOT_URL · REQBOT_SECRET 이 없으면 503 → 화면에 버튼이 생기지 않는다

   토큰 형식은 request-chatbot 의 src/token.js 와 맞춰야 한다:
     base64url(JSON { v:1, site, uid, name, role, exp }) + "." + base64url(HMAC-SHA256(REQBOT_SECRET, 앞부분))
   ================================================================ */

const crypto = require('node:crypto')

const TOKEN_PATH = '/api/reqbot/token'
const SITE = 'stock_management'
const TOKEN_VERSION = 1
const TOKEN_TTL_SEC = 30 * 60
const MIN_SECRET_LENGTH = 32

/** env → 설정. 주소나 열쇠가 없으면 null (기능 꺼짐) */
function readReqbotConfig(env) {
  const url = String(env.REQBOT_URL || '').trim().replace(/\/+$/, '')
  const secret = String(env.REQBOT_SECRET || '')
  if (!url || secret.length < MIN_SECRET_LENGTH) return null
  return { url, secret }
}

function signToken(secret, session) {
  const payload = {
    v: TOKEN_VERSION,
    site: SITE,
    uid: String(session.uid),
    name: String(session.un || ''),
    role: '',
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC,
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${sig}`
}

function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * 토큰 발급 핸들러 (Express · Vite connect 공용 — res.json 을 쓰지 않는다)
 * @param {{ url: string, secret: string } | null} config readReqbotConfig 의 결과
 */
function createReqbotTokenHandler(config) {
  return function handleReqbotToken(req, res) {
    if (req.method !== 'GET') return sendJson(res, 405, { success: false, message: 'GET 만 지원합니다.' })
    if (!config) return sendJson(res, 503, { success: false, message: '개선 요청 기능이 설정되지 않았습니다.' })
    const session = req.siSession
    if (!session || !session.uid) return sendJson(res, 401, { success: false, message: '로그인이 필요합니다.' })
    sendJson(res, 200, { url: config.url, site: SITE, token: signToken(config.secret, session) })
  }
}

module.exports = { TOKEN_PATH, readReqbotConfig, createReqbotTokenHandler }
