/* ================================================================
   개인주문 [장바구니] › [자동 설정] — 창의 상태 · 동작
   - 설정(켜기 · 요일 · 시각) 읽기 · 저장, 최근 실행 기록, [지금 실행]
   - 실행은 서버가 한다. 이 훅은 설정을 적고 결과를 읽어 보여 줄 뿐이다 (services/autoOrderService.ts).
   - 실행 중인 기록이 있으면 끝날 때까지 5초마다 다시 읽는다 (창을 닫아도 — 끝난 것을 알아야 하므로).
   - 실행이 끝나면 onRunFinished 를 부른다 — 서버가 주문 상태 · 바코드를 바꿨으니 개인주문 표를 다시 읽게 한다.
   - 조회 결과는 요청 번호로만 반영한다 — 창을 닫았다 다시 열어도 늦게 온 답이 덮지 않는다.
   ================================================================ */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_RUN_TIME,
  fetchAutoOrderRuns,
  fetchAutoOrderSetting,
  requestAutoOrderRun,
  saveAutoOrderSetting,
  type AutoOrderRun,
  type AutoOrderSetting,
  type AutoOrderSettingValue,
} from '../../services/autoOrderService'
import {
  AUTO_ORDER_RUN_STATUS,
  nextSlotAfter,
  normalizeWeekdays,
  parseRunTime,
} from '../../../shared/autoOrderRules'

// ── 상수 ──────────────────────────────────────────────────────────
/** 실행 중일 때 실행 기록을 다시 읽는 간격 */
const RUN_POLL_MS = 5000

const EMPTY_VALUE: AutoOrderSettingValue = { enabled: false, weekdays: [], runTime: DEFAULT_RUN_TIME }

const sameValue = (a: AutoOrderSettingValue, b: AutoOrderSettingValue): boolean =>
  a.enabled === b.enabled
  && a.runTime === b.runTime
  && a.weekdays.length === b.weekdays.length
  && a.weekdays.every((w, i) => w === b.weekdays[i])

export interface AutoOrderSettingsState {
  open: boolean
  loading: boolean
  /** 읽기 실패 사유 (없으면 null) — 있으면 저장 · 실행을 막는다 */
  loadError: string | null
  /** 화면에서 고치는 값 */
  draft: AutoOrderSettingValue
  /** 저장된 값과 다른가 */
  dirty: boolean
  /** 저장할 수 없는 사유 (없으면 null) */
  invalidReason: string | null
  saving: boolean
  starting: boolean
  /** 실행 중인 기록이 있는가 */
  running: boolean
  runs: AutoOrderRun[]
  /** 저장된 설정 기준 다음 실행 시각 (꺼져 있으면 null) */
  nextRunAt: Date | null
  /** 창 안에 띄우는 안내 (저장됨 · 실패 사유 등) */
  notice: { kind: 'ok' | 'error'; text: string } | null
  openModal: () => void
  closeModal: () => void
  setEnabled: (enabled: boolean) => void
  toggleWeekday: (weekday: number) => void
  setRunTime: (runTime: string) => void
  save: () => Promise<void>
  runNow: () => Promise<void>
  reload: () => void
}

export function useAutoOrderSettings(
  getUserId: () => string,
  /** 실행 중이던 자동 주문이 끝났을 때 (성공 · 실패 모두) — 화면 자료를 다시 읽는 데 쓴다 */
  onRunFinished?: () => void,
): AutoOrderSettingsState {
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saved, setSaved] = useState<AutoOrderSetting | null>(null)
  const [draft, setDraft] = useState<AutoOrderSettingValue>(EMPTY_VALUE)
  const [runs, setRuns] = useState<AutoOrderRun[]>([])
  const [saving, setSaving] = useState(false)
  const [starting, setStarting] = useState(false)
  const [notice, setNotice] = useState<AutoOrderSettingsState['notice']>(null)
  // '다음 실행' 표시가 시간이 지나도 맞도록 실행 기록을 읽을 때마다 지금 시각을 새로 잡는다
  const [nowMs, setNowMs] = useState(() => Date.now())

  /** 조회 요청 번호 — 가장 최근 요청의 답만 반영한다 */
  const requestSeq = useRef(0)

  // ── 설정 + 실행 기록 읽기 ─────────────────────────────────────
  const load = useCallback(async () => {
    const userId = getUserId()
    if (!userId) {
      setLoadError('로그인 정보를 확인해 주세요.')
      return
    }
    const seq = ++requestSeq.current
    setLoading(true)
    setLoadError(null)
    try {
      const [setting, runList] = await Promise.all([fetchAutoOrderSetting(userId), fetchAutoOrderRuns(userId)])
      if (seq !== requestSeq.current) return
      setSaved(setting)
      setDraft(setting
        ? { enabled: setting.enabled, weekdays: setting.weekdays, runTime: setting.runTime }
        : EMPTY_VALUE)
      setRuns(runList)
      setNowMs(Date.now())
    } catch (err: any) {
      if (seq !== requestSeq.current) return
      setLoadError(err?.message ?? '자동 설정을 읽지 못했습니다.')
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [getUserId])

  // ── 실행 기록만 다시 읽기 (실행 중 표시 갱신) ──────────────────
  const refreshRuns = useCallback(async () => {
    const userId = getUserId()
    if (!userId) return
    const seq = requestSeq.current
    try {
      const runList = await fetchAutoOrderRuns(userId)
      // 그사이 전체를 다시 읽기 시작했으면 그 답에 맡긴다
      if (seq !== requestSeq.current) return
      setRuns(runList)
      setNowMs(Date.now())
    } catch (err) {
      console.error('[자동 설정] 실행 기록 다시 읽기 실패:', err)
    }
  }, [getUserId])

  const openModal = useCallback(() => {
    setOpen(true)
    setNotice(null)
    void load()
  }, [load])

  const closeModal = useCallback(() => {
    requestSeq.current += 1   // 열려 있던 조회의 답은 버린다
    setOpen(false)
  }, [])

  // ── 값 고치기 ────────────────────────────────────────────────
  const setEnabled = useCallback((enabled: boolean) => {
    setDraft((prev) => ({ ...prev, enabled }))
    setNotice(null)
  }, [])

  const toggleWeekday = useCallback((weekday: number) => {
    setDraft((prev) => ({
      ...prev,
      weekdays: normalizeWeekdays(
        prev.weekdays.includes(weekday) ? prev.weekdays.filter((w) => w !== weekday) : [...prev.weekdays, weekday],
      ),
    }))
    setNotice(null)
  }, [])

  const setRunTime = useCallback((runTime: string) => {
    setDraft((prev) => ({ ...prev, runTime }))
    setNotice(null)
  }, [])

  // ── 판정 ─────────────────────────────────────────────────────
  const savedValue: AutoOrderSettingValue = useMemo(
    () => (saved ? { enabled: saved.enabled, weekdays: saved.weekdays, runTime: saved.runTime } : EMPTY_VALUE),
    [saved],
  )
  const dirty = !sameValue(draft, savedValue)

  const invalidReason = useMemo(() => {
    if (parseRunTime(draft.runTime) === null) return '실행 시각을 입력해 주세요.'
    if (draft.enabled && draft.weekdays.length === 0) return '실행할 요일을 하나 이상 골라 주세요.'
    return null
  }, [draft])

  const running = runs.some((r) => r.status === AUTO_ORDER_RUN_STATUS.RUNNING)

  const nextRunAt = useMemo(
    () => (saved
      ? nextSlotAfter({ enabled: saved.enabled, weekdays: saved.weekdays, run_time: saved.runTime }, nowMs)
      : null),
    [saved, nowMs],
  )

  // ── 실행 중이면 5초마다 실행 기록 다시 읽기 (창을 닫아도 끝날 때까지) ──
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => { void refreshRuns() }, RUN_POLL_MS)
    return () => clearInterval(timer)
  }, [running, refreshRuns])

  // ── 실행 중 → 끝남 으로 바뀌면 알린다 (표를 DB 값으로 다시 읽게) ──
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running) onRunFinished?.()
    wasRunning.current = running
  }, [running, onRunFinished])

  // ── 저장 ─────────────────────────────────────────────────────
  const save = useCallback(async () => {
    const userId = getUserId()
    if (!userId || invalidReason || saving) return
    setSaving(true)
    setNotice(null)
    try {
      const next = await saveAutoOrderSetting(userId, draft)
      setSaved(next)
      setDraft({ enabled: next.enabled, weekdays: next.weekdays, runTime: next.runTime })
      setNowMs(Date.now())
      setNotice({ kind: 'ok', text: next.enabled ? '저장했습니다. 정해 둔 시각에 자동으로 실행됩니다.' : '저장했습니다. 자동 실행은 꺼져 있습니다.' })
    } catch (err: any) {
      setNotice({ kind: 'error', text: err?.message ?? '저장하지 못했습니다.' })
    } finally {
      setSaving(false)
    }
  }, [getUserId, invalidReason, saving, draft])

  // ── 지금 실행 ────────────────────────────────────────────────
  //   주문확인은 쿠팡에서 되돌릴 수 없으므로 무엇이 바뀌는지 알리고 확인받는다.
  const runNow = useCallback(async () => {
    if (starting || running) return
    const ok = confirm(
      '자동 주문을 지금 한 번 실행합니다.\n\n'
      + '· 결제완료 주문이 전부 상품준비중으로 바뀝니다 (되돌릴 수 없습니다)\n'
      + '· 상품준비중의 미주문 상품이 창고 재고만큼 빼고 장바구니로 전송됩니다\n\n'
      + '실행할까요?',
    )
    if (!ok) return
    setStarting(true)
    setNotice(null)
    try {
      await requestAutoOrderRun()
      setNotice({ kind: 'ok', text: '실행을 시작했습니다. 아래 실행 기록에서 진행을 볼 수 있습니다.' })
      await refreshRuns()
    } catch (err: any) {
      setNotice({ kind: 'error', text: err?.message ?? '실행을 시작하지 못했습니다.' })
    } finally {
      setStarting(false)
    }
  }, [starting, running, refreshRuns])

  const reload = useCallback(() => { void load() }, [load])

  return {
    open, loading, loadError, draft, dirty, invalidReason, saving, starting, running, runs, nextRunAt, notice,
    openModal, closeModal, setEnabled, toggleWeekday, setRunTime, save, runNow, reload,
  }
}
