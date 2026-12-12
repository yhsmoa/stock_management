/* ================================================================
   상품관리 — [혼용률 채우기] 상태 (2026-12-12)
   - 누르면 계산만 해서 건수를 보여 주고(미리 보기), [저장] 을 눌러야 si_item_info 에 쓴다
   - 저장이 끝나면 onSaved (목록 다시 읽기 — 🖨 잠금 · 키즈 표시가 새 혼용률로 다시 계산된다)
   - 조회 · 저장은 services/compositionFillService.ts
   ================================================================ */

import { useCallback, useRef, useState } from 'react'
import {
  loadCompositionFillPlan,
  saveCompositionFills,
  type CompositionFillSaveResult,
} from '../../services/compositionFillService'
import type { CompositionFillPlan } from '../../services/compositionFillRules'

// ── 타입 ──────────────────────────────────────────────────────────

export type CompositionFillState =
  | { phase: 'closed' }
  | { phase: 'loading'; message: string }
  | { phase: 'preview'; plan: CompositionFillPlan }
  | { phase: 'saving'; plan: CompositionFillPlan; message: string }
  | { phase: 'done'; plan: CompositionFillPlan; result: CompositionFillSaveResult }
  | { phase: 'error'; message: string; plan: CompositionFillPlan | null }

/** supabase 오류는 Error 가 아닌 객체로 오기도 한다 */
function errorText(err: unknown): string {
  const e = err as { message?: string } | null
  return e?.message || String(err)
}

// ══════════════════════════════════════════════════════════════════
// 훅
// ══════════════════════════════════════════════════════════════════

export function useCompositionFill(userId: string, onSaved: () => void) {
  const [state, setState] = useState<CompositionFillState>({ phase: 'closed' })
  /** 창을 닫았다 다시 열면 앞선 계산 결과를 버린다 */
  const runIdRef = useRef(0)

  // ── 열기 = 미리 보기 계산 ──
  const open = useCallback(async () => {
    const runId = ++runIdRef.current
    setState({ phase: 'loading', message: '주문 DB 확인 중…' })
    try {
      const plan = await loadCompositionFillPlan(userId, (message) => {
        if (runIdRef.current === runId) setState({ phase: 'loading', message })
      })
      if (runIdRef.current === runId) setState({ phase: 'preview', plan })
    } catch (err) {
      console.error('[혼용률 채우기] 계산 실패:', err)
      if (runIdRef.current === runId) setState({ phase: 'error', message: errorText(err), plan: null })
    }
  }, [userId])

  // ── 저장 ──
  const confirm = useCallback(async () => {
    if (state.phase !== 'preview') return
    const { plan } = state
    const runId = ++runIdRef.current
    setState({ phase: 'saving', plan, message: '저장 준비 중…' })
    try {
      const result = await saveCompositionFills(userId, plan.fills, (message) => {
        if (runIdRef.current === runId) setState({ phase: 'saving', plan, message })
      })
      if (runIdRef.current === runId) setState({ phase: 'done', plan, result })
    } catch (err) {
      console.error('[혼용률 채우기] 저장 실패:', err)
      // 일부는 이미 저장됐을 수 있다 — 빈칸만 채우므로 다시 눌러 남은 것을 이어서 채우면 된다
      if (runIdRef.current === runId) setState({ phase: 'error', message: errorText(err), plan })
    } finally {
      onSaved()
    }
  }, [state, userId, onSaved])

  // ── 닫기 — 저장 중에는 닫지 않는다 ──
  const close = useCallback(() => {
    if (state.phase === 'saving') return
    runIdRef.current++
    setState({ phase: 'closed' })
  }, [state.phase])

  const running = state.phase === 'loading' || state.phase === 'saving'
  return { state, open, confirm, close, running }
}
