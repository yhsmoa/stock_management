/* ================================================================
   개인주문 [장바구니] › [자동 설정] 창
   - 위: 자동 실행 켜기 · 요일 · 시각 → [저장]
   - 아래: 최근 실행 기록(언제 · 어떻게 끝났는지 · 건수) + [지금 실행]
   - 상태 · 동작은 useAutoOrderSettings, 실행은 서버(src/server/autoOrder).
   - 모양은 개인주문의 다른 창과 같은 틀(modal-overlay · order-modal-*) + .po-auto- (PersonalOrder.css)
   ================================================================ */

import React from 'react'
import type { AutoOrderSettingsState } from './useAutoOrderSettings'
import RunTimePicker from './RunTimePicker'
import type { AutoOrderRun } from '../../services/autoOrderService'
import {
  AUTO_ORDER_RUN_STATUS,
  AUTO_ORDER_STARTED_BY,
  RUN_STALE_MS,
  WEEKDAY_DISPLAY_ORDER,
  WEEKDAY_LABELS,
  type AutoOrderResult,
} from '../../../shared/autoOrderRules'

// ── 화면 상수 ─────────────────────────────────────────────────────
const MODAL_WIDTH = 560

// ══════════════════════════════════════════════════════════════════
// 표시 문구
// ══════════════════════════════════════════════════════════════════

const dateTimeFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short',
  hour: '2-digit', minute: '2-digit', hour12: false,
})

/** 'M. D. (요일) HH:MM' — 한국 시간 */
function formatDateTime(value: string | Date | null): string {
  if (!value) return ''
  const date = typeof value === 'string' ? new Date(value) : value
  return Number.isNaN(date.getTime()) ? '' : dateTimeFormat.format(date)
}

type RunTone = 'running' | 'ok' | 'warn' | 'error'

/** 실행 기록의 상태 표시 — 실행 중인데 오래 갱신이 없으면 '끊김' */
function runBadge(run: AutoOrderRun, nowMs: number): { text: string; tone: RunTone } {
  if (run.status === AUTO_ORDER_RUN_STATUS.RUNNING) {
    const stale = nowMs - new Date(run.heartbeat_at).getTime() > RUN_STALE_MS
    return stale
      ? { text: '끊김', tone: 'error' }
      : { text: run.step ? `실행 중 · ${run.step}` : '실행 중', tone: 'running' }
  }
  if (run.status === AUTO_ORDER_RUN_STATUS.SUCCESS) return { text: '완료', tone: 'ok' }
  if (run.status === AUTO_ORDER_RUN_STATUS.PARTIAL) return { text: '일부만 됨', tone: 'warn' }
  return { text: '실패', tone: 'error' }
}

/** 건수 한 줄 — 지나간 단계의 값만 */
function countLine(result: AutoOrderResult | null): string {
  if (!result) return ''
  const parts: string[] = []
  if (result.synced !== undefined) parts.push(`주문 ${result.synced.toLocaleString()}줄`)
  if (result.barcodeTargets) parts.push(`바코드 ${result.barcodeLinked ?? 0}/${result.barcodeTargets}`)
  if (result.ackTargets !== undefined) parts.push(`주문확인 ${result.ackSucceeded ?? 0}/${result.ackTargets}묶음`)
  if (result.unorderedLines !== undefined) parts.push(`미주문 ${result.unorderedLines}줄`)
  if (result.stockCoveredLines) parts.push(`재고로 ${result.stockCoveredLines}줄`)
  if (result.cartLines !== undefined) parts.push(`장바구니 ${result.cartLines}줄 · ${result.cartQty ?? 0}개`)
  return parts.join(' · ')
}

// ══════════════════════════════════════════════════════════════════
// 실행 기록 한 줄
// ══════════════════════════════════════════════════════════════════

const RunItem: React.FC<{ run: AutoOrderRun; nowMs: number }> = ({ run, nowMs }) => {
  const badge = runBadge(run, nowMs)
  const counts = countLine(run.result)
  return (
    <li className="po-auto-run">
      <div className="po-auto-run-head">
        <span className="po-auto-run-time">{formatDateTime(run.started_at)}</span>
        <span className="po-auto-run-kind">
          {run.started_by === AUTO_ORDER_STARTED_BY.SCHEDULE ? '예약' : '직접'}
        </span>
        <span className={`po-auto-badge ${badge.tone}`}>{badge.text}</span>
      </div>
      {run.message && <div className="po-auto-run-message">{run.message}</div>}
      {counts && <div className="po-auto-run-counts">{counts}</div>}
    </li>
  )
}

// ══════════════════════════════════════════════════════════════════
// 창
// ══════════════════════════════════════════════════════════════════

const AutoOrderSettingsModal: React.FC<{ state: AutoOrderSettingsState }> = ({ state }) => {
  if (!state.open) return null

  const busy = state.saving || state.starting
  const blocked = state.loading || state.loadError !== null
  const nowMs = Date.now()

  return (
    <div className="modal-overlay" onClick={busy ? undefined : state.closeModal}>
      <div className="modal-content po-auto-modal" style={{ width: MODAL_WIDTH }} onClick={(e) => e.stopPropagation()}>
        <h3 className="po-auto-title">개인주문 자동 주문</h3>
        <p className="po-auto-desc">
          정해 둔 요일 · 시각에 서버가 자동으로 실행합니다 (이 화면이 꺼져 있어도 됩니다).
          주문 업데이트 → 바코드 연결 → 결제완료 전부 주문확인 → 상품준비중의 미주문 상품을
          창고 재고만큼 빼고 장바구니로 전송합니다. Purchase Agent 장바구니에 '개인주문 자동' ·
          '개인주문 자동 확인필요' 두 카트로 담기고, 주문은 거기서 직접 누릅니다.
        </p>

        {/* ── 읽기 실패 ─────────────────────────────────────── */}
        {state.loadError && (
          <div className="po-auto-notice error">
            {state.loadError}{' '}
            <button type="button" className="po-auto-link" onClick={state.reload}>다시 읽기</button>
          </div>
        )}

        {/* ── 설정 ─────────────────────────────────────────── */}
        <div className="order-modal-section">
          <div className="order-modal-section-title">실행 설정</div>

          <label className="order-modal-checkbox">
            <input
              type="checkbox"
              checked={state.draft.enabled}
              disabled={blocked || busy}
              onChange={(e) => state.setEnabled(e.target.checked)}
            />
            <span style={{ fontWeight: 500 }}>자동 실행 켜기</span>
          </label>

          <div className="po-auto-row">
            <span className="po-auto-label">요일</span>
            <div className="po-auto-weekdays" role="group" aria-label="실행할 요일">
              {WEEKDAY_DISPLAY_ORDER.map((weekday) => {
                const active = state.draft.weekdays.includes(weekday)
                return (
                  <button
                    key={weekday}
                    type="button"
                    className={`po-auto-weekday${active ? ' active' : ''}`}
                    aria-pressed={active}
                    disabled={blocked || busy}
                    onClick={() => state.toggleWeekday(weekday)}
                  >
                    {WEEKDAY_LABELS[weekday]}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="po-auto-row">
            <label className="po-auto-label" htmlFor="po-auto-time">시각</label>
            <RunTimePicker
              id="po-auto-time"
              value={state.draft.runTime}
              disabled={blocked || busy}
              onChange={state.setRunTime}
            />
            <span className="po-auto-hint">한국 시간</span>
          </div>

          <div className="po-auto-next">
            {state.dirty
              ? '저장하지 않은 변경이 있습니다.'
              : state.nextRunAt
                ? `다음 실행: ${formatDateTime(state.nextRunAt)}`
                : '자동 실행이 꺼져 있습니다.'}
            {state.invalidReason && <span className="po-auto-invalid"> {state.invalidReason}</span>}
          </div>
        </div>

        {/* ── 실행 기록 ─────────────────────────────────────── */}
        <div className="order-modal-section">
          <div className="order-modal-section-title po-auto-runs-title">
            <span>최근 실행</span>
            <button
              type="button"
              className="po-btn"
              onClick={state.runNow}
              disabled={blocked || busy || state.running}
              title="정해 둔 시각을 기다리지 않고 지금 한 번 실행합니다 (확인 창이 먼저 뜹니다)"
            >
              {state.starting ? '시작 중...' : state.running ? '실행 중...' : '지금 실행'}
            </button>
          </div>
          {state.loading ? (
            <div className="po-auto-empty">읽는 중...</div>
          ) : state.runs.length === 0 ? (
            <div className="po-auto-empty">아직 실행한 기록이 없습니다.</div>
          ) : (
            <ul className="po-auto-runs">
              {state.runs.map((run) => <RunItem key={run.id} run={run} nowMs={nowMs} />)}
            </ul>
          )}
        </div>

        {/* ── 안내 ─────────────────────────────────────────── */}
        {state.notice && (
          <div className={`po-auto-notice ${state.notice.kind}`}>{state.notice.text}</div>
        )}

        <div className="order-modal-footer">
          <button
            className="po-btn"
            onClick={state.closeModal}
            disabled={busy}
            style={{ background: '#f3f4f6', color: '#374151' }}
          >
            닫기
          </button>
          <button
            className="po-btn po-acknowledge-btn"
            onClick={state.save}
            disabled={blocked || busy || !state.dirty || state.invalidReason !== null}
          >
            {state.saving ? '저장 중...' : '저장'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default AutoOrderSettingsModal
