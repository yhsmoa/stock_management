/* ================================================================
   프로덕션 서버 (Railway 배포용)
   - Express: 로그인 · DB 게이트웨이 + 쿠팡 API 프록시 + QZ Tray 서명(라벨 인쇄) + 고객문의 AI 답변(OpenAI) + dist/ 정적 파일 서빙 + SPA fallback
   - coupangProxy.ts · qzSignProxy.ts (Vite 전용)의 로직을 CommonJS로 재구현
   - AI 답변은 ai/inquiryReplyAi.js 를 aiProxy.ts 와 공용으로 쓴다 (라우트 껍데기만 여기)
   - 개인주문 자동 주문은 autoOrder/ (TS) 를 묶은 dist-server/autoOrder.cjs 를 쓴다 (맨 아래 절)
   - 개선 요청 챗봇 토큰은 reqbot/reqbotToken.js 를 reqbotProxy.ts 와 공용으로 쓴다
   ================================================================ */

const express = require('express')
const crypto = require('node:crypto')
const path = require('node:path')
const { generateInquiryReplies, AiRequestError } = require('./ai/inquiryReplyAi')
const { createDbGateway, readGatewayConfig } = require('./auth/dbGateway')
const { TOKEN_PATH: REQBOT_TOKEN_PATH, readReqbotConfig, createReqbotTokenHandler } = require('./reqbot/reqbotToken')

const app = express()
const PORT = process.env.PORT || 3000
const DIST_DIR = path.resolve(__dirname, '../../dist')

// ══════════════════════════════════════════════════════════════════
// 로그인 · DB 게이트웨이 — auth/dbGateway.js (개발 dbGatewayProxy.ts 와 공용)
//   · /api/auth/* 로그인 · /api/sb/* · /api/sb-order/* DB 중계 · 그 밖의 /api/* 는 로그인 확인
//   · express.json 보다 **앞**에 둔다 — DB 중계는 본문(최대 30MB)을 직접 읽어 그대로 넘긴다
//   · Railway 프록시 뒤라 https 여부 · 접속 IP 는 x-forwarded-* 헤더로 본다 (게이트웨이가 처리)
// ══════════════════════════════════════════════════════════════════

app.disable('x-powered-by')
app.use(createDbGateway(readGatewayConfig(process.env)))

// ══════════════════════════════════════════════════════════════════
// JSON body 파싱 — AI 답변 요청(문의 20건 + 이전문의)이 기본 100kb 를 넘을 수 있어 1mb
// ══════════════════════════════════════════════════════════════════

app.use(express.json({ limit: '1mb' }))

// ══════════════════════════════════════════════════════════════════
// 쿠팡 인증 헬퍼
// ══════════════════════════════════════════════════════════════════

/** 요청 헤더에서 사용자별 쿠팡 API 키 추출 */
function extractCoupangKeys(req) {
  const accessKey = req.headers['x-coupang-access-key']
  const secretKey = req.headers['x-coupang-secret-key']
  const vendorCode = req.headers['x-vendor-code']
  if (!accessKey || !secretKey || !vendorCode) return null
  return { accessKey, secretKey, vendorCode }
}

/** 쿠팡 API HMAC-SHA256 서명 생성 */
function generateAuth(method, apiPath, queryString, accessKey, secretKey) {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const datetime =
    String(now.getUTCFullYear()).slice(2) +
    pad(now.getUTCMonth() + 1) +
    pad(now.getUTCDate()) +
    'T' +
    pad(now.getUTCHours()) +
    pad(now.getUTCMinutes()) +
    pad(now.getUTCSeconds()) +
    'Z'

  const message = datetime + method + apiPath + (queryString || '')
  const signature = crypto
    .createHmac('sha256', secretKey)
    .update(message)
    .digest('hex')

  return `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${datetime}, signature=${signature}`
}

// ══════════════════════════════════════════════════════════════════
// 쿠팡 API Gateway 호출
// ══════════════════════════════════════════════════════════════════

/**
 * 쿠팡 호출 → { status, body } (HTTP 상태 포함).
 * 본문이 같은 모양이어도 HTTP 상태로만 원인을 가를 수 있는 라우트(송장 업로드)가 쓴다.
 * 빈 응답 · 비JSON 응답은 callCoupangAPI 와 같이 throw (err.status = HTTP 상태).
 */
async function callCoupangAPIWithStatus(method, apiPath, queryParams, accessKey, secretKey, body, vendorCode, signal) {
  const baseUrl = 'https://api-gateway.coupang.com'
  const queryString = queryParams
    ? new URLSearchParams(queryParams).toString()
    : ''
  const authorization = generateAuth(method, apiPath, queryString, accessKey, secretKey)
  const fullUrl = baseUrl + apiPath + (queryString ? '?' + queryString : '')

  // X-EXTENDED-TIMEOUT: 대용량 응답 타임아웃 대응 (Coupang 공식 가이드)
  const headers = {
    Authorization: authorization,
    'Content-Type': 'application/json;charset=UTF-8',
    'X-EXTENDED-TIMEOUT': '90000',
  }
  if (vendorCode) headers['X-Requested-By'] = vendorCode

  const options = {
    method,
    headers,
  }
  if (body) options.body = JSON.stringify(body)
  // 제한 시간 — 넘겨받았을 때만 (사람이 없는 자동 주문이 응답 없는 요청에 영영 묶이지 않게)
  if (signal) options.signal = signal

  const response = await fetch(fullUrl, options)
  const text = await response.text()

  // ── JSON 파싱 안전장치 (빈 body / HTML 응답 등 방어) ──
  if (!text) {
    const err = new Error(`Coupang 응답 비어있음 (status=${response.status})`)
    err.status = response.status
    throw err
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    const preview = text.slice(0, 200).replace(/\s+/g, ' ')
    const err = new Error(`Coupang 비JSON 응답 (status=${response.status}): ${preview}`)
    err.status = response.status
    throw err
  }
  return { status: response.status, body: parsed }
}

/** 쿠팡 호출 → 본문만 (기존 라우트 공용 — HTTP 상태와 무관하게 쿠팡 JSON 을 그대로 돌려준다) */
async function callCoupangAPI(method, apiPath, queryParams, accessKey, secretKey, body, vendorCode, signal) {
  const { body: result } = await callCoupangAPIWithStatus(method, apiPath, queryParams, accessKey, secretKey, body, vendorCode, signal)
  return result
}

// ══════════════════════════════════════════════════════════════════
// 발주서 · 반품요청 · 주문확인 — 쿠팡 호출 함수
//   프록시 라우트(아래)와 개인주문 자동 주문(맨 아래 절)이 같은 함수를 쓴다 — 경로를 한 곳에 둔다.
//   (개발 서버 coupangProxy.ts 에는 같은 경로가 따로 있다 — 바꿀 때 같이 고친다)
//   keys = { accessKey, secretKey, vendorCode } · 결과 = 쿠팡 응답 본문
// ══════════════════════════════════════════════════════════════════

/** 발주서 목록 (일단위 페이징) — query: createdAtFrom · createdAtTo · status · maxPerPage? · nextToken? */
function coupangOrdersheets(keys, query, signal) {
  const apiPath = `/v2/providers/openapi/apis/api/v5/vendors/${keys.vendorCode}/ordersheets`
  const params = {
    createdAtFrom: query.createdAtFrom,
    createdAtTo: query.createdAtTo,
    status: query.status,
    maxPerPage: query.maxPerPage || '50',
  }
  if (query.nextToken) params.nextToken = query.nextToken
  return callCoupangAPI('GET', apiPath, params, keys.accessKey, keys.secretKey, null, keys.vendorCode, signal)
}

/** 반품/취소 요청 목록 — 출고중지요청(RU) / 반품접수(UC). query 는 발주서와 같다 */
function coupangReturnRequests(keys, query, signal) {
  const apiPath = `/v2/providers/openapi/apis/api/v6/vendors/${keys.vendorCode}/returnRequests`
  const params = {
    createdAtFrom: query.createdAtFrom,
    createdAtTo: query.createdAtTo,
    status: query.status,
    maxPerPage: query.maxPerPage || '50',
  }
  if (query.nextToken) params.nextToken = query.nextToken
  return callCoupangAPI('GET', apiPath, params, keys.accessKey, keys.secretKey, null, keys.vendorCode, signal)
}

/** 주문확인 (결제완료 → 상품준비중) — shipmentBoxIds: 숫자 배열 (최대 50) */
function coupangAcknowledge(keys, shipmentBoxIds, signal) {
  const apiPath = `/v2/providers/openapi/apis/api/v4/vendors/${keys.vendorCode}/ordersheets/acknowledgement`
  return callCoupangAPI(
    'PUT', apiPath, null,
    keys.accessKey, keys.secretKey,
    { vendorId: keys.vendorCode, shipmentBoxIds },
    keys.vendorCode,
    signal,
  )
}

// ══════════════════════════════════════════════════════════════════
// 쿠팡 API 프록시 라우트
// ══════════════════════════════════════════════════════════════════

// ── GET /api/coupang/rg-products — 상품 목록 조회 ────────────────
app.get('/api/coupang/rg-products', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const nextToken = req.query.nextToken
    const pageSize = req.query.pageSize || '50'

    const apiPath = '/v2/providers/seller_api/apis/api/v1/marketplace/seller-products'
    const params = {
      vendorId: keys.vendorCode,
      businessTypes: 'rocketGrowth',
      maxPerPage: pageSize,
    }
    if (nextToken) params.nextToken = nextToken

    const result = await callCoupangAPI('GET', apiPath, params, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] rg-products 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/rg-product/:sellerProductId — 상세 조회 ────
app.get('/api/coupang/rg-product/:sellerProductId', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { sellerProductId } = req.params
    if (!sellerProductId) return res.status(400).json({ success: false, error: 'sellerProductId 필요' })

    const apiPath = `/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/${sellerProductId}`
    const result = await callCoupangAPI('GET', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] rg-product 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/ordersheets — 발주서 목록 조회 ──────────────
app.get('/api/coupang/ordersheets', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { createdAtFrom, createdAtTo, status, maxPerPage, nextToken } = req.query
    if (!createdAtFrom || !createdAtTo || !status) {
      return res.status(400).json({ success: false, error: 'createdAtFrom, createdAtTo, status 파라미터 필수' })
    }

    const result = await coupangOrdersheets(keys, { createdAtFrom, createdAtTo, status, maxPerPage, nextToken })
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] ordersheets 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/return-requests — 반품/취소 요청 목록 ──────
// 출고중지요청(RU) / 반품접수(UC) 조회. 일단위 페이징 (nextToken).
app.get('/api/coupang/return-requests', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { createdAtFrom, createdAtTo, status, maxPerPage, nextToken } = req.query
    if (!createdAtFrom || !createdAtTo || !status) {
      return res.status(400).json({ success: false, error: 'createdAtFrom, createdAtTo, status 파라미터 필수' })
    }

    const result = await coupangReturnRequests(keys, { createdAtFrom, createdAtTo, status, maxPerPage, nextToken })
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] return-requests 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── PUT /api/coupang/ordersheets-acknowledge — 주문확인 ──────────
app.put('/api/coupang/ordersheets-acknowledge', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { shipmentBoxIds } = req.body
    if (!shipmentBoxIds || !Array.isArray(shipmentBoxIds)) {
      return res.status(400).json({ success: false, error: 'shipmentBoxIds 배열 필수' })
    }

    const result = await coupangAcknowledge(keys, shipmentBoxIds)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] ordersheets-acknowledge 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── 송장 업로드 (상품준비중 → 배송지시) 상수 · 검증 — coupangProxy.ts 와 같은 값 · 같은 규칙 ──
/** 1회 요청 최대 item 수 — 렌더러 deliveryInstructService.INVOICE_UPLOAD_MAX_DTOS 와 같은 값 (쿠팡 문서엔 최대값 없음) */
const INVOICE_UPLOAD_MAX_ITEMS = 50

/** 숫자 문자열 ID + JS 안전 정수 범위 (쿠팡 body 는 숫자 타입이라 Number 로 바꿔 보낸다) */
function isSafeIdString(v) {
  return typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v))
}

/** 비어 있지 않은 문자열 */
function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== ''
}

/** YYYY-MM-DD 이고 달력에 있는 날짜 */
function isValidYmd(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/**
 * 한 줄의 송장 · 분리배송 값 검증 (쿠팡 송장업로드 규칙)
 *   일반(splitShipping=false): 송장 필수 · preSplitShipped=false · 출고예정일 없음
 *   분리(splitShipping=true) : 송장과 출고예정일 중 하나만 · 이어 보내기(preSplitShipped=true)는 송장 필수
 * @returns {string|null} 오류 문구 (맞으면 null)
 */
function invoiceLineError(it) {
  if (typeof it.splitShipping !== 'boolean' || typeof it.preSplitShipped !== 'boolean') {
    return 'splitShipping · preSplitShipped 는 boolean 이어야 합니다'
  }
  if (typeof it.invoiceNumber !== 'string' || typeof it.estimatedShippingDate !== 'string') {
    return 'invoiceNumber · estimatedShippingDate 는 문자열이어야 합니다'
  }
  const hasInvoice = it.invoiceNumber.trim() !== ''
  const hasDate = it.estimatedShippingDate.trim() !== ''
  if (!it.splitShipping) {
    return hasInvoice && !hasDate && !it.preSplitShipped
      ? null
      : '일반 배송은 invoiceNumber 필수 · preSplitShipped=false · estimatedShippingDate 빈 값이어야 합니다'
  }
  if (hasInvoice === hasDate) return '분리배송은 invoiceNumber 와 estimatedShippingDate 중 하나만 넣어야 합니다'
  if (hasDate && !isValidYmd(it.estimatedShippingDate.trim())) return 'estimatedShippingDate 는 YYYY-MM-DD 여야 합니다'
  if (it.preSplitShipped && !hasInvoice) return '분리배송 이어 보내기(preSplitShipped=true)는 invoiceNumber 필수입니다'
  return null
}

/**
 * body.items → 쿠팡 orderSheetInvoiceApplyDtos
 * @returns {{ dtos: object[] } | { error: string }}
 */
function buildInvoiceApplyDtos(items) {
  if (!Array.isArray(items) || items.length === 0) return { error: 'items 배열(1개 이상) 필수' }
  if (items.length > INVOICE_UPLOAD_MAX_ITEMS) return { error: `items 는 최대 ${INVOICE_UPLOAD_MAX_ITEMS}개` }
  const dtos = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {}
    if (!isSafeIdString(it.shipmentBoxId) || !isSafeIdString(it.orderId) || !isSafeIdString(it.vendorItemId)) {
      return { error: `items[${i}]: shipmentBoxId · orderId · vendorItemId 는 숫자 문자열이어야 합니다` }
    }
    if (!isNonEmptyString(it.deliveryCompanyCode)) {
      return { error: `items[${i}]: deliveryCompanyCode 필수` }
    }
    const lineError = invoiceLineError(it)
    if (lineError) return { error: `items[${i}]: ${lineError}` }
    dtos.push({
      shipmentBoxId: Number(it.shipmentBoxId),
      orderId: Number(it.orderId),
      vendorItemId: Number(it.vendorItemId),
      deliveryCompanyCode: it.deliveryCompanyCode.trim(),
      invoiceNumber: it.invoiceNumber.trim(),
      splitShipping: it.splitShipping,
      preSplitShipped: it.preSplitShipped,
      estimatedShippingDate: it.estimatedShippingDate.trim(),
    })
  }
  return { dtos }
}

// ── POST /api/coupang/orders-invoices — 송장 업로드 (상품준비중 → 배송지시 · 분리배송 포함) ──
// body: { items: [{ shipmentBoxId, orderId, vendorItemId, deliveryCompanyCode, invoiceNumber,
//                   splitShipping, preSplitShipped, estimatedShippingDate }] } (ID 는 숫자 문자열)
// 응답: { success: true, data: 쿠팡 본문, coupangStatus: 쿠팡 HTTP 상태 } — 쿠팡 오류 본문은 인증 오류(401)와
//   송장 형식 거절(400)이 같은 모양({ code:'ERROR', message })이라 HTTP 상태를 같이 넘긴다. 판정은 렌더러(deliveryInstructService).
app.post('/api/coupang/orders-invoices', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const built = buildInvoiceApplyDtos(req.body && req.body.items)
    if (built.error) return res.status(400).json({ success: false, error: built.error })

    const apiPath = `/v2/providers/openapi/apis/api/v4/vendors/${keys.vendorCode}/orders/invoices`
    const { status, body } = await callCoupangAPIWithStatus(
      'POST', apiPath, null,
      keys.accessKey, keys.secretKey,
      { vendorId: keys.vendorCode, orderSheetInvoiceApplyDtos: built.dtos },
      keys.vendorCode,
    )
    res.json({ success: true, data: body, coupangStatus: status })
  } catch (error) {
    console.error('[prod-server] orders-invoices 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/vendor-item-inventory?vendorItemId= — 수량/가격/판매상태 조회 ──
app.get('/api/coupang/vendor-item-inventory', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const vendorItemId = req.query.vendorItemId
    if (!vendorItemId) return res.status(400).json({ success: false, error: 'vendorItemId 필요' })

    const apiPath = `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${vendorItemId}/inventories`
    const result = await callCoupangAPI('GET', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] vendor-item-inventory 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── PUT /api/coupang/vendor-item-price — 아이템별 가격 변경 ──
// body: { vendorItemId, price(10원 단위), force?:boolean }
app.put('/api/coupang/vendor-item-price', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { vendorItemId, force } = req.body
    const price = Number(req.body.price)
    if (!vendorItemId || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ success: false, error: 'vendorItemId, price(양수) 필수' })
    }
    if (price % 10 !== 0) {
      return res.status(400).json({ success: false, error: 'price 는 10원 단위여야 합니다.' })
    }

    const apiPath = `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${vendorItemId}/prices/${price}`
    const params = force ? { forceSalePriceUpdate: 'true' } : null
    const result = await callCoupangAPI('PUT', apiPath, params, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] vendor-item-price 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── PUT /api/coupang/vendor-item-sale — 아이템별 판매 재개/중지 ──
// body: { vendorItemId, action: 'resume' | 'stop' }
app.put('/api/coupang/vendor-item-sale', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { vendorItemId, action } = req.body
    if (!vendorItemId || (action !== 'resume' && action !== 'stop')) {
      return res.status(400).json({ success: false, error: "vendorItemId, action('resume'|'stop') 필수" })
    }

    const apiPath = `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${vendorItemId}/sales/${action}`
    const result = await callCoupangAPI('PUT', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] vendor-item-sale 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ══════════════════════════════════════════════════════════════════
// 일반상품(판매자배송) 관리 — 상품관리 화면 (/coupang)
//   - coupangProxy.ts 와 같은 경로 · 같은 검증 (양쪽을 같이 고친다)
//   - 상세 조회는 기존 /api/coupang/rg-product/:id 를 같이 쓴다 (같은 seller-products 엔드포인트)
// ══════════════════════════════════════════════════════════════════

/** 상품 목록 페이징 조회 maxPerPage 최대값 (쿠팡 문서: 기본 10, 최대 100) */
const PRODUCT_LIST_MAX_PER_PAGE = 100
/** 상품 목록 status 필터 허용값 (쿠팡 문서) */
const PRODUCT_LIST_STATUSES = ['IN_REVIEW', 'SAVED', 'APPROVING', 'APPROVED', 'PARTIAL_APPROVED', 'DENIED', 'DELETED']
const SELLER_PRODUCTS_PATH = '/v2/providers/seller_api/apis/api/v1/marketplace/seller-products'
const VENDOR_ITEMS_PATH = '/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items'

/** 숫자 ID 경로값 검증 — 경로에 그대로 넣으므로 숫자만 허용 */
function isNumericId(v) {
  return typeof v === 'string' && /^\d+$/.test(v)
}

/** 0 이상 정수 (아니면 null) */
function toNonNegativeInt(v) {
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 ? n : null
}

/**
 * 상품 수정(승인불필요, partial) 허용 필드 — 쿠팡 문서 그대로. 그 외 키는 프록시가 버린다.
 * coupangProxy.ts 의 PARTIAL_UPDATE_FIELDS 와 같아야 한다.
 */
const PARTIAL_UPDATE_FIELDS = [
  'companyContactNumber', 'deliveryCharge', 'deliveryChargeOnReturn', 'deliveryChargeType',
  'deliveryCompanyCode', 'deliveryMethod', 'extraInfoMessage', 'freeShipOverAmount',
  'outboundShippingPlaceCode', 'outboundShippingTimeDay', 'pccNeeded', 'remoteAreaDeliverable',
  'returnAddress', 'returnAddressDetail', 'returnCenterCode', 'returnCharge', 'returnChargeName',
  'returnZipCode', 'unionDeliveryType',
]

// ── PUT /api/coupang/seller-product-partial — 상품 수정 (승인불필요: 배송·반품) ──
// body: { sellerProductId, ...허용 필드(PARTIAL_UPDATE_FIELDS) }. 임시저장·승인대기 상품은 쿠팡이 거절한다.
app.put('/api/coupang/seller-product-partial', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const body = req.body || {}
    const sellerProductId = String(body.sellerProductId ?? '')
    if (!isNumericId(sellerProductId)) {
      return res.status(400).json({ success: false, error: 'sellerProductId(숫자) 필수' })
    }
    const payload = { sellerProductId: Number(sellerProductId) }
    for (const key of PARTIAL_UPDATE_FIELDS) if (body[key] !== undefined) payload[key] = body[key]
    if (Object.keys(payload).length === 1) {
      return res.status(400).json({ success: false, error: '바꿀 필드가 없습니다.' })
    }

    const apiPath = `${SELLER_PRODUCTS_PATH}/${sellerProductId}/partial`
    const result = await callCoupangAPI('PUT', apiPath, null, keys.accessKey, keys.secretKey, payload, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] seller-product-partial 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── PUT /api/coupang/seller-product — 상품 수정 (승인필요: 상품 전문) ──
// body: 상품 조회 응답 전문에서 바꿀 칸만 고친 것 + requested(true = 승인요청 자동). 승인 뒤 반영된다.
app.put('/api/coupang/seller-product', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const body = req.body || {}
    if (!isNumericId(String(body.sellerProductId ?? '')) || !Array.isArray(body.items) || body.items.length === 0) {
      return res.status(400).json({ success: false, error: 'sellerProductId(숫자) · items(1개 이상) 필수 — 상품 조회 응답 전문을 보내야 합니다.' })
    }
    // 다른 판매자 상품을 고치지 않도록 vendorId 는 헤더의 값으로 맞춘다
    const payload = { ...body, vendorId: keys.vendorCode }

    const result = await callCoupangAPI('PUT', SELLER_PRODUCTS_PATH, null, keys.accessKey, keys.secretKey, payload, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] seller-product 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/mp-products — 상품 목록 페이징 (businessTypes 없음 → 일반 + 하이브리드) ──
// query: nextToken?, maxPerPage?(1~100), status?
app.get('/api/coupang/mp-products', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { nextToken, status } = req.query
    const maxPerPage = toNonNegativeInt(req.query.maxPerPage ?? PRODUCT_LIST_MAX_PER_PAGE)
    if (!maxPerPage || maxPerPage > PRODUCT_LIST_MAX_PER_PAGE) {
      return res.status(400).json({ success: false, error: `maxPerPage 는 1~${PRODUCT_LIST_MAX_PER_PAGE}` })
    }
    if (status && !PRODUCT_LIST_STATUSES.includes(status)) {
      return res.status(400).json({ success: false, error: `status 허용값: ${PRODUCT_LIST_STATUSES.join(', ')}` })
    }

    const params = { vendorId: keys.vendorCode, maxPerPage: String(maxPerPage) }
    if (nextToken) params.nextToken = String(nextToken)
    if (status) params.status = status

    const result = await callCoupangAPI('GET', SELLER_PRODUCTS_PATH, params, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] mp-products 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/product-histories?sellerProductId= — 상품 상태변경 이력 ──
// query: sellerProductId, nextToken?, maxPerPage?
app.get('/api/coupang/product-histories', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const sellerProductId = req.query.sellerProductId
    if (!isNumericId(sellerProductId)) {
      return res.status(400).json({ success: false, error: 'sellerProductId(숫자) 필요' })
    }
    const params = {}
    if (req.query.nextToken) params.nextToken = String(req.query.nextToken)
    if (req.query.maxPerPage && toNonNegativeInt(req.query.maxPerPage)) params.maxPerPage = String(req.query.maxPerPage)

    const apiPath = `${SELLER_PRODUCTS_PATH}/${sellerProductId}/histories`
    const result = await callCoupangAPI('GET', apiPath, Object.keys(params).length ? params : null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] product-histories 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── PUT /api/coupang/vendor-item-quantity — 아이템별 수량(재고) 변경 ──
// body: { vendorItemId, quantity(0 이상 정수) }
app.put('/api/coupang/vendor-item-quantity', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const vendorItemId = String(req.body.vendorItemId ?? '')
    const quantity = toNonNegativeInt(req.body.quantity)
    if (!isNumericId(vendorItemId) || quantity === null) {
      return res.status(400).json({ success: false, error: 'vendorItemId(숫자), quantity(0 이상 정수) 필수' })
    }

    const apiPath = `${VENDOR_ITEMS_PATH}/${vendorItemId}/quantities/${quantity}`
    const result = await callCoupangAPI('PUT', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] vendor-item-quantity 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── PUT /api/coupang/vendor-item-original-price — 아이템별 할인율 기준가격 변경 ──
// body: { vendorItemId, originalPrice(0 이상, 10원 단위) }
app.put('/api/coupang/vendor-item-original-price', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const vendorItemId = String(req.body.vendorItemId ?? '')
    const originalPrice = toNonNegativeInt(req.body.originalPrice)
    if (!isNumericId(vendorItemId) || originalPrice === null) {
      return res.status(400).json({ success: false, error: 'vendorItemId(숫자), originalPrice(0 이상 정수) 필수' })
    }
    if (originalPrice % 10 !== 0) {
      return res.status(400).json({ success: false, error: 'originalPrice 는 10원 단위여야 합니다.' })
    }

    const apiPath = `${VENDOR_ITEMS_PATH}/${vendorItemId}/original-prices/${originalPrice}`
    const result = await callCoupangAPI('PUT', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] vendor-item-original-price 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/online-inquiries — 상품별 고객문의 조회 (CS) ──
// answeredType(ALL/ANSWERED/NOANSWER) 필수, 기간은 7일 이내 제한.
// 30일 조회는 클라이언트(csService)에서 7일×5회 분할 후 병합.
app.get('/api/coupang/online-inquiries', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { answeredType, inquiryStartAt, inquiryEndAt } = req.query
    const pageNum = req.query.pageNum || '1'
    const pageSize = req.query.pageSize || '50'
    if (!answeredType || !inquiryStartAt || !inquiryEndAt) {
      return res.status(400).json({ success: false, error: 'answeredType, inquiryStartAt, inquiryEndAt 파라미터 필수' })
    }

    const apiPath = `/v2/providers/openapi/apis/api/v5/vendors/${keys.vendorCode}/onlineInquiries`
    // vendorId 는 path/query 양쪽 요구 (쿠팡 onlineInquiries 스펙)
    const params = { vendorId: keys.vendorCode, answeredType, inquiryStartAt, inquiryEndAt, pageNum, pageSize }

    const result = await callCoupangAPI('GET', apiPath, params, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] online-inquiries 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/ordersheet-by-order?orderId= — 발주서 단건(주문번호) 조회 ──
// 고객문의(CS) 주문정보 표시용. 응답 data[] = shipmentBox 목록 (orderItems 포함).
app.get('/api/coupang/ordersheet-by-order', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { orderId } = req.query
    if (!orderId) return res.status(400).json({ success: false, error: 'orderId 파라미터 필수' })

    const apiPath = `/v2/providers/openapi/apis/api/v4/vendors/${keys.vendorCode}/${orderId}/ordersheets`
    const result = await callCoupangAPI('GET', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] ordersheet-by-order 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── POST /api/coupang/online-inquiry-reply — 상품별 고객문의 답변 ──
// body: { inquiryId, content, replyBy }. content 줄바꿈은 \n (CR 금지).
app.post('/api/coupang/online-inquiry-reply', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { inquiryId, content, replyBy } = req.body
    if (!inquiryId || !content || !replyBy) {
      return res.status(400).json({ success: false, error: 'inquiryId, content, replyBy 필수' })
    }

    const apiPath = `/v2/providers/openapi/apis/api/v4/vendors/${keys.vendorCode}/onlineInquiries/${inquiryId}/replies`
    const result = await callCoupangAPI(
      'POST', apiPath, null,
      keys.accessKey, keys.secretKey,
      { content, vendorId: keys.vendorCode, replyBy },
      keys.vendorCode,
    )
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] online-inquiry-reply 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── 주문 취소 · 출고중지완료 검증 — coupangProxy.ts 와 같은 값 · 같은 규칙 ──
//   쿠팡 body 의 ID · 수량은 숫자 타입이고 경로에도 그대로 들어가므로 여기서 숫자로 확정한다.

/** 1 이상 안전 정수 (숫자 또는 숫자 문자열) → number. 아니면 null */
function toPositiveSafeInt(v) {
  const text = typeof v === 'number' ? String(v) : v
  if (typeof text !== 'string' || !/^\d+$/.test(text)) return null
  const n = Number(text)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * 주문 상품 취소 처리 요청 body 검증 → 쿠팡 body.
 *   vendorItemIds 와 receiptCounts 는 같은 인덱스끼리 한 쌍 (옵션 + 취소 수량).
 *   vendorId 는 헤더 값으로 고정한다 (요청 body 의 값을 쓰지 않는다).
 * @returns {{ orderId: number, cancelBody: object } | { error: string }}
 */
function buildOrderCancelBody(body, vendorCode) {
  const fields = body && typeof body === 'object' ? body : {}
  const orderId = toPositiveSafeInt(fields.orderId)
  if (orderId === null) return { error: 'orderId(숫자) 필수' }

  const { vendorItemIds, receiptCounts, bigCancelCode, middleCancelCode, userId, cancelReason } = fields
  if (!Array.isArray(vendorItemIds) || vendorItemIds.length === 0) {
    return { error: 'vendorItemIds 배열(1개 이상) 필수' }
  }
  if (!Array.isArray(receiptCounts) || receiptCounts.length !== vendorItemIds.length) {
    return { error: 'receiptCounts 는 vendorItemIds 와 길이가 같아야 합니다' }
  }
  const itemIds = vendorItemIds.map(toPositiveSafeInt)
  const counts = receiptCounts.map(toPositiveSafeInt)
  if (itemIds.includes(null)) return { error: 'vendorItemIds 는 숫자여야 합니다' }
  if (counts.includes(null)) return { error: 'receiptCounts 는 1 이상 정수여야 합니다' }
  if (new Set(itemIds).size !== itemIds.length) return { error: 'vendorItemIds 에 같은 옵션이 두 번 있습니다' }
  if (!isNonEmptyString(bigCancelCode) || !isNonEmptyString(middleCancelCode) || !isNonEmptyString(userId)) {
    return { error: 'bigCancelCode, middleCancelCode, userId 필수' }
  }

  const cancelBody = {
    orderId,
    vendorId: vendorCode,
    vendorItemIds: itemIds,
    receiptCounts: counts,
    bigCancelCode: bigCancelCode.trim(),
    middleCancelCode: middleCancelCode.trim(),
    userId: userId.trim(),
  }
  // 고객 안내용 직접 입력 사유 — 고객문의 취소 드로어(orderCancelService.cancelOrder)만 보낸다
  if (isNonEmptyString(cancelReason)) cancelBody.cancelReason = cancelReason
  return { orderId, cancelBody }
}

// ── POST /api/coupang/order-cancel — 주문 상품 취소 처리 (CANCEL_ORDER_PROCESSING) ──
// body: { orderId, vendorItemIds[], receiptCounts[], bigCancelCode, middleCancelCode, userId, cancelReason? }
//   - 결제완료 = 즉시 취소, 상품준비중 = 출고중지(접수 + 완료). 묶음배송번호가 여러 개인 주문은 묶음별로 따로 호출한다
// 응답: { success: true, data: 쿠팡 본문, coupangStatus: 쿠팡 HTTP 상태 } — 거절(400)과 응답 없음(5xx)을
//   렌더러(shipmentStopService)가 상태로 가른다. 고객문의 취소 드로어는 data 만 쓴다.
app.post('/api/coupang/order-cancel', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const built = buildOrderCancelBody(req.body, keys.vendorCode)
    if (built.error) return res.status(400).json({ success: false, error: built.error })

    const apiPath = `/v2/providers/openapi/apis/api/v5/vendors/${keys.vendorCode}/orders/${built.orderId}/cancel`
    const { status, body } = await callCoupangAPIWithStatus(
      'POST', apiPath, null,
      keys.accessKey, keys.secretKey,
      built.cancelBody,
      keys.vendorCode,
    )
    res.json({ success: true, data: body, coupangStatus: status })
  } catch (error) {
    console.error('[prod-server] order-cancel 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/return-request-detail?receiptId= — 반품요청 단건 조회 (GET_RETURN_REQUEST_BY_RECEIPT) ──
// 출고중지 접수 건이 완료됐는지(returnItems[].releaseStatus) 확인하는 데 쓴다.
// 응답: { success: true, data: 쿠팡 본문, coupangStatus }
app.get('/api/coupang/return-request-detail', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const receiptId = toPositiveSafeInt(req.query.receiptId)
    if (receiptId === null) return res.status(400).json({ success: false, error: 'receiptId(숫자) 파라미터 필수' })

    const apiPath = `/v2/providers/openapi/apis/api/v6/vendors/${keys.vendorCode}/returnRequests/${receiptId}`
    const { status, body } = await callCoupangAPIWithStatus(
      'GET', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode,
    )
    res.json({ success: true, data: body, coupangStatus: status })
  } catch (error) {
    console.error('[prod-server] return-request-detail 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── PATCH /api/coupang/return-request-stop — 출고중지완료 처리 (STOP_RETURN_REQUEST_SHIPMENT) ──
// body: { receiptId, cancelCount } — cancelCount 는 접수 건의 총 취소수량(cancelCountSum)과 같아야 한다
// 응답: { success: true, data: 쿠팡 본문, coupangStatus }
app.patch('/api/coupang/return-request-stop', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const receiptId = toPositiveSafeInt(req.body && req.body.receiptId)
    const cancelCount = toPositiveSafeInt(req.body && req.body.cancelCount)
    if (receiptId === null || cancelCount === null) {
      return res.status(400).json({ success: false, error: 'receiptId(숫자), cancelCount(1 이상 정수) 필수' })
    }

    const apiPath = `/v2/providers/openapi/apis/api/v4/vendors/${keys.vendorCode}/returnRequests/${receiptId}/stoppedShipment`
    const { status, body } = await callCoupangAPIWithStatus(
      'PATCH', apiPath, null,
      keys.accessKey, keys.secretKey,
      { vendorId: keys.vendorCode, receiptId, cancelCount },
      keys.vendorCode,
    )
    res.json({ success: true, data: body, coupangStatus: status })
  } catch (error) {
    console.error('[prod-server] return-request-stop 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ══════════════════════════════════════════════════════════════════
// 쿠팡 고객센터 문의 (쿠팡문의) — callCenterInquiries
// ══════════════════════════════════════════════════════════════════

// ── GET /api/coupang/cc-inquiries — 문의 조회 (리스트) ──
app.get('/api/coupang/cc-inquiries', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { partnerCounselingStatus, inquiryStartAt, inquiryEndAt } = req.query
    const pageNum = req.query.pageNum || '1'
    const pageSize = req.query.pageSize || '30'
    if (!partnerCounselingStatus || !inquiryStartAt || !inquiryEndAt) {
      return res.status(400).json({ success: false, error: 'partnerCounselingStatus, inquiryStartAt, inquiryEndAt 파라미터 필수' })
    }

    const apiPath = `/v2/providers/openapi/apis/api/v5/vendors/${keys.vendorCode}/callCenterInquiries`
    const params = { vendorId: keys.vendorCode, partnerCounselingStatus, inquiryStartAt, inquiryEndAt, pageNum, pageSize }
    const result = await callCoupangAPI('GET', apiPath, params, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] cc-inquiries 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── GET /api/coupang/cc-inquiry-detail?inquiryId= — 단건 조회 (경로에 vendorId 없음) ──
app.get('/api/coupang/cc-inquiry-detail', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const inquiryId = req.query.inquiryId
    if (!inquiryId) return res.status(400).json({ success: false, error: 'inquiryId 파라미터 필수' })

    const apiPath = `/v2/providers/openapi/apis/api/v5/vendors/callCenterInquiries/${inquiryId}`
    const result = await callCoupangAPI('GET', apiPath, null, keys.accessKey, keys.secretKey, null, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] cc-inquiry-detail 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── POST /api/coupang/cc-inquiry-reply — 문의 답변 ──
app.post('/api/coupang/cc-inquiry-reply', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { inquiryId, content, replyBy, parentAnswerId } = req.body
    if (!inquiryId || !content || !replyBy || !parentAnswerId) {
      return res.status(400).json({ success: false, error: 'inquiryId, content, replyBy, parentAnswerId 필수' })
    }
    const apiPath = `/v2/providers/openapi/apis/api/v4/vendors/${keys.vendorCode}/callCenterInquiries/${inquiryId}/replies`
    const result = await callCoupangAPI(
      'POST', apiPath, null,
      keys.accessKey, keys.secretKey,
      { vendorId: keys.vendorCode, inquiryId: String(inquiryId), content, replyBy, parentAnswerId: String(parentAnswerId) },
      keys.vendorCode,
    )
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] cc-inquiry-reply 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ── POST /api/coupang/cc-inquiry-confirm — 문의 확인 (TRANSFER) ──
app.post('/api/coupang/cc-inquiry-confirm', async (req, res) => {
  try {
    const keys = extractCoupangKeys(req)
    if (!keys) return res.status(401).json({ success: false, error: '쿠팡 API 키가 요청에 포함되지 않았습니다.' })

    const { inquiryId, confirmBy } = req.body
    if (!inquiryId || !confirmBy) {
      return res.status(400).json({ success: false, error: 'inquiryId, confirmBy 필수' })
    }
    const apiPath = `/v2/providers/openapi/apis/api/v4/vendors/${keys.vendorCode}/callCenterInquiries/${inquiryId}/confirms`
    const result = await callCoupangAPI('POST', apiPath, null, keys.accessKey, keys.secretKey, { confirmBy }, keys.vendorCode)
    res.json({ success: true, data: result })
  } catch (error) {
    console.error('[prod-server] cc-inquiry-confirm 오류:', error.message)
    res.status(500).json({ success: false, error: error.message })
  }
})

// ══════════════════════════════════════════════════════════════════
// QZ Tray 인증서 · 요청 서명 (라벨 인쇄) — qzSignProxy.ts 와 같은 로직
//   env QZ_CERTIFICATE / QZ_PRIVATE_KEY (\n 이스케이프 PEM). 개인키는 브라우저로 나가지 않는다.
//   인쇄 PC 의 QZ Tray 가 같은 인증서를 override.crt 로 신뢰하면 허용 창 없이 인쇄된다.
// ══════════════════════════════════════════════════════════════════

/** 클라이언트(utils/label/qzTray.ts)의 setSignatureAlgorithm('SHA512') 과 같아야 한다 */
const QZ_SIGN_ALGORITHM = 'RSA-SHA512'
/** 해시 문자열(64자) + 여유. 이보다 길면 정상 요청이 아니다 */
const QZ_MAX_REQUEST_LEN = 512

/** env 의 \n 이스케이프를 실제 개행으로 */
function readPem(raw) {
  if (!raw) return null
  return raw.replace(/\\n/g, '\n').trim()
}

const QZ_CERTIFICATE = readPem(process.env.QZ_CERTIFICATE)
const QZ_PRIVATE_KEY = (() => {
  const pem = readPem(process.env.QZ_PRIVATE_KEY)
  if (!pem) return null
  try {
    return crypto.createPrivateKey(pem)
  } catch (error) {
    console.error('[prod-server] QZ_PRIVATE_KEY 파싱 실패:', error.message)
    return null
  }
})()

// ── GET /api/qz/cert — 공개 인증서 (?download=1 → override.crt) ──
//   없으면 404 → 클라이언트는 익명 모드(허용 창이 뜸)로 동작
app.get('/api/qz/cert', (req, res) => {
  if (!QZ_CERTIFICATE) return res.status(404).send('QZ_CERTIFICATE 가 설정되지 않았습니다.')
  res.set('Content-Type', 'application/x-pem-file; charset=utf-8')
  res.set('Cache-Control', 'no-store')
  if (req.query.download === '1') {
    res.set('Content-Disposition', 'attachment; filename="override.crt"')
  }
  res.send(QZ_CERTIFICATE + '\n')
})

// ── POST /api/qz/sign — 요청 서명 (body: { request }) ───────────
app.post('/api/qz/sign', (req, res) => {
  try {
    if (!QZ_PRIVATE_KEY) {
      return res.status(404).json({ success: false, error: 'QZ_PRIVATE_KEY 가 설정되지 않았습니다.' })
    }
    const toSign = req.body && req.body.request
    if (typeof toSign !== 'string' || !toSign || toSign.length > QZ_MAX_REQUEST_LEN) {
      return res.status(400).json({ success: false, error: '서명할 요청 문자열이 올바르지 않습니다.' })
    }
    const signer = crypto.createSign(QZ_SIGN_ALGORITHM)
    signer.update(toSign, 'utf8')
    res.json({ success: true, signature: signer.sign(QZ_PRIVATE_KEY, 'base64') })
  } catch (error) {
    console.error('[prod-server] QZ 서명 오류:', error.message)
    res.status(500).json({ success: false, error: '서명 중 오류가 발생했습니다.' })
  }
})

// ══════════════════════════════════════════════════════════════════
// 고객문의 AI 답변 (OpenAI) — aiProxy.ts 와 같은 라우트
//   env OPENAI_API_KEY / OPENAI_MODEL. 프롬프트·검증·호출은 ai/inquiryReplyAi.js
// ══════════════════════════════════════════════════════════════════

const OPENAI_API_KEY = (process.env.OPENAI_API_KEY || '').trim()
const OPENAI_MODEL = (process.env.OPENAI_MODEL || '').trim()
if (!OPENAI_API_KEY) console.warn('[prod-server] OPENAI_API_KEY 가 없어 [AI 답변] 이 동작하지 않습니다.')

// ── POST /api/ai/inquiry-replies — body { items } → { success, data: drafts[] } ──
app.post('/api/ai/inquiry-replies', async (req, res) => {
  try {
    const data = await generateInquiryReplies({ apiKey: OPENAI_API_KEY, model: OPENAI_MODEL, items: req.body && req.body.items })
    res.json({ success: true, data })
  } catch (error) {
    const status = error instanceof AiRequestError ? error.status : 500
    console.error('[prod-server] AI 답변 생성 오류:', error.message)
    res.status(status).json({ success: false, error: error.message || 'AI 답변 생성 중 오류가 발생했습니다.' })
  }
})

// ══════════════════════════════════════════════════════════════════
// 개인주문 자동 주문 — 정해 둔 요일 · 시각에 서버가 실행 (화면이 꺼져 있어도)
//   주문 업데이트 → 바코드 연결 → 결제완료 전부 주문확인 → 미주문(− 창고 재고) → 자동 카트 → Purchase Agent
//   · 코드는 src/server/autoOrder/ (TS) — `npm run build` 가 dist-server/autoOrder.cjs 로 묶는다
//     (규칙을 화면과 같은 코드 src/shared/* 로 쓰기 위해 TS 로 두었다)
//   · 설정 · 실행 기록은 화면이 DB 를 직접 읽고 쓴다 (si_auto_order_settings · si_auto_order_runs)
//   · 이 서버가 받는 것은 [지금 실행] 하나 — 계정은 로그인 세션(req.siSession)에서 읽는다
//   · 개발 서버(autoOrderProxy.ts)에는 실행 기능이 없다 (안내만) — 쿠팡은 이 서버의 주소만 받는다
//   · 환경변수: PURCHASE_AGENT_URL · AUTO_ORDER_SECRET (없으면 카트만 만들고 넘기지 않는다)
// ══════════════════════════════════════════════════════════════════

/** 자동 주문의 쿠팡 요청 제한 시간 — X-EXTENDED-TIMEOUT(90초)보다 조금 길게 */
const AUTO_ORDER_COUPANG_TIMEOUT_MS = 120000

/** 묶음(dist-server)을 불러 자동 주문을 만든다 — 묶음이 없으면 null (사이트는 그대로 뜬다) */
function loadAutoOrder() {
  let createAutoOrder
  try {
    ;({ createAutoOrder } = require('../../dist-server/autoOrder.cjs'))
  } catch (error) {
    console.error('[prod-server] 자동 주문 묶음(dist-server/autoOrder.cjs)을 불러오지 못해 자동 주문이 꺼집니다:', error.message)
    return null
  }
  const timeout = () => AbortSignal.timeout(AUTO_ORDER_COUPANG_TIMEOUT_MS)
  return createAutoOrder({
    env: process.env,
    coupang: {
      ordersheets: (keys, params) => coupangOrdersheets(keys, params, timeout()),
      returnRequests: (keys, params) => coupangReturnRequests(keys, params, timeout()),
      acknowledge: (keys, shipmentBoxIds) => coupangAcknowledge(keys, shipmentBoxIds, timeout()),
    },
    log: console,
  })
}

const autoOrder = loadAutoOrder()

// ── POST /api/auto-order/run — 로그인한 계정의 자동 주문을 지금 한 번 ──
app.post('/api/auto-order/run', (req, res) => {
  if (!autoOrder) {
    return res.status(503).json({ success: false, message: '서버에 자동 주문 기능이 준비되지 않았습니다.' })
  }
  autoOrder.handleRunNow(req, res)
})

// ══════════════════════════════════════════════════════════════════
// 개선 요청 챗봇 — 로그인한 계정의 토큰 발급 (reqbot/reqbotToken.js)
//   REQBOT_URL · REQBOT_SECRET 이 없으면 503 → 화면에 버튼이 생기지 않는다
// ══════════════════════════════════════════════════════════════════

app.all(REQBOT_TOKEN_PATH, createReqbotTokenHandler(readReqbotConfig(process.env)))

// ══════════════════════════════════════════════════════════════════
// 정적 파일 서빙 + SPA fallback
// ══════════════════════════════════════════════════════════════════

app.use(express.static(DIST_DIR))

// SPA: /api 이외 모든 GET → index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(DIST_DIR, 'index.html'))
})

// ══════════════════════════════════════════════════════════════════
// 서버 시작
// ══════════════════════════════════════════════════════════════════

app.listen(PORT, () => {
  console.log(`[prod-server] 서버 시작: http://localhost:${PORT}`)
  // 정해 둔 시각 지켜보기 — 서버가 뜬 뒤에 시작한다
  if (autoOrder) autoOrder.start()
})
