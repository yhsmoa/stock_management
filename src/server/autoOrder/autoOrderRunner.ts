/* ================================================================
   자동 주문 — 실행 1회 (서버 전용)
   - 계정 하나에 대해 아래 단계를 차례로 한다. 사람이 개인주문 화면에서 하던 일과 같은 규칙이다.
       ① 사전 점검          계정 · 쿠팡 키 · 주문 계정 · 주문 DB 칸 — 쿠팡에 손대기 전에
       ② 쿠팡 주문 업데이트   [업데이트] › 주문 업데이트 (발주서 + 출고중지/반품 → 저장)
       ③ 바코드 연결         [업데이트] › 바코드 연결
       ④ 주문확인            결제완료 전부 → 상품준비중
       ⑤ 미주문 고르기       상품준비중의 미주문 줄 − 창고 재고
       ⑥ 장바구니 만들기     주문 DB 에 '<날짜> 개인주문 자동' 카트
       ⑦ Purchase Agent 처리 불러오기 → 정상 줄은 그 카트에 · 나머지는 확인 필요 카트 (둘 다 장바구니에 남는다)
   - 규칙의 본체는 src/shared/* (화면과 공용). 이 파일은 순서 · 멈출 조건 · 기록만 맡는다.
   - 사람이 없으므로 화면이 묻던 것은 이렇게 한다:
       · "삭제 대상이 많습니다. 그래도 저장할까요?"  → 저장하지 않고 그 회차를 멈춘다
       · 송장 PDF · 운송장 · 비고 정리               → 하지 않는다 (사람이 [주문 업데이트] 할 때 정리된다)
   - 되돌릴 수 없는 일의 순서: 주문확인(④)은 쿠팡에서 되돌릴 수 없고, 카트(⑥)는 그 뒤에 만든다.
     ④ 뒤에 실패해도 다음 실행이 남은 미주문 줄을 그대로 다시 고른다(이미 카트에 담긴 줄은 빠진다).
   ================================================================ */

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  AUTO_ORDER_RUN_STATUS,
  AUTO_ORDER_STEPS,
  kstDateOf,
  nextAutoCartName,
  autoCartBaseName,
  personalCartItemOf,
  pickComposition,
  planAutoOrder,
  type AutoOrderResult,
  type AutoOrderRunStatus,
} from '../../shared/autoOrderRules'
import {
  barcodeLinkTargets,
  fetchRgItemsWithBarcodeWith,
  matchBarcodes,
  saveBarcodesWith,
} from '../../shared/barcodeMatchingCore'
import { fetchFulfillmentDataWith, fetchOrderCartKeysWith } from '../../shared/orderFulfillmentCore'
import {
  ORDER_STATUS,
  acknowledgeOrdersWith,
  fetchAllOrdersheetsWith,
  fetchAllReturnRequestsWith,
  fetchPersonalOrdersStrictWith,
  mapOrderToRows,
  markOrdersInstructWith,
  savePersonalOrdersWith,
} from '../../shared/personalOrderCore'
import {
  CartNameTakenError,
  assertAutoCartColumns,
  createAutoCart,
  fetchAvailableStockByBarcode,
  fetchCartNamesStartingWith,
  fetchLabelInfo,
  fetchUser,
  insertCartItems,
  removeAutoCart,
  touchRun,
  updateRun,
} from './autoOrderStore'
import { handoffAutoCart, type PurchaseAgentConfig } from './purchaseAgentClient'

// ── 상수 ──────────────────────────────────────────────────────────
/** 실행 중 표시(heartbeat) 갱신 간격 */
const HEARTBEAT_MS = 30_000
/** 중복 검사에 쓰는 카트 상태 — 장바구니(NEW) · 주문대기(ORDER). 화면의 전송 전 중복 검사와 같다 */
const PENDING_CART_STATUSES = ['NEW', 'ORDER']
/** 카트 이름이 겹쳤을 때 다시 고르는 횟수 */
const CART_NAME_RETRIES = 3
/** 알림 문구에 싣는 사유 줄 수 */
const WARNING_SAMPLE = 5

// ══════════════════════════════════════════════════════════════════
// 쿠팡 호출 — 서버(prodServer.js)가 넘겨준다
//   경로 · 서명은 prodServer.js 한 곳에 있다 (쿠팡 프록시 라우트와 같은 함수를 쓴다).
//   결과는 쿠팡 응답 본문 그대로, 닿지 못하면 throw.
// ══════════════════════════════════════════════════════════════════

export interface CoupangKeys {
  accessKey: string
  secretKey: string
  vendorCode: string
}

export interface CoupangOrderApi {
  ordersheets: (keys: CoupangKeys, params: Record<string, string>) => Promise<any>
  returnRequests: (keys: CoupangKeys, params: Record<string, string>) => Promise<any>
  acknowledge: (keys: CoupangKeys, shipmentBoxIds: number[]) => Promise<any>
}

export interface AutoOrderLogger {
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

export interface AutoOrderContext {
  /** 메인 DB */
  db: SupabaseClient
  /** 주문 DB (설정이 없으면 null — 자동 주문을 할 수 없다) */
  orderDb: SupabaseClient | null
  coupang: CoupangOrderApi
  purchaseAgent: PurchaseAgentConfig | null
  log: AutoOrderLogger
}

/** 멈춰야 하는 사유 — 문구를 그대로 실행 기록에 남긴다 */
class AutoOrderStop extends Error {}

// ══════════════════════════════════════════════════════════════════
// 실행 1회
//   이미 만들어진 실행 기록(runId, RUNNING)을 받아 끝까지 돌리고 결과를 그 행에 적는다.
//   밖으로 throw 하지 않는다 — 실패도 기록으로 끝난다.
// ══════════════════════════════════════════════════════════════════

export async function runAutoOrder(ctx: AutoOrderContext, runId: string, userId: string): Promise<void> {
  const { db, log } = ctx
  const result: AutoOrderResult = {}
  const warnings: string[] = []
  let cart: { id: string; name: string } | null = null

  // ── 실행 중 표시 — 30초마다 (실패해도 실행은 계속) ──
  const heartbeat = setInterval(() => {
    touchRun(db, runId).catch((err) => log.warn('[auto-order] 실행 중 표시 갱신 실패:', err?.message))
  }, HEARTBEAT_MS)

  const enter = async (step: string) => {
    log.info(`[auto-order] ${userId} — ${step}`)
    await updateRun(db, runId, { step, result: withWarnings(result, warnings) })
  }

  const finish = async (status: AutoOrderRunStatus, message: string | null) => {
    try {
      await updateRun(db, runId, {
        status,
        step: AUTO_ORDER_STEPS.DONE,
        message,
        cart_id: cart?.id ?? null,
        cart_name: cart?.name ?? null,
        result: withWarnings(result, warnings),
        finished_at: new Date().toISOString(),
      })
    } catch (err: any) {
      // 끝을 적지 못했다 — 실행 중 표시가 끊기면 다음 확인 때 '끊김' 으로 정리된다
      log.error('[auto-order] 실행 결과 기록 실패:', err?.message)
    }
  }

  try {
    // ── ① 사전 점검 ────────────────────────────────────────────
    await enter(AUTO_ORDER_STEPS.PREFLIGHT)
    const user = await fetchUser(db, userId)
    if (!user) throw new AutoOrderStop('계정을 찾을 수 없습니다.')
    if (!user.coupang_access_key || !user.coupang_secret_key || !user.vendor_id) {
      throw new AutoOrderStop('쿠팡 API 키가 설정되지 않은 계정입니다.')
    }
    if (!user.order_user_id) throw new AutoOrderStop('주문 계정(order_user_id)이 연결되지 않은 계정입니다.')
    const orderDb = ctx.orderDb
    if (!orderDb) throw new AutoOrderStop('서버에 주문 DB 설정이 없습니다. (ORDER_SUPABASE_URL · ORDER_SUPABASE_SECRET_KEY)')
    await assertAutoCartColumns(orderDb)

    const orderUserId = user.order_user_id
    const keys: CoupangKeys = {
      accessKey: user.coupang_access_key,
      secretKey: user.coupang_secret_key,
      vendorCode: user.vendor_id,
    }

    // ── ② 쿠팡 주문 업데이트 ────────────────────────────────────
    await enter(AUTO_ORDER_STEPS.SYNC)
    const apiData = await fetchAllOrdersheetsWith((params) => ctx.coupang.ordersheets(keys, params))
    const releaseStopSet = await fetchAllReturnRequestsWith((params) => ctx.coupang.returnRequests(keys, params))
    const apiRows = mapOrderToRows(apiData, keys.vendorCode, userId, releaseStopSet)

    const saved = await savePersonalOrdersWith(db, apiRows, userId)
    if (saved.needsPruneConfirm) {
      const { toDelete, existing } = saved.needsPruneConfirm
      throw new AutoOrderStop(
        `기존 주문 ${existing}건 중 ${toDelete}건이 이번 쿠팡 조회에 없습니다. 조회가 일부만 됐을 수 있어 저장하지 않고 멈췄습니다. `
        + '개인주문 화면에서 [주문 업데이트] 로 확인해 주세요.',
      )
    }
    if (!saved.success) throw new AutoOrderStop(`주문 저장 실패: ${saved.error ?? '알 수 없는 오류'}`)
    result.synced = saved.count
    result.pruned = saved.pruned
    if (saved.pruneErrors > 0) warnings.push(`지난 주문 ${saved.pruneErrors}건을 정리하지 못했습니다.`)

    let orders = await fetchPersonalOrdersStrictWith(db, userId)

    // ── ③ 바코드 연결 ──────────────────────────────────────────
    await enter(AUTO_ORDER_STEPS.BARCODE)
    const barcodeTargets = barcodeLinkTargets(orders)
    result.barcodeTargets = barcodeTargets.length
    result.barcodeLinked = 0
    if (barcodeTargets.length > 0) {
      const rgItems = await fetchRgItemsWithBarcodeWith(db, userId)
      const matches = matchBarcodes(barcodeTargets, rgItems)
      if (matches.size > 0) {
        const linked = await saveBarcodesWith(db, matches, userId)
        result.barcodeLinked = linked.updated
        if (linked.errors.length > 0) warnings.push(`바코드 ${linked.errors.length}건을 저장하지 못했습니다.`)
        // 저장된 값 그대로 이어 가기 위해 다시 읽는다 (실패한 줄은 빈 바코드로 남는다)
        orders = await fetchPersonalOrdersStrictWith(db, userId)
      }
    }

    // ── ④ 주문확인 (결제완료 전부 → 상품준비중) ──────────────────
    await enter(AUTO_ORDER_STEPS.ACKNOWLEDGE)
    const acceptBoxIds = Array.from(new Set(
      orders.filter((r) => r.status === ORDER_STATUS.ACCEPT).map((r) => r.shipment_box_id),
    ))
    result.ackTargets = acceptBoxIds.length
    result.ackSucceeded = 0
    result.ackFailed = 0
    result.ackUnknown = 0
    if (acceptBoxIds.length > 0) {
      const ack = await acknowledgeOrdersWith((ids) => ctx.coupang.acknowledge(keys, ids), acceptBoxIds)
      result.ackSucceeded = ack.succeededIds.length
      result.ackFailed = ack.failed.length
      result.ackUnknown = ack.unknownIds.length

      if (ack.succeededIds.length > 0) {
        await markOrdersInstructWith(db, ack.succeededIds, userId)
        const done = new Set(ack.succeededIds)
        orders = orders.map((r) => (done.has(r.shipment_box_id) ? { ...r, status: ORDER_STATUS.INSTRUCT } : r))
      }
      if (ack.failed.length > 0) {
        const sample = ack.failed.slice(0, WARNING_SAMPLE).map((f) => `${f.shipmentBoxId}: ${f.message}`).join(' / ')
        warnings.push(`주문확인 ${ack.failed.length}묶음을 쿠팡이 거절했습니다 — ${sample}`)
      }
      if (ack.unknownIds.length > 0) {
        const reason = ack.errors.slice(0, 1).join('')
        warnings.push(`주문확인 ${ack.unknownIds.length}묶음은 결과를 확인하지 못했습니다${reason ? ` — ${reason}` : ''}`)
      }
    }

    // ── ⑤ 미주문 고르기 (− 창고 재고) ────────────────────────────
    await enter(AUTO_ORDER_STEPS.SELECT)
    const orderIds = Array.from(new Set(orders.map((r) => r.order_id).filter(Boolean)))
    const [fulfillment, cartKeys, stockByBarcode] = await Promise.all([
      fetchFulfillmentDataWith(orderDb, orderIds, orderUserId),
      fetchOrderCartKeysWith(orderDb, orderIds, orderUserId, PENDING_CART_STATUSES),
      fetchAvailableStockByBarcode(db, userId),
    ])
    const plan = planAutoOrder({
      rows: orders,
      maps: {
        aggMap: fulfillment.aggMap,
        itemAggMap: fulfillment.itemAggMap,
        orderItemsMap: fulfillment.orderItemsMap,
        cartKeys,
      },
      stockByBarcode,
    })
    result.unorderedLines = plan.unorderedLines
    result.stockCoveredLines = plan.stockCoveredLines
    result.stockUsedQty = plan.stockUsedQty
    result.cartLines = plan.lines.length
    result.cartQty = plan.lines.reduce((sum, line) => sum + line.orderQty, 0)
    result.noBarcodeLines = plan.noBarcodeLines

    if (plan.lines.length === 0) {
      const message = plan.unorderedLines === 0
        ? '보낼 미주문 상품이 없습니다.'
        : `미주문 ${plan.unorderedLines}줄이 모두 창고 재고로 채워져 주문하지 않았습니다.`
      await finish(statusOf(warnings, null), messageOf(message, warnings))
      return
    }

    // ── ⑥ 장바구니 만들기 ───────────────────────────────────────
    await enter(AUTO_ORDER_STEPS.CART)
    const labelInfo = await fetchLabelInfo(
      db,
      userId,
      plan.lines.map((line) => line.row.barcode ?? ''),
      plan.lines.map((line) => line.row.vendor_item_id ?? ''),
    )
    cart = await createCartWithFreeName(orderDb, orderUserId)
    const createdCart = cart
    try {
      await insertCartItems(orderDb, plan.lines.map((line, index) => {
        const barcode = (line.row.barcode ?? '').trim()
        const manual = barcode ? labelInfo.manualByBarcode.get(barcode) : undefined
        return personalCartItemOf({
          row: line.row,
          orderQty: line.orderQty,
          orderUserId,
          cartId: createdCart.id,
          cartName: createdCart.name,
          cartSeq: index + 1,
          composition: pickComposition(manual?.composition, labelInfo.coupangByOptionId.get(line.row.vendor_item_id ?? '')),
          recommendedAge: (manual?.recommended_age ?? '').trim() || null,
        })
      }))
    } catch (err: any) {
      // 줄을 다 넣지 못했다 — 반쯤 찬 카트를 남기지 않는다
      cart = null
      try {
        await removeAutoCart(orderDb, orderUserId, createdCart.id)
      } catch (cleanupErr: any) {
        throw new AutoOrderStop(
          `${err?.message ?? '카트 줄 저장 실패'} — 만들다 만 카트 "${createdCart.name}" 를 지우지 못했습니다(${cleanupErr?.message}). `
          + 'Purchase Agent 장바구니에서 이 카트를 지워 주세요.',
        )
      }
      throw err
    }

    // ── ⑦ Purchase Agent 처리 ──────────────────────────────────
    await enter(AUTO_ORDER_STEPS.HANDOFF)
    await updateRun(db, runId, { cart_id: cart.id, cart_name: cart.name })
    const handoff = await handoffAutoCart(ctx.purchaseAgent, { orderUserId, cartId: cart.id })
    result.handoff = handoff
    // 넘기지 못했으면(SKIPPED · FAILED) 사유를 알린다
    if (handoff.message) warnings.push(handoff.message)

    //   세트 상품은 불러오기에서 구성품 줄이 늘어난다 — 정상 + 확인 필요 줄 수가 보낸 줄 수보다 많을 수 있다
    //   두 카트 모두 장바구니에 남는다 ([주문] 은 사람이 Purchase Agent 에서 누른다)
    const reviewLines = handoff.reviewLines ?? 0
    const summary = handoff.status === 'DONE'
      ? `${plan.lines.length}줄을 장바구니에 담았습니다 — 정상 ${handoff.normalLines ?? 0}줄`
        + (handoff.normalCartName ? ` ("${handoff.normalCartName}")` : '')
        + (reviewLines > 0 ? ` · 확인 필요 ${reviewLines}줄 ("${handoff.reviewCartName ?? ''}")` : '')
        + (reviewLines > 0 && handoff.reviewReasons ? `\n확인 필요 사유: ${handoff.reviewReasons}` : '')
      : `${plan.lines.length}줄을 "${cart.name}" 카트에 담았습니다.`
    await finish(statusOf(warnings, handoff.status), messageOf(summary, warnings))
  } catch (err: any) {
    const reason = err instanceof AutoOrderStop ? err.message : `오류: ${err?.message ?? '알 수 없는 오류'}`
    if (!(err instanceof AutoOrderStop)) log.error('[auto-order] 실행 실패:', err)
    // 카트를 만든 뒤에 멈췄다면 그 카트는 남아 있다 — '일부만 됨' 으로 알린다
    const status = cart ? AUTO_ORDER_RUN_STATUS.PARTIAL : AUTO_ORDER_RUN_STATUS.FAILED
    const prefix = cart ? `"${cart.name}" 카트는 만들었지만 그 뒤에 멈췄습니다. ` : ''
    await finish(status, messageOf(`${prefix}${reason}`, warnings))
  } finally {
    clearInterval(heartbeat)
  }
}

// ══════════════════════════════════════════════════════════════════
// 헬퍼
// ══════════════════════════════════════════════════════════════════

/** 그날의 자동 카트를 겹치지 않는 이름으로 만든다 (그사이 같은 이름이 생기면 다시 고른다) */
async function createCartWithFreeName(
  orderDb: SupabaseClient,
  orderUserId: string,
): Promise<{ id: string; name: string }> {
  const kstDate = kstDateOf(Date.now())
  for (let attempt = 0; attempt < CART_NAME_RETRIES; attempt += 1) {
    const existing = await fetchCartNamesStartingWith(orderDb, orderUserId, autoCartBaseName(kstDate))
    const name = nextAutoCartName(kstDate, existing)
    try {
      return { id: await createAutoCart(orderDb, orderUserId, name), name }
    } catch (err) {
      if (!(err instanceof CartNameTakenError)) throw err
    }
  }
  throw new AutoOrderStop('카트 이름이 계속 겹쳐 카트를 만들지 못했습니다.')
}

/** 알릴 것이 있으면 result 에 싣는다 */
function withWarnings(result: AutoOrderResult, warnings: string[]): AutoOrderResult {
  return warnings.length > 0 ? { ...result, warnings: [...warnings] } : { ...result }
}

/** 끝 상태 — 알릴 것이 없고 Purchase Agent 까지 끝났으면(또는 보낼 것이 없었으면) 성공 */
function statusOf(warnings: string[], handoff: 'DONE' | 'SKIPPED' | 'FAILED' | null): AutoOrderRunStatus {
  if (warnings.length > 0) return AUTO_ORDER_RUN_STATUS.PARTIAL
  if (handoff !== null && handoff !== 'DONE') return AUTO_ORDER_RUN_STATUS.PARTIAL
  return AUTO_ORDER_RUN_STATUS.SUCCESS
}

/** 기록에 남길 문구 — 요약 + 알릴 것 */
function messageOf(summary: string, warnings: string[]): string {
  return warnings.length > 0 ? `${summary}\n${warnings.map((w) => `· ${w}`).join('\n')}` : summary
}
