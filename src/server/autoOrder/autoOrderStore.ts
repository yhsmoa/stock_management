/* ================================================================
   자동 주문 — DB 읽기 · 쓰기 (서버 전용)
   - 메인 DB : si_users · si_auto_order_settings · si_auto_order_runs · si_stocks ·
               si_outbound_cart_items · si_item_info · si_coupang_items
   - 주문 DB : ft_carts · ft_cart_items
   - 서버의 비밀 키로 직접 닿는다 (화면처럼 게이트웨이를 거치지 않는다).
   - 조회는 실패하면 throw 한다 — 일부만 읽은 값으로 주문확인 · 장바구니를 만들지 않는다.
   - 1000행 제한: 모든 목록 조회는 .range() 루프 (CLAUDE.md 규칙 5)
   ================================================================ */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
  AUTO_CART_STATE,
  AUTO_ORDER_RUN_STATUS,
  RUN_STALE_MS,
  type AutoOrderResult,
  SLOT_MAX_ATTEMPTS,
  type AutoOrderRunStatus,
  type AutoOrderSchedule,
  type AutoOrderStartedBy,
  type SlotAttempt,
} from '../../shared/autoOrderRules'

// ── 상수 ──────────────────────────────────────────────────────────
const PAGE_SIZE = 1000
const IN_CHUNK = 200             // .in() 한 번에 넣는 값 수 (URL 길이 보호)
const INSERT_CHUNK = 1000
/** DB 요청 한 번의 제한 시간 — 응답이 없는 요청 때문에 실행이 영영 멈추지 않게 */
const DB_TIMEOUT_MS = 60_000
const UNIQUE_VIOLATION = '23505'
/** 주문 DB 에 자동 카트 칸이 없을 때 PostgREST 가 주는 코드 (없는 칼럼) */
const UNDEFINED_COLUMN_CODES = new Set(['42703', 'PGRST204'])

const SETTINGS = 'si_auto_order_settings'
const RUNS = 'si_auto_order_runs'
const CARTS = 'ft_carts'
const CART_ITEMS = 'ft_cart_items'
/** 카트 상태 — 장바구니(아직 주문 전) */
const CART_STATUS_NEW = 'NEW'

// ══════════════════════════════════════════════════════════════════
// DB 연결
// ══════════════════════════════════════════════════════════════════

/** 제한 시간이 붙은 fetch — supabase-js 에 넘긴다 */
const fetchWithTimeout: typeof fetch = async (input, init) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DB_TIMEOUT_MS)
  const outer = init?.signal
  const onOuterAbort = () => controller.abort()
  outer?.addEventListener('abort', onOuterAbort)
  try {
    return await fetch(input, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuterAbort)
  }
}

/** 비밀 키로 닿는 서버용 연결 (Supabase Auth 는 쓰지 않는다) */
export function createServerDb(url: string, secretKey: string): SupabaseClient {
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchWithTimeout },
  })
}

// ══════════════════════════════════════════════════════════════════
// 계정 · 설정
// ══════════════════════════════════════════════════════════════════

export interface AutoOrderUser {
  id: string
  username: string
  vendor_id: string | null
  coupang_access_key: string | null
  coupang_secret_key: string | null
  order_user_id: string | null
}

/** 계정 한 행 (없으면 null) */
export async function fetchUser(db: SupabaseClient, userId: string): Promise<AutoOrderUser | null> {
  const { data, error } = await db
    .from('si_users')
    .select('id, username, vendor_id, coupang_access_key, coupang_secret_key, order_user_id')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new Error(`계정 조회 실패: ${error.message}`)
  return (data as AutoOrderUser | null) ?? null
}

export interface AutoOrderSettingRow extends AutoOrderSchedule {
  user_id: string
}

/** 켜져 있는 설정 전부 */
export async function fetchEnabledSettings(db: SupabaseClient): Promise<AutoOrderSettingRow[]> {
  const all: AutoOrderSettingRow[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db
      .from(SETTINGS)
      .select('user_id, enabled, weekdays, run_time, updated_at')
      .eq('enabled', true)
      .order('user_id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`자동 주문 설정 조회 실패: ${error.message}`)
    const rows = (data ?? []) as AutoOrderSettingRow[]
    all.push(...rows)
    if (rows.length < PAGE_SIZE) break
  }
  return all
}

/**
 * 한 계정의 지금 설정 (없으면 null).
 * 여러 계정을 차례로 돌리는 동안 뒤 계정의 설정이 바뀔 수 있어, 그 계정을 시작하기 직전에 다시 읽는다
 * (앞 계정이 도는 사이에 끈 계정이 그대로 실행되지 않게).
 */
export async function fetchSetting(db: SupabaseClient, userId: string): Promise<AutoOrderSettingRow | null> {
  const { data, error } = await db
    .from(SETTINGS)
    .select('user_id, enabled, weekdays, run_time, updated_at')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(`자동 주문 설정 조회 실패: ${error.message}`)
  return (data as AutoOrderSettingRow | null) ?? null
}

// ══════════════════════════════════════════════════════════════════
// 실행 기록
// ══════════════════════════════════════════════════════════════════

/** 한 실행 칸의 지난 실행들 — 다시 돌려도 되는지(canStartSlot) 판정에 쓴다 */
export async function fetchSlotAttempts(db: SupabaseClient, userId: string, slot: Date): Promise<SlotAttempt[]> {
  const { data, error } = await db
    .from(RUNS)
    .select('status, finished_at')
    .eq('user_id', userId)
    .eq('scheduled_for', slot.toISOString())
    .order('started_at', { ascending: true })
    .limit(SLOT_MAX_ATTEMPTS + 1)
  if (error) throw new Error(`실행 기록 조회 실패: ${error.message}`)
  return (data ?? []) as SlotAttempt[]
}

/**
 * 실행 기록을 만들고 id 를 돌려준다. 만들 수 없으면 null:
 *   · 같은 실행 칸에 실패가 아닌 실행이 이미 있다 (user_id + scheduled_for 유일 — 실패한 행은 세지 않는다)
 *   · 이 계정이 지금 실행 중이다 (계정당 RUNNING 1행)
 * 둘 다 DB 의 유일 조건이 가른다 — 서버가 두 대여도, 다시 시작돼도 겹치지 않는다.
 */
export async function insertRun(
  db: SupabaseClient,
  input: { userId: string; startedBy: AutoOrderStartedBy; scheduledFor: Date | null; step: string },
): Promise<string | null> {
  const { data, error } = await db
    .from(RUNS)
    .insert({
      user_id: input.userId,
      started_by: input.startedBy,
      scheduled_for: input.scheduledFor ? input.scheduledFor.toISOString() : null,
      status: AUTO_ORDER_RUN_STATUS.RUNNING,
      step: input.step,
    })
    .select('id')
    .single()
  if (error) {
    if (error.code === UNIQUE_VIOLATION) return null
    throw new Error(`실행 기록 생성 실패: ${error.message}`)
  }
  return (data as { id: string }).id
}

export interface RunPatch {
  status?: AutoOrderRunStatus
  step?: string
  message?: string | null
  cart_id?: string | null
  cart_name?: string | null
  result?: AutoOrderResult
  finished_at?: string
}

/** 실행 기록 갱신 — 항상 heartbeat_at 도 지금으로 */
export async function updateRun(db: SupabaseClient, runId: string, patch: RunPatch): Promise<void> {
  const { error } = await db
    .from(RUNS)
    .update({ ...patch, heartbeat_at: new Date().toISOString() })
    .eq('id', runId)
  if (error) throw new Error(`실행 기록 갱신 실패: ${error.message}`)
}

/** 실행 중 표시만 갱신 (실패해도 실행을 멈추지 않는다 — 부르는 쪽이 잡는다) */
export async function touchRun(db: SupabaseClient, runId: string): Promise<void> {
  const { error } = await db
    .from(RUNS)
    .update({ heartbeat_at: new Date().toISOString() })
    .eq('id', runId)
    .eq('status', AUTO_ORDER_RUN_STATUS.RUNNING)
  if (error) throw new Error(error.message)
}

/**
 * 끊긴 실행 정리 — RUNNING 인데 RUN_STALE_MS 넘게 갱신이 없는 행을 FAILED 로.
 * (서버가 실행 도중 다시 시작되면 그 실행은 끝을 기록하지 못한다)
 * userId 를 주면 그 계정 것만.
 */
export async function failStaleRuns(db: SupabaseClient, nowMs: number, userId?: string): Promise<void> {
  let query = db
    .from(RUNS)
    .update({
      status: AUTO_ORDER_RUN_STATUS.FAILED,
      message: '실행 도중 서버가 멈춰 끝을 기록하지 못했습니다. 어디까지 됐는지 개인주문 화면과 장바구니에서 확인해 주세요.',
      finished_at: new Date(nowMs).toISOString(),
    })
    .eq('status', AUTO_ORDER_RUN_STATUS.RUNNING)
    .lt('heartbeat_at', new Date(nowMs - RUN_STALE_MS).toISOString())
  if (userId) query = query.eq('user_id', userId)
  const { error } = await query
  if (error) throw new Error(`끊긴 실행 정리 실패: ${error.message}`)
}

// ══════════════════════════════════════════════════════════════════
// 창고 재고 — 바코드별 쓸 수 있는 수량 (재고 − 출고 카트 예약)
//   예약 = 차감 전(deducted_at 이 null) 출고 카트 줄의 배정 수량.
//   outboundCartRules.reservedQtyOf · si_outbound_cart_add 와 같은 식이다 (한쪽만 고치지 않는다).
// ══════════════════════════════════════════════════════════════════

export async function fetchAvailableStockByBarcode(
  db: SupabaseClient,
  userId: string,
): Promise<Map<string, number>> {
  const stock = new Map<string, number>()
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db
      .from('si_stocks')
      .select('barcode, qty')
      .eq('user_id', userId)
      .gt('qty', 0)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`재고 조회 실패: ${error.message}`)
    const rows = (data ?? []) as Array<{ barcode: string | null; qty: number | null }>
    for (const r of rows) {
      const barcode = (r.barcode ?? '').trim()
      if (barcode) stock.set(barcode, (stock.get(barcode) ?? 0) + (r.qty ?? 0))
    }
    if (rows.length < PAGE_SIZE) break
  }

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db
      .from('si_outbound_cart_items')
      .select('barcode, alloc_qty')
      .eq('user_id', userId)
      .is('deducted_at', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`출고 카트 예약 조회 실패: ${error.message}`)
    const rows = (data ?? []) as Array<{ barcode: string | null; alloc_qty: number | null }>
    for (const r of rows) {
      const barcode = (r.barcode ?? '').trim()
      if (!barcode || !stock.has(barcode)) continue
      stock.set(barcode, Math.max((stock.get(barcode) ?? 0) - (r.alloc_qty ?? 0), 0))
    }
    if (rows.length < PAGE_SIZE) break
  }

  return stock
}

// ══════════════════════════════════════════════════════════════════
// 혼용률 · 권장연령 — 카트 줄에 같이 넘길 값
//   직접 입력값 : si_item_info (바코드 기준)
//   쿠팡 값     : si_coupang_items.composition (옵션 ID 기준 — 주문한 옵션의 고시정보)
// ══════════════════════════════════════════════════════════════════

export interface LabelInfoLookup {
  /** 바코드 → 직접 입력값 */
  manualByBarcode: Map<string, { composition: string | null; recommended_age: string | null }>
  /** 옵션 ID → 쿠팡 고시정보 혼용률 */
  coupangByOptionId: Map<string, string | null>
}

async function fetchInChunks<T>(
  label: string,
  values: string[],
  query: (chunk: string[], from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const all: T[] = []
  for (let i = 0; i < values.length; i += IN_CHUNK) {
    const chunk = values.slice(i, i + IN_CHUNK)
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await query(chunk, from, from + PAGE_SIZE - 1)
      if (error) throw new Error(`${label} 조회 실패: ${error.message}`)
      const rows = (data ?? []) as T[]
      all.push(...rows)
      if (rows.length < PAGE_SIZE) break
    }
  }
  return all
}

export async function fetchLabelInfo(
  db: SupabaseClient,
  userId: string,
  barcodes: string[],
  optionIds: string[],
): Promise<LabelInfoLookup> {
  const uniq = (values: string[]) => Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)))

  const manualRows = await fetchInChunks<{ barcode: string | null; composition: string | null; recommended_age: string | null }>(
    '상품정보(혼용률)',
    uniq(barcodes),
    (chunk, from, to) => db
      .from('si_item_info')
      .select('barcode, composition, recommended_age')
      .eq('user_id', userId)
      .in('barcode', chunk)
      .order('id', { ascending: true })
      .range(from, to),
  )
  const coupangRows = await fetchInChunks<{ option_id: string | null; composition: string | null }>(
    '쿠팡 상품(혼용률)',
    uniq(optionIds),
    (chunk, from, to) => db
      .from('si_coupang_items')
      .select('option_id, composition')
      .eq('user_id', userId)
      .in('option_id', chunk)
      .order('option_id', { ascending: true })
      .range(from, to),
  )

  const manualByBarcode: LabelInfoLookup['manualByBarcode'] = new Map()
  for (const r of manualRows) {
    const barcode = (r.barcode ?? '').trim()
    if (barcode) manualByBarcode.set(barcode, { composition: r.composition, recommended_age: r.recommended_age })
  }
  const coupangByOptionId: LabelInfoLookup['coupangByOptionId'] = new Map()
  for (const r of coupangRows) {
    if (r.option_id) coupangByOptionId.set(String(r.option_id), r.composition)
  }
  return { manualByBarcode, coupangByOptionId }
}

// ══════════════════════════════════════════════════════════════════
// 주문 DB — 자동 카트
// ══════════════════════════════════════════════════════════════════

/**
 * 주문 DB 에 자동 카트 칸(ft_carts.is_auto · auto_state)이 있는지 — 없으면 throw.
 * 쿠팡에 손대기 전에 확인한다 (주문확인까지 해 놓고 카트를 못 만드는 일이 없게).
 */
export async function assertAutoCartColumns(orderDb: SupabaseClient): Promise<void> {
  const { error } = await orderDb.from(CARTS).select('id, is_auto, auto_state').limit(1)
  if (!error) return
  if (UNDEFINED_COLUMN_CODES.has(String(error.code ?? ''))) {
    throw new Error('주문 DB 에 자동 카트 칸(ft_carts.is_auto · auto_state)이 없습니다. purchase_agent/sql/2026-12-29_ft_carts_auto.sql 을 먼저 실행해 주세요.')
  }
  throw new Error(`주문 DB 확인 실패: ${error.message}`)
}

/** 그날의 자동 카트 이름으로 시작하는 카트 이름들 (이름이 겹치지 않게 고르는 데 쓴다) */
export async function fetchCartNamesStartingWith(
  orderDb: SupabaseClient,
  orderUserId: string,
  prefix: string,
): Promise<string[]> {
  const names: string[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await orderDb
      .from(CARTS)
      .select('cart_name')
      .eq('user_id', orderUserId)
      // like 의 특수문자(% _ \)는 이름에 쓰지 않는다 — prefix 는 '<날짜> 개인주문 자동' 고정 꼴
      .like('cart_name', `${prefix}%`)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`카트 이름 조회 실패: ${error.message}`)
    const rows = (data ?? []) as Array<{ cart_name: string | null }>
    for (const r of rows) if (r.cart_name) names.push(r.cart_name)
    if (rows.length < PAGE_SIZE) break
  }
  return names
}

/**
 * 이 계정의 '처리 전' 자동 카트 (만든 순서) — Purchase Agent 로 넘길 대상.
 *   재고관리가 만들었고(is_auto) 아직 장바구니에 있으며(NEW) Purchase Agent 가 잡지 않은(PENDING) 카트.
 *   방금 만든 카트와, 지난 실행에서 넘기지 못한 카트가 같이 나온다.
 */
export async function fetchPendingAutoCarts(
  orderDb: SupabaseClient,
  orderUserId: string,
): Promise<Array<{ id: string; cart_name: string }>> {
  const carts: Array<{ id: string; cart_name: string }> = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await orderDb
      .from(CARTS)
      .select('id, cart_name')
      .eq('user_id', orderUserId)
      .eq('is_auto', true)
      .eq('status', CART_STATUS_NEW)
      .eq('auto_state', AUTO_CART_STATE.PENDING)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`처리 전 자동 카트 조회 실패: ${error.message}`)
    const rows = (data ?? []) as Array<{ id: string; cart_name: string }>
    carts.push(...rows)
    if (rows.length < PAGE_SIZE) break
  }
  return carts
}

/** 이름이 이미 있어서 카트를 만들지 못함 — 다른 이름으로 다시 고른다 */
export class CartNameTakenError extends Error {}

/** 자동 카트 생성 (장바구니 상태 · 자동 표시 · Purchase Agent 처리 전) → cart id */
export async function createAutoCart(
  orderDb: SupabaseClient,
  orderUserId: string,
  cartName: string,
): Promise<string> {
  const { data, error } = await orderDb
    .from(CARTS)
    .insert({
      user_id: orderUserId,
      cart_name: cartName,
      status: CART_STATUS_NEW,
      is_auto: true,
      auto_state: AUTO_CART_STATE.PENDING,
    })
    .select('id')
    .single()
  if (error) {
    if (error.code === UNIQUE_VIOLATION) throw new CartNameTakenError(cartName)
    throw new Error(`카트 생성 실패: ${error.message}`)
  }
  const id = (data as { id?: string } | null)?.id
  if (!id) throw new Error('카트 생성 실패 (id 없음)')
  return id
}

/** 카트 줄 넣기 (1000행씩) — 실패하면 throw */
export async function insertCartItems(orderDb: SupabaseClient, payload: Record<string, unknown>[]): Promise<void> {
  for (let i = 0; i < payload.length; i += INSERT_CHUNK) {
    const { error } = await orderDb.from(CART_ITEMS).insert(payload.slice(i, i + INSERT_CHUNK))
    if (error) throw new Error(`카트 줄 저장 실패: ${error.message}`)
  }
}

/**
 * 방금 만든 자동 카트를 되돌린다 (줄 → 카트 순서로 지운다).
 * 줄을 넣다 실패했을 때만 쓴다 — 반쯤 찬 카트를 남기지 않기 위해서다.
 * 아직 처리 전(PENDING · 장바구니)인 자기 카트만 지운다.
 */
export async function removeAutoCart(orderDb: SupabaseClient, orderUserId: string, cartId: string): Promise<void> {
  const { error: itemsError } = await orderDb
    .from(CART_ITEMS)
    .delete()
    .eq('cart_id', cartId)
    .eq('user_id', orderUserId)
  if (itemsError) throw new Error(`카트 줄 되돌리기 실패: ${itemsError.message}`)
  const { error: cartError } = await orderDb
    .from(CARTS)
    .delete()
    .eq('id', cartId)
    .eq('user_id', orderUserId)
    .eq('status', CART_STATUS_NEW)
    .eq('auto_state', AUTO_CART_STATE.PENDING)
  if (cartError) throw new Error(`카트 되돌리기 실패: ${cartError.message}`)
}
