/* ================================================================
   개인주문 자동 주문 — 규칙 (순수 함수 · 화면과 서버 공용)
   - 언제 도는가(요일 · 시각 → 실행 칸), 무엇을 보내는가(미주문 줄 − 창고 재고),
     카트 이름 · 카트 줄 모양을 이 파일 한 곳에서 정한다.
   - 서버(src/server/autoOrder)가 이 규칙으로 실행하고, 화면([자동 설정])이 같은 규칙으로
     '다음 실행' 을 보여 준다. DB 값 목록은 docs/sql/2026-12-29_si_auto_order.sql 과 같아야 한다.
   - 이 파일은 DB · 쿠팡 · 브라우저 값을 직접 쓰지 않는다 (입력을 받아 계산만 한다).
   ================================================================ */

import { isRealComposition } from '../renderer/services/coupangNotices'
import { extraShipQtyOf, isExtraShipPending, isPreInvoiceStatus } from '../renderer/services/extraShipmentService'
import { deriveFulfillmentState, type FulfillmentMaps, type FulfillmentStatus } from './orderFulfillmentCore'
import { ORDER_STATUS, type PersonalOrderRow } from './personalOrderCore'

// ══════════════════════════════════════════════════════════════════
// 값 목록 — DB 제약(si_auto_order_settings · si_auto_order_runs · ft_carts)과 같아야 한다
// ══════════════════════════════════════════════════════════════════

/** 요일 (0 = 일 … 6 = 토, 한국 시간) — 화면 표시 순서는 월 → 일 */
export const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'] as const
export const WEEKDAY_DISPLAY_ORDER: readonly number[] = [1, 2, 3, 4, 5, 6, 0]

/** 실행을 시작한 쪽 */
export const AUTO_ORDER_STARTED_BY = {
  SCHEDULE: 'SCHEDULE',
  MANUAL: 'MANUAL',
} as const
export type AutoOrderStartedBy = typeof AUTO_ORDER_STARTED_BY[keyof typeof AUTO_ORDER_STARTED_BY]

/** 실행 상태 */
export const AUTO_ORDER_RUN_STATUS = {
  RUNNING: 'RUNNING',
  /** 끝까지 됨 */
  SUCCESS: 'SUCCESS',
  /** 일부만 됨 — message 에 빠진 것 */
  PARTIAL: 'PARTIAL',
  FAILED: 'FAILED',
} as const
export type AutoOrderRunStatus = typeof AUTO_ORDER_RUN_STATUS[keyof typeof AUTO_ORDER_RUN_STATUS]

/** 주문 DB ft_carts.auto_state — 자동 카트가 Purchase Agent 에서 어디까지 갔는가 */
export const AUTO_CART_STATE = {
  /** 재고관리가 만들었고 Purchase Agent 가 아직 처리하지 않음 */
  PENDING: 'PENDING',
  /** Purchase Agent 가 처리 중 (같은 카트를 두 번 처리하지 않게 잡아 둔 표시) */
  PROCESSING: 'PROCESSING',
  /** 불러오기 · 검사가 끝난 정상 카트 (장바구니에 남는다 — [주문] 은 사람이 누른다) */
  DONE: 'DONE',
  /** 사람이 봐야 하는 줄을 모은 카트 (장바구니에 남는다) */
  REVIEW: 'REVIEW',
  /** Purchase Agent 처리 중 오류 — 장바구니에 남는다 */
  FAILED: 'FAILED',
} as const

/** 실행 단계 — si_auto_order_runs.step 에 그대로 적힌다 (화면 표시 문구) */
export const AUTO_ORDER_STEPS = {
  PREFLIGHT: '사전 점검',
  SYNC: '쿠팡 주문 업데이트',
  BARCODE: '바코드 연결',
  ACKNOWLEDGE: '주문확인',
  SELECT: '미주문 고르기',
  CART: '장바구니 만들기',
  HANDOFF: 'Purchase Agent 처리',
  DONE: '끝',
} as const

/** 실행 결과 건수 — si_auto_order_runs.result (jsonb). 지나가지 않은 단계의 칸은 없다 */
export interface AutoOrderResult {
  /** 쿠팡에서 받아 저장한 주문 줄 · 정리한 줄 */
  synced?: number
  pruned?: number
  /** 바코드가 비어 있던 줄 · 그중 연결된 줄 */
  barcodeTargets?: number
  barcodeLinked?: number
  /** 주문확인 — 결제완료 묶음 수 · 성공 · 쿠팡 거절 · 결과 모름 */
  ackTargets?: number
  ackSucceeded?: number
  ackFailed?: number
  ackUnknown?: number
  /** 미주문 줄(자동 주문 후보) */
  unorderedLines?: number
  /** 그중 창고 재고로 전부 채워져 주문하지 않은 줄 · 재고로 채운 수량 */
  stockCoveredLines?: number
  stockUsedQty?: number
  /** 장바구니로 보낸 줄 · 수량 · 그중 바코드가 없는 줄 */
  cartLines?: number
  cartQty?: number
  noBarcodeLines?: number
  /** Purchase Agent 처리 결과 */
  handoff?: AutoOrderHandoffResult
  /** 멈추지는 않았지만 알려야 하는 것 */
  warnings?: string[]
}

/** Purchase Agent 가 자동 카트를 처리한 결과 */
export interface AutoOrderHandoffResult {
  /** DONE = 처리 끝 · SKIPPED = 연결 설정이 없어 넘기지 않음 · FAILED = 넘겼지만 실패(응답 없음 포함) */
  status: 'DONE' | 'SKIPPED' | 'FAILED'
  /** 정상 카트 (장바구니에 있다 — [주문] 은 사람이 누른다) */
  normalCartName?: string | null
  normalLines?: number
  /** 확인이 필요한 줄을 모은 카트 */
  reviewCartName?: string | null
  reviewLines?: number
  /** 확인 필요 사유별 줄 수 — 예: '혼용률 누락 3 · 중국옵션1 누락 2' */
  reviewReasons?: string
  message?: string
}

// ══════════════════════════════════════════════════════════════════
// 실행 시각 — 요일 · 시각(한국 시간) → 실행 칸
//   한국은 서머타임이 없어 UTC+9 고정으로 계산한다 (utils/kstDate 와 같은 방식).
//   실행 칸 = 그날의 정해 둔 시각. 서버가 그 시각에 잠깐 꺼져 있었어도(배포 등)
//   SLOT_GRACE_MS 안에 돌아오면 그 칸을 실행하고, 더 늦으면 건너뛴다(엉뚱한 시간에 돌지 않게).
// ══════════════════════════════════════════════════════════════════

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** 실행 칸이 지난 뒤 이 시간 안에는 그 칸을 실행한다 */
export const SLOT_GRACE_MS = 60 * 60 * 1000

/** 실행 중인데 이 시간 넘게 갱신이 없으면 끊긴 것으로 본다 (서버는 30초마다 갱신한다) */
export const RUN_STALE_MS = 10 * 60 * 1000

// ── 실패한 예약 실행 다시 돌리기 ──────────────────────────────────
//   예약 실행이 실패(FAILED — 끊김 포함)로 끝나면 같은 실행 칸을 다시 돌린다.
//   DB 가 잠깐 안 닿았거나 배포로 도중에 끊긴 것 때문에 그날 실행이 통째로 빠지지 않게 하려는 것이다.
//   (주문확인까지 하고 끊기면 다음 예약일까지 카트가 안 만들어진다.)
//   다시 돌려도 안전하다 — 주문확인은 결제완료에만 듣고, 이미 카트에 담긴 줄은 다시 담지 않는다.
//   끝까지 갔거나(SUCCESS) 일부만 된(PARTIAL) 칸은 다시 돌리지 않는다.
/** 한 실행 칸을 돌리는 최대 횟수 (처음 1 + 다시 2) */
export const SLOT_MAX_ATTEMPTS = 3
/** 실패한 뒤 다시 돌리기까지 기다리는 시간 */
export const SLOT_RETRY_GAP_MS = 5 * 60 * 1000

/** 한 실행 칸의 지난 실행 (si_auto_order_runs 에서 그 칸의 행) */
export interface SlotAttempt {
  status: AutoOrderRunStatus
  finished_at: string | null
}

/**
 * 이 실행 칸을 지금 (다시) 돌려도 되는가.
 *   · 지난 실행이 없으면 돌린다
 *   · 실행 중이거나 끝까지 · 일부만 된 실행이 있으면 돌리지 않는다
 *   · 전부 실패였으면: SLOT_MAX_ATTEMPTS 미만이고, 마지막 실패에서 SLOT_RETRY_GAP_MS 가 지났을 때만
 * 최종 판정은 DB 의 유일 조건이 한다 (실패가 아닌 행이 있으면 같은 칸에 새 행이 안 들어간다).
 */
export function canStartSlot(attempts: readonly SlotAttempt[], nowMs: number): boolean {
  if (attempts.length === 0) return true
  if (attempts.some((a) => a.status !== AUTO_ORDER_RUN_STATUS.FAILED)) return false
  if (attempts.length >= SLOT_MAX_ATTEMPTS) return false
  const lastFinishedMs = Math.max(...attempts.map((a) => (a.finished_at ? Date.parse(a.finished_at) : NaN)))
  // 끝난 시각을 읽을 수 없으면 기다리지 않는다 (실패 행에는 항상 끝난 시각이 있다 — DB 제약)
  return !Number.isFinite(lastFinishedMs) || nowMs - lastFinishedMs >= SLOT_RETRY_GAP_MS
}

/** 설정 (si_auto_order_settings 한 행에서 규칙이 쓰는 칸) */
export interface AutoOrderSchedule {
  enabled: boolean
  /** 0 = 일 … 6 = 토 */
  weekdays: readonly number[]
  /** 'HH:MM' 또는 'HH:MM:SS' (한국 시간) */
  run_time: string
  /** 설정을 마지막으로 저장한 시각 — 이보다 앞선 실행 칸은 돌리지 않는다 */
  updated_at?: string | null
}

/** 'HH:MM(:SS)' → 자정부터 분. 읽을 수 없으면 null */
export function parseRunTime(value: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec((value ?? '').trim())
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) return null
  return hour * 60 + minute
}

/** 분 → 'HH:MM' */
export function formatRunTime(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

/** 요일 목록 정리 — 0~6 정수만, 중복 없이 오름차순 */
export function normalizeWeekdays(weekdays: readonly unknown[] | null | undefined): number[] {
  const set = new Set<number>()
  for (const w of weekdays ?? []) {
    const n = Number(w)
    if (Number.isInteger(n) && n >= 0 && n <= 6) set.add(n)
  }
  return Array.from(set).sort((a, b) => a - b)
}

/** 한국 날짜 'yyyy-mm-dd' */
export function kstDateOf(nowMs: number): string {
  return new Date(nowMs + KST_OFFSET_MS).toISOString().slice(0, 10)
}

/** 한국 날짜의 자정(00:00 KST)을 UTC ms 로 */
function kstMidnightMs(nowMs: number): number {
  const kst = new Date(nowMs + KST_OFFSET_MS)
  return Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - KST_OFFSET_MS
}

/** 그 시각(UTC ms)의 한국 요일 (0 = 일) */
function kstWeekdayOf(ms: number): number {
  return new Date(ms + KST_OFFSET_MS).getUTCDay()
}

/** dayOffset 일 뒤(음수면 앞) 한국 날짜의 실행 칸 — 그날이 실행 요일이 아니면 null */
function slotOfDay(schedule: AutoOrderSchedule, nowMs: number, dayOffset: number): number | null {
  const minutes = parseRunTime(schedule.run_time)
  if (minutes === null) return null
  const slot = kstMidnightMs(nowMs) + dayOffset * DAY_MS + minutes * 60 * 1000
  return normalizeWeekdays(schedule.weekdays).includes(kstWeekdayOf(slot)) ? slot : null
}

/**
 * 지금 실행해야 하는 실행 칸 (없으면 null).
 *   · 켜져 있고, 지난 지 SLOT_GRACE_MS 이내인 칸 (자정을 넘긴 직후면 어제의 칸도 본다)
 *   · 설정을 저장하기 전의 칸은 돌리지 않는다 — 09:05 에 '09:00' 으로 저장했다고 바로 돌지 않게
 * 같은 칸을 이미 돌렸는지는 canStartSlot + DB(si_auto_order_runs 의 유일 조건)가 가른다.
 */
export function dueSlotAt(schedule: AutoOrderSchedule, nowMs: number): Date | null {
  if (!schedule.enabled) return null
  const savedAt = schedule.updated_at ? Date.parse(schedule.updated_at) : NaN
  for (const dayOffset of [0, -1]) {
    const slot = slotOfDay(schedule, nowMs, dayOffset)
    if (slot === null) continue
    if (slot > nowMs || nowMs - slot > SLOT_GRACE_MS) continue
    if (Number.isFinite(savedAt) && slot < savedAt) continue
    return new Date(slot)
  }
  return null
}

/** 다음 실행 칸 — 화면의 '다음 실행' 표시 (꺼져 있거나 요일이 없으면 null) */
export function nextSlotAfter(schedule: AutoOrderSchedule, nowMs: number): Date | null {
  if (!schedule.enabled) return null
  for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
    const slot = slotOfDay(schedule, nowMs, dayOffset)
    if (slot !== null && slot > nowMs) return new Date(slot)
  }
  return null
}

// ══════════════════════════════════════════════════════════════════
// 카트 이름 — '<한국 날짜> 개인주문 자동'
//   ft_carts 는 (user_id, cart_name) 이 유일하다. 같은 날 다시 돌면 ' (2)' · ' (3)' … 을 붙인다.
// ══════════════════════════════════════════════════════════════════

const AUTO_CART_SUFFIX = '개인주문 자동'

/** 그날의 기본 카트 이름 */
export function autoCartBaseName(kstDate: string): string {
  return `${kstDate} ${AUTO_CART_SUFFIX}`
}

/** 이미 있는 이름을 피한 카트 이름 */
export function nextAutoCartName(kstDate: string, existingNames: Iterable<string>): string {
  const taken = new Set<string>()
  for (const name of existingNames) taken.add(name.trim())
  const base = autoCartBaseName(kstDate)
  if (!taken.has(base)) return base
  for (let n = 2; ; n += 1) {
    const name = `${base} (${n})`
    if (!taken.has(name)) return name
  }
}

// ══════════════════════════════════════════════════════════════════
// 무엇을 보내는가 — 미주문 줄 − 창고 재고
//
//   후보(자동 주문 대상) = 손으로 할 때의 "상품준비중 탭 + 미주문 필터 + 전체 선택" 과 같은 줄:
//     · 상품준비중(INSTRUCT) 줄, 또는 진행 중인 추가발송 줄(상품준비중 탭에 같이 보인다)
//     · 취소된 줄 · 고객이 출고중지/반품을 요청한 줄은 뺀다 (곧 취소될 주문을 사지 않는다)
//     · 중국 주문 상태가 '미주문'(none) — 주문 이력도 없고, 장바구니(NEW) · 주문대기(ORDER) 카트에도 없다
//     · 전량취소(red) · 확인 필요(multi)는 사람이 판단할 일이라 자동으로 다시 주문하지 않는다
//
//   필요한 수량 = 남은 수량(주문 수량 − 취소 수량). 진행 중인 추가발송 줄은 추가발송 남은 수량.
//
//   창고 재고(바코드별, 출고 카트가 잡아 둔 예약을 뺀 수량)는 주문일이 이른 줄부터 채운다.
//   재고는 후보만 쓰는 것이 아니다 — 송장 전인데 중국 주문으로 다 채워지지 않는 줄
//   (전량취소 · 주문확인이 안 된 결제완료 줄 등)도 결국 재고로 나가야 하므로 같은 순서로 재고를 쓴다.
//   (개인주문 [출고준비] '재고 — 미주문건만' 과 같은 생각: 줄마다 필요한 수량 − coveredUnits)
//   재고로 다 채워지면 보내지 않고, 모자란 수량만 보낸다. 바코드가 없는 줄은 재고를 알 수 없어 전부 보낸다.
// ══════════════════════════════════════════════════════════════════

/** 장바구니로 보낼 한 줄 */
export interface AutoOrderLine {
  row: PersonalOrderRow
  /** 필요한 수량 */
  needQty: number
  /** 창고 재고로 채운 수량 */
  stockQty: number
  /** 중국에 주문할 수량 (= needQty − stockQty, 1 이상) */
  orderQty: number
}

export interface AutoOrderPlan {
  lines: AutoOrderLine[]
  /** 미주문 줄(후보) 수 */
  unorderedLines: number
  /** 후보 중 재고로 전부 채워진 줄 수 */
  stockCoveredLines: number
  /** 후보에 쓴 재고 수량 */
  stockUsedQty: number
  /** 보낼 줄 중 바코드가 없는 줄 수 */
  noBarcodeLines: number
}

export interface AutoOrderPlanInput {
  rows: readonly PersonalOrderRow[]
  /**
   * fetchFulfillmentData 결과 + 카트(PENDING_CART_STATUSES — 장바구니 · 주문대기)에 담긴 줄.
   * cartQtyMap(담긴 수량)을 꼭 같이 넣는다 — 없으면 "재고 1 + 카트 2" 줄이 전부 채워진 것으로 보여
   * 그 줄 몫의 재고가 다음 실행에서 다른 줄에 또 배정된다.
   */
  maps: FulfillmentMaps
  /** 바코드 → 쓸 수 있는 재고 (재고 − 출고 카트 예약, 0 이상) */
  stockByBarcode: ReadonlyMap<string, number>
}

/** 주문일 → ms (선착순). 없거나 읽을 수 없으면 0 */
function orderedAtMs(row: PersonalOrderRow): number {
  const t = row.ordered_at ? Date.parse(row.ordered_at) : 0
  return Number.isFinite(t) ? t : 0
}

/** 이 줄에서 아직 나가야 하는 수량 (출고 대상이 아니면 0) */
function remainingQtyOf(row: PersonalOrderRow): number {
  if (row.canceled || row.release_stop || !row.order_id) return 0
  if (isExtraShipPending(row)) return extraShipQtyOf(row)
  if (!isPreInvoiceStatus(row.status)) return 0
  return Math.max((row.shipping_count ?? 0) - (row.cancel_count ?? 0), 0)
}

/** 자동 주문 후보가 될 수 있는 쿠팡 상태인가 — 상품준비중 탭에 보이는 줄 */
const isOnInstructTab = (row: PersonalOrderRow): boolean =>
  row.status === ORDER_STATUS.INSTRUCT || isExtraShipPending(row)

/** 보낼 줄 계산 — 순수 함수 (같은 입력이면 같은 결과) */
export function planAutoOrder(input: AutoOrderPlanInput): AutoOrderPlan {
  const remainingStock = new Map<string, number>()
  for (const [barcode, qty] of input.stockByBarcode) {
    if (qty > 0) remainingStock.set(barcode.trim(), qty)
  }

  // ── 재고를 쓸 줄 (필요한 수량 − 중국 주문으로 채워지는 수량 > 0), 주문일 순 ──
  type Demand = { row: PersonalOrderRow; needQty: number; status: FulfillmentStatus }
  const demands: Demand[] = []
  for (const row of input.rows) {
    const remaining = remainingQtyOf(row)
    if (remaining <= 0) continue
    const state = deriveFulfillmentState(row.order_id, row.vendor_item_id, row.shipping_count ?? 0, input.maps)
    // 중국 주문 · 카트로 채워지지 않는 수량 — 주문 전체(주문 − 취소) 기준으로 센다.
    //   coveredUnits 가 주문 전체 수량 기준이라, 추가발송 줄도 전체에서 빼야 맞다
    //   (예: 5개 주문 · 중국 주문 3개(이미 출고) · 추가발송 2 → 5 − 3 = 2 가 모자란다. 2 − 3 으로 세면 0 이 된다).
    //   추가발송 줄은 그중 아직 안 나간 수량(remaining)까지만 필요하다.
    const totalQty = Math.max((row.shipping_count ?? 0) - (row.cancel_count ?? 0), 0)
    const uncoveredQty = Math.max(totalQty - state.coveredUnits, 0)
    const needQty = Math.min(remaining, uncoveredQty)
    if (needQty > 0) demands.push({ row, needQty, status: state.status })
  }
  demands.sort((a, b) =>
    orderedAtMs(a.row) - orderedAtMs(b.row)
    || a.row.order_id.localeCompare(b.row.order_id)
    || (a.row.vendor_item_id ?? '').localeCompare(b.row.vendor_item_id ?? ''))

  const plan: AutoOrderPlan = { lines: [], unorderedLines: 0, stockCoveredLines: 0, stockUsedQty: 0, noBarcodeLines: 0 }

  for (const { row, needQty, status } of demands) {
    const barcode = (row.barcode ?? '').trim()
    const available = barcode ? remainingStock.get(barcode) ?? 0 : 0
    const stockQty = Math.min(needQty, available)
    if (stockQty > 0) remainingStock.set(barcode, available - stockQty)

    // 후보가 아닌 줄은 재고만 쓰고 끝 (자동으로 주문하지 않는다)
    if (status !== 'none' || !isOnInstructTab(row)) continue

    plan.unorderedLines += 1
    plan.stockUsedQty += stockQty
    const orderQty = needQty - stockQty
    if (orderQty <= 0) {
      plan.stockCoveredLines += 1
      continue
    }
    if (!barcode) plan.noBarcodeLines += 1
    plan.lines.push({ row, needQty, stockQty, orderQty })
  }

  return plan
}

// ══════════════════════════════════════════════════════════════════
// 카트 줄 모양 — ft_cart_items 한 행
//   개인주문 [장바구니] › 전송(orderSendService.sendPersonalOrdersPre)과 자동 주문이 같은 모양을 쓴다.
//   혼용률 · 권장연령은 재고관리 값이 있을 때 같이 넘긴다 (없으면 null — Purchase Agent 의 불러오기가 채운다).
// ══════════════════════════════════════════════════════════════════

/** ft_cart_items.shipment_type — 개인주문 */
export const PERSONAL_SHIPMENT_TYPE = 'PERSONAL'

export interface PersonalCartItemInput {
  row: Pick<PersonalOrderRow, 'item_name' | 'option_name' | 'barcode' | 'vendor_item_id' | 'order_id'>
  orderQty: number
  orderUserId: string
  cartId: string
  cartName: string
  /** 카트 안 순번 (1부터) — Purchase Agent 가 세트 묶음 키로도 쓴다 */
  cartSeq: number
  composition?: string | null
  recommendedAge?: string | null
}

/** 개인주문 줄 → ft_cart_items 행 (칼럼 구성은 항상 같다 — 한 배치의 행은 칼럼이 같아야 한다) */
export function personalCartItemOf(input: PersonalCartItemInput): Record<string, unknown> {
  const { row } = input
  return {
    item_name: row.item_name,
    option_name: row.option_name,
    order_qty: input.orderQty,
    barcode: row.barcode,
    vendor_option_id: row.vendor_item_id,
    user_id: input.orderUserId,
    cart_id: input.cartId,
    cart_name: input.cartName,
    shipment_type: PERSONAL_SHIPMENT_TYPE,
    personal_order_no: row.order_id,
    cart_seq: input.cartSeq,
    composition: input.composition ?? null,
    // 주문 DB 칼럼 철자가 recommanded_age 다 (label-service 와 같은 철자)
    recommanded_age: input.recommendedAge ?? null,
  }
}

/**
 * 넘길 혼용률 — ① 직접 입력값(아이템관리 › 상품정보) ② 쿠팡 고시정보 값. 라벨 출력과 같은 우선순위.
 * "상세페이지 참조" 같은 안내 문구는 혼용률로 치지 않는다 (없으면 null).
 */
export function pickComposition(
  manual: string | null | undefined,
  coupang: string | null | undefined,
): string | null {
  if (isRealComposition(manual)) return manual!.trim()
  if (isRealComposition(coupang)) return coupang!.trim()
  return null
}
