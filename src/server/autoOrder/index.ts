/* ================================================================
   자동 주문 — 서버 진입점 (운영 서버 prodServer.js 가 불러 쓴다)
   - 이 폴더(TS)는 `npm run build` 때 scripts/build-server.mjs 가 dist-server/autoOrder.cjs 로 묶는다.
     prodServer.js(CJS)는 그 묶음을 require 한다 — 규칙(src/shared/*)을 화면과 같은 코드로 쓰기 위해서다.
   - 하는 일
       · 30초마다 설정(si_auto_order_settings)을 보고, 실행할 칸이 된 계정을 차례로 돌린다
       · POST /api/auto-order/run — 로그인한 계정을 지금 한 번 돌린다 ([자동 설정] › [지금 실행])
   - 개발 서버(Vite)에서는 돌지 않는다. 쿠팡은 등록된 주소(Railway)만 받고,
     개발 PC 가 운영 DB 에 대고 주문확인 · 장바구니를 만들면 안 되기 때문이다 (autoOrderProxy.ts 가 안내만 한다).
   - 같은 계정이 두 번 겹쳐 돌지 않는 것은 DB 의 유일 조건이 보장한다 (autoOrderStore.insertRun).
   - 실패로 끝난 예약 실행(끊김 포함)은 간격을 두고 몇 번 더 돌린다 (autoOrderRules.canStartSlot).
   ================================================================ */

import { readGatewayConfig } from '../auth/dbGateway'
import {
  AUTO_ORDER_STARTED_BY,
  AUTO_ORDER_STEPS,
  canStartSlot,
  dueSlotAt,
} from '../../shared/autoOrderRules'
import { runAutoOrder, type AutoOrderContext, type AutoOrderLogger, type CoupangOrderApi } from './autoOrderRunner'
import {
  createServerDb,
  failStaleRuns,
  fetchEnabledSettings,
  fetchSetting,
  fetchSlotAttempts,
  insertRun,
} from './autoOrderStore'
import { readPurchaseAgentConfig } from './purchaseAgentClient'

// ── 상수 ──────────────────────────────────────────────────────────
/** 설정을 확인하는 간격 */
const TICK_MS = 30_000

export interface AutoOrderDeps {
  env: Record<string, string | undefined>
  /** 쿠팡 발주서 · 반품요청 · 주문확인 호출 (prodServer.js 의 프록시 라우트와 같은 함수) */
  coupang: CoupangOrderApi
  log?: AutoOrderLogger
}

export interface AutoOrderService {
  /** 정해 둔 시각 지켜보기 시작 (설정이 모자라면 아무것도 하지 않는다) */
  start: () => void
  stop: () => void
  /** Express 라우트 핸들러 — POST /api/auto-order/run */
  handleRunNow: (req: any, res: any) => void
}

export function createAutoOrder(deps: AutoOrderDeps): AutoOrderService {
  const log: AutoOrderLogger = deps.log ?? console
  const gateway = readGatewayConfig(deps.env)

  // ── DB 연결 — 메인 DB 가 없으면 기능 전체가 꺼진다 ──
  const mainReady = Boolean(gateway.main.url && gateway.main.key)
  const orderReady = Boolean(gateway.order.url && gateway.order.key)
  const ctx: AutoOrderContext | null = mainReady
    ? {
        db: createServerDb(gateway.main.url, gateway.main.key),
        orderDb: orderReady ? createServerDb(gateway.order.url, gateway.order.key) : null,
        coupang: deps.coupang,
        purchaseAgent: readPurchaseAgentConfig(deps.env),
        log,
      }
    : null

  if (!ctx) log.warn('[auto-order] SUPABASE_URL / SUPABASE_SECRET_KEY 가 없어 자동 주문이 꺼집니다.')
  else if (!ctx.orderDb) log.warn('[auto-order] 주문 DB 설정이 없어 자동 주문은 사전 점검에서 멈춥니다.')
  else if (!ctx.purchaseAgent) log.warn('[auto-order] PURCHASE_AGENT_URL / AUTO_ORDER_SECRET 이 없어 카트를 만든 뒤 Purchase Agent 로 넘기지 않습니다.')

  // ══════════════════════════════════════════════════════════════
  // 정해 둔 시각 지켜보기
  //   한 번의 확인(tick)이 끝나기 전에는 다음 확인을 시작하지 않는다.
  //   계정은 차례로 돌린다 — 쿠팡 · DB 에 한꺼번에 몰리지 않게.
  // ══════════════════════════════════════════════════════════════

  let timer: ReturnType<typeof setInterval> | null = null
  let ticking = false
  /** 같은 오류를 30초마다 다시 찍지 않는다 (예: 표를 아직 만들지 않음) */
  let lastTickError = ''

  async function tick(context: AutoOrderContext): Promise<void> {
    if (ticking) return
    ticking = true
    try {
      const now = Date.now()
      await failStaleRuns(context.db, now)
      const settings = await fetchEnabledSettings(context.db)
      for (const listed of settings) {
        if (!dueSlotAt(listed, Date.now())) continue
        // 앞 계정이 도는 동안(몇 분) 이 계정의 설정이 꺼지거나 시각이 바뀌었을 수 있다 — 시작 직전에 다시 읽는다
        const setting = await fetchSetting(context.db, listed.user_id)
        const slot = setting ? dueSlotAt(setting, Date.now()) : null
        if (!setting || !slot) continue
        // 이 칸을 이미 돌렸으면 건너뛴다. 실패로 끝난 칸은 간격을 두고 몇 번 더 돌린다 (canStartSlot)
        const attempts = await fetchSlotAttempts(context.db, setting.user_id, slot)
        if (!canStartSlot(attempts, Date.now())) continue
        // 그사이 다른 실행이 끼어들었으면(같은 칸 · 그 계정이 실행 중) null — 건너뛴다
        const runId = await insertRun(context.db, {
          userId: setting.user_id,
          startedBy: AUTO_ORDER_STARTED_BY.SCHEDULE,
          scheduledFor: slot,
          step: AUTO_ORDER_STEPS.PREFLIGHT,
        })
        if (!runId) continue
        await runAutoOrder(context, runId, setting.user_id)
      }
      lastTickError = ''
    } catch (err: any) {
      const message = String(err?.message ?? err)
      if (message !== lastTickError) log.error('[auto-order] 설정 확인 중 오류:', message)
      lastTickError = message
    } finally {
      ticking = false
    }
  }

  function start(): void {
    if (!ctx || timer) return
    timer = setInterval(() => { void tick(ctx) }, TICK_MS)
    log.info('[auto-order] 자동 주문 지켜보기 시작 (30초 간격)')
  }

  function stop(): void {
    if (timer) clearInterval(timer)
    timer = null
  }

  // ══════════════════════════════════════════════════════════════
  // POST /api/auto-order/run — 로그인한 계정을 지금 한 번
  //   누구의 계정인지는 요청 본문이 아니라 로그인 세션에서 읽는다 (게이트웨이가 req.siSession 에 싣는다).
  //   실행은 뒤에서 돌고, 응답은 바로 준다 — 화면은 실행 기록을 다시 읽어 진행을 본다.
  // ══════════════════════════════════════════════════════════════

  function handleRunNow(req: any, res: any): void {
    const userId: string | undefined = req?.siSession?.uid
    if (!userId) {
      res.status(401).json({ success: false, message: '로그인이 필요합니다.' })
      return
    }
    if (!ctx) {
      res.status(503).json({ success: false, message: '서버에 DB 설정이 없어 자동 주문을 실행할 수 없습니다.' })
      return
    }

    const begin = async () => {
      await failStaleRuns(ctx.db, Date.now(), userId)
      const runId = await insertRun(ctx.db, {
        userId,
        startedBy: AUTO_ORDER_STARTED_BY.MANUAL,
        scheduledFor: null,
        step: AUTO_ORDER_STEPS.PREFLIGHT,
      })
      if (!runId) {
        res.status(409).json({ success: false, code: 'ALREADY_RUNNING', message: '이 계정의 자동 주문이 이미 실행 중입니다.' })
        return
      }
      res.json({ success: true, runId })
      // 응답을 보낸 뒤에 돈다 — 실패도 실행 기록으로 끝난다 (runAutoOrder 는 throw 하지 않는다)
      void runAutoOrder(ctx, runId, userId)
    }

    begin().catch((err: any) => {
      log.error('[auto-order] 지금 실행 시작 실패:', err?.message)
      if (!res.headersSent) res.status(500).json({ success: false, message: err?.message ?? '실행을 시작하지 못했습니다.' })
    })
  }

  return { start, stop, handleRunNow }
}
