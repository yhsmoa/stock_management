/* ================================================================
   자동 주문 — Purchase Agent 에 자동 카트 넘기기 (서버 → 서버)
   - 재고관리 서버가 만든 자동 카트를 Purchase Agent 서버가 이어서 처리한다:
       불러오기('모두' 기준) → 정상 줄은 주문대기로 · 나머지는 '확인 필요' 카트로
     그 규칙은 Purchase Agent 가 갖고 있다 — 이 파일은 "이 카트를 처리해 달라" 고 부르기만 한다.
   - 주소 : POST {PURCHASE_AGENT_URL}/api/auto-order/personal-cart
   - 확인 : 두 서버가 같이 아는 값(AUTO_ORDER_SECRET)을 헤더로 보낸다 (사람의 로그인 쿠키가 아니다)
   - 연결 설정이 없으면 넘기지 않는다(SKIPPED) — 카트는 장바구니에 남고 사람이 평소처럼 처리하면 된다.
   - 응답을 못 받으면 '됐는지 모름' 이다 — 다시 보내지 않는다 (같은 카트를 두 번 처리시키지 않는다).
   ================================================================ */

import type { AutoOrderHandoffResult } from '../../shared/autoOrderRules'

// ── 상수 — Purchase Agent 쪽 라우트와 같아야 한다 ────────────────────
const HANDOFF_PATH = '/api/auto-order/personal-cart'
const SECRET_HEADER = 'x-auto-order-secret'
/** 두 서버가 같이 아는 값의 최소 길이 — 짧은 값은 설정하지 않은 것으로 본다 */
const SECRET_MIN_LEN = 32
/** 처리 제한 시간 — 불러오기는 카트 줄 수만큼 주문 이력을 읽는다 */
const HANDOFF_TIMEOUT_MS = 180_000

export interface PurchaseAgentConfig {
  /** 예: https://purchase.up.railway.app (끝의 / 없이) */
  baseUrl: string
  secret: string
}

/** 환경변수 → 연결 설정 (둘 중 하나라도 없거나 값이 짧으면 null = 넘기지 않음) */
export function readPurchaseAgentConfig(env: Record<string, string | undefined>): PurchaseAgentConfig | null {
  const baseUrl = (env.PURCHASE_AGENT_URL ?? '').trim().replace(/\/+$/, '')
  const secret = (env.AUTO_ORDER_SECRET ?? '').trim()
  if (!baseUrl || secret.length < SECRET_MIN_LEN) return null
  if (!/^https?:\/\//i.test(baseUrl)) return null
  return { baseUrl, secret }
}

/** 자동 카트 처리 요청 — 결과를 그대로 돌려준다 (throw 하지 않는다) */
export async function handoffAutoCart(
  config: PurchaseAgentConfig | null,
  input: { orderUserId: string; cartId: string },
): Promise<AutoOrderHandoffResult> {
  if (!config) {
    return {
      status: 'SKIPPED',
      message: 'Purchase Agent 연결 설정(PURCHASE_AGENT_URL · AUTO_ORDER_SECRET)이 없어 넘기지 않았습니다. 카트는 장바구니에 있습니다.',
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HANDOFF_TIMEOUT_MS)
  try {
    const response = await fetch(`${config.baseUrl}${HANDOFF_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [SECRET_HEADER]: config.secret },
      body: JSON.stringify({ userId: input.orderUserId, cartId: input.cartId }),
      signal: controller.signal,
    })
    const text = await response.text()
    let body: any = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = null
    }

    if (!response.ok || !body?.success) {
      const reason = body?.message ?? `HTTP ${response.status}`
      return { status: 'FAILED', message: `Purchase Agent 가 처리하지 못했습니다: ${reason}` }
    }

    const data = body.data ?? {}
    // 사유별 줄 수 — 많은 것부터
    const reasonCounts = Object.entries((data.reviewReasonCounts ?? {}) as Record<string, unknown>)
      .map(([reason, count]) => [reason, Number(count) || 0] as const)
      .sort((a, b) => b[1] - a[1])
    return {
      status: 'DONE',
      normalCartName: data.normalCartName ?? null,
      normalLines: Number(data.normalLines ?? 0),
      reviewCartName: data.reviewCartName ?? null,
      reviewLines: Number(data.reviewLines ?? 0),
      reviewReasons: reasonCounts.map(([reason, count]) => `${reason} ${count}`).join(' · ') || undefined,
      // Purchase Agent 가 따로 알리는 것 (예: 나눌 수 없어 주문하지 않음)
      message: typeof data.notice === 'string' && data.notice ? data.notice : undefined,
    }
  } catch (err: any) {
    const timedOut = err?.name === 'AbortError'
    return {
      status: 'FAILED',
      message: timedOut
        ? 'Purchase Agent 의 응답을 제때 받지 못했습니다. 처리됐을 수 있으니 Purchase Agent 장바구니에서 확인해 주세요.'
        : `Purchase Agent 에 닿지 못했습니다: ${err?.message ?? '알 수 없는 오류'}`,
    }
  } finally {
    clearTimeout(timer)
  }
}
