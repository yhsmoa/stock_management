/* ================================================================
   개인주문 자동 주문 — 화면 쪽 서비스 ([자동 설정] 창)
   - 설정(si_auto_order_settings) 읽기 · 저장, 실행 기록(si_auto_order_runs) 읽기, [지금 실행] 요청
   - 실제 실행은 서버가 한다 (src/server/autoOrder — 정해 둔 요일 · 시각에, 화면이 꺼져 있어도).
     이 파일은 설정을 적어 두고 결과를 읽어 올 뿐이다.
   - 값 목록 · 실행 시각 계산은 src/shared/autoOrderRules.ts (서버와 같은 규칙)
   - 표 정의: docs/sql/2026-12-29_si_auto_order.sql
   ================================================================ */

import { supabase } from './supabase'
import { gatewayFetch } from './dbGateway'
import {
  formatRunTime,
  normalizeWeekdays,
  parseRunTime,
  type AutoOrderResult,
  type AutoOrderRunStatus,
  type AutoOrderStartedBy,
} from '../../shared/autoOrderRules'

// ── 상수 ──────────────────────────────────────────────────────────
const SETTINGS = 'si_auto_order_settings'
const RUNS = 'si_auto_order_runs'
/** 운영 서버 prodServer.js 의 라우트 */
const RUN_NOW_PATH = '/api/auto-order/run'
/** 창에 보여 주는 최근 실행 수 */
export const AUTO_ORDER_RUN_LIST_SIZE = 10
/** 설정이 없는 계정의 처음 값 */
export const DEFAULT_RUN_TIME = '09:00'

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 화면이 다루는 설정 값 */
export interface AutoOrderSettingValue {
  enabled: boolean
  /** 0 = 일 … 6 = 토 (오름차순) */
  weekdays: number[]
  /** 'HH:MM' (한국 시간) */
  runTime: string
}

/** 저장된 설정 — 서버가 실행 칸을 판정할 때 쓰는 저장 시각 포함 */
export interface AutoOrderSetting extends AutoOrderSettingValue {
  updatedAt: string | null
}

/** 실행 기록 한 행 */
export interface AutoOrderRun {
  id: string
  started_by: AutoOrderStartedBy
  scheduled_for: string | null
  status: AutoOrderRunStatus
  step: string | null
  message: string | null
  cart_name: string | null
  result: AutoOrderResult | null
  started_at: string
  heartbeat_at: string
  finished_at: string | null
}

const RUN_COLUMNS = 'id, started_by, scheduled_for, status, step, message, cart_name, result, started_at, heartbeat_at, finished_at'

// ══════════════════════════════════════════════════════════════════
// 설정
// ══════════════════════════════════════════════════════════════════

type SettingRow = { enabled: boolean; weekdays: unknown[] | null; run_time: string | null; updated_at: string | null }

function toSetting(row: SettingRow): AutoOrderSetting {
  const minutes = parseRunTime(row.run_time)
  return {
    enabled: Boolean(row.enabled),
    weekdays: normalizeWeekdays(row.weekdays),
    runTime: minutes === null ? DEFAULT_RUN_TIME : formatRunTime(minutes),
    updatedAt: row.updated_at,
  }
}

/** 이 계정의 설정 (아직 없으면 null) — 실패하면 throw */
export async function fetchAutoOrderSetting(userId: string): Promise<AutoOrderSetting | null> {
  const { data, error } = await supabase
    .from(SETTINGS)
    .select('enabled, weekdays, run_time, updated_at')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(`자동 설정을 읽지 못했습니다: ${error.message}`)
  return data ? toSetting(data as SettingRow) : null
}

/**
 * 설정 저장 (계정당 1행 — 없으면 만들고 있으면 고친다) → 저장된 값.
 * 저장 시각(updated_at)은 DB 가 적는다 — 서버는 그 뒤의 실행 칸만 돌린다.
 */
export async function saveAutoOrderSetting(userId: string, value: AutoOrderSettingValue): Promise<AutoOrderSetting> {
  const minutes = parseRunTime(value.runTime)
  if (minutes === null) throw new Error('실행 시각을 읽을 수 없습니다.')
  const weekdays = normalizeWeekdays(value.weekdays)
  if (value.enabled && weekdays.length === 0) throw new Error('실행할 요일을 하나 이상 골라 주세요.')

  const { data, error } = await supabase
    .from(SETTINGS)
    .upsert(
      { user_id: userId, enabled: value.enabled, weekdays, run_time: formatRunTime(minutes) },
      { onConflict: 'user_id' },
    )
    .select('enabled, weekdays, run_time, updated_at')
    .single()
  if (error) throw new Error(`자동 설정을 저장하지 못했습니다: ${error.message}`)
  return toSetting(data as SettingRow)
}

// ══════════════════════════════════════════════════════════════════
// 실행 기록 · 지금 실행
// ══════════════════════════════════════════════════════════════════

/** 최근 실행 기록 (최신이 맨 위) — 실패하면 throw */
export async function fetchAutoOrderRuns(userId: string): Promise<AutoOrderRun[]> {
  const { data, error } = await supabase
    .from(RUNS)
    .select(RUN_COLUMNS)
    .eq('user_id', userId)
    .order('started_at', { ascending: false })
    .limit(AUTO_ORDER_RUN_LIST_SIZE)
  if (error) throw new Error(`실행 기록을 읽지 못했습니다: ${error.message}`)
  return (data ?? []) as AutoOrderRun[]
}

/**
 * 로그인한 계정의 자동 주문을 지금 한 번 실행해 달라고 서버에 요청한다.
 * 서버는 바로 답하고 뒤에서 돈다 — 진행은 실행 기록을 다시 읽어 본다.
 * 시작하지 못했으면(이미 실행 중 · 개발 서버 · 서버 설정 없음) 서버의 안내 문구로 throw.
 */
export async function requestAutoOrderRun(): Promise<void> {
  const response = await gatewayFetch(RUN_NOW_PATH, { method: 'POST' })
  let body: { success?: boolean; message?: string } | null = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  if (!response.ok || !body?.success) {
    throw new Error(body?.message ?? `실행을 시작하지 못했습니다. (HTTP ${response.status})`)
  }
}
