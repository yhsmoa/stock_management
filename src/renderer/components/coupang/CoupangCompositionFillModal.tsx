/* ================================================================
   상품관리 — 혼용률 채우기(주문내역) 모달 (2026-12-12)
   - 계산 중 → 미리 보기(건수 · 채울 목록 일부) → [저장] → 결과
   - 규칙: services/compositionFillRules.ts · 상태: useCompositionFill
   ================================================================ */

import React from 'react'
import type { CompositionFillState } from './useCompositionFill'
import type { CompositionFillPlan } from '../../services/compositionFillRules'
import { num } from './format'

interface Props {
  state: Exclude<CompositionFillState, { phase: 'closed' }>
  onConfirm: () => void
  onClose: () => void
}

/** 미리 보기 목록에 보여 주는 최대 줄 수 */
const PREVIEW_ROWS = 200

const SOURCE_LABEL = { order: '주문', group: '같은 상품' } as const

// ══════════════════════════════════════════════════════════════════
// 건수 4칸
// ══════════════════════════════════════════════════════════════════

function PlanCounts({ plan }: { plan: CompositionFillPlan }) {
  const cells: { label: string; value: number; hint: string }[] = [
    { label: '혼용률 없는 바코드', value: plan.missing, hint: `바코드 ${num(plan.barcodes)}개 중 직접 입력값 · 쿠팡 값이 모두 없는 것` },
    { label: '주문 내역에서 찾음', value: plan.direct, hint: '바코드 또는 옵션 ID 가 같은 주문 — 여럿이면 가장 최근 주문의 값' },
    { label: '같은 상품에서 퍼뜨림', value: plan.spread, hint: '등록상품 ID · 노출상품 ID 가 같은 다른 옵션의 값' },
    { label: '못 찾음', value: plan.notFound, hint: '주문 내역에도 같은 상품에도 값이 없음 — 상품 상세 [라벨] 탭에서 직접 입력' },
  ]
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
      {cells.map((c) => (
        <div key={c.label} className="cp-result-box" title={c.hint} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ color: '#4B5563' }}>{c.label}</span>
          <strong className="cp-num" style={{ fontSize: 18 }}>{num(c.value)}</strong>
        </div>
      ))}
    </div>
  )
}

// ══════════════════════════════════════════════════════════════════
// 모달
// ══════════════════════════════════════════════════════════════════

const CoupangCompositionFillModal: React.FC<Props> = ({ state, onConfirm, onClose }) => {
  const plan = state.phase === 'loading' ? null : state.plan
  const saving = state.phase === 'saving'

  return (
    <div className="cp-overlay" role="dialog" aria-modal="true" aria-labelledby="cp-comp-fill-title">
      <div className="cp-modal cp-modal-wide">
        <div>
          <h2 id="cp-comp-fill-title" className="cp-modal-title">혼용률 채우기 (주문 내역)</h2>
          <div className="cp-modal-desc">
            라벨 혼용률이 없는 바코드(직접 입력값 · 쿠팡 값 모두 없음)를 중국 주문 내역의 혼용률로 채웁니다.
            주문에 없는 옵션은 같은 상품(등록상품 ID · 노출상품 ID)의 다른 옵션 값을 씁니다. 아이템관리 › 상품정보의 빈칸만 채우고, 이미 있는 값은 바꾸지 않습니다.
          </div>
        </div>

        {/* ── 계산 중 ── */}
        {state.phase === 'loading' && <div className="cp-progress-msg">{state.message}</div>}

        {/* ── 건수 ── */}
        {plan && <PlanCounts plan={plan} />}
        {plan && plan.spreadConflicted > 0 && (
          <div style={{ fontSize: 12, color: '#4B5563' }}>
            같은 상품에서 퍼뜨린 {num(plan.spread)}개 중 {num(plan.spreadConflicted)}개는 상품 안 값이 서로 달라 가장 많은 바코드가 가진 값(같으면 가장 최근 값)을 골랐습니다.
          </div>
        )}

        {/* ── 미리 보기 목록 ── */}
        {state.phase === 'preview' && state.plan.fills.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="cp-section-label">채울 값 · {num(state.plan.fills.length)}개</div>
            <ul className="cp-error-list">
              {state.plan.fills.slice(0, PREVIEW_ROWS).map((f) => (
                <li key={f.barcode}>
                  <span className="cp-mono">{f.barcode}</span> — {f.composition}
                  <span style={{ color: '#9CA3AF' }}> · {SOURCE_LABEL[f.source]}{f.conflicted ? ' (값 갈림)' : ''}</span>
                </li>
              ))}
              {state.plan.fills.length > PREVIEW_ROWS && <li>… 외 {num(state.plan.fills.length - PREVIEW_ROWS)}개</li>}
            </ul>
          </div>
        )}

        {/* ── 저장 중 · 결과 · 오류 ── */}
        {saving && <div className="cp-progress-msg">{state.message}</div>}
        {state.phase === 'done' && (
          <div className="cp-result-box">
            채움 <strong className="cp-num">{num(state.result.filled)}</strong> · 새 행 <strong className="cp-num">{num(state.result.created)}</strong>
            {state.result.skipped > 0 && <> · 그사이 값이 생겨 건너뜀 <strong className="cp-num">{num(state.result.skipped)}</strong></>}
            {' '}— 목록을 다시 불러옵니다.
          </div>
        )}
        {state.phase === 'error' && (
          <div className="cp-result-box" style={{ color: '#B91C1C' }}>
            {state.plan ? '저장 중 오류 — 일부만 저장됐을 수 있습니다. 다시 누르면 남은 빈칸만 채웁니다. ' : ''}{state.message}
          </div>
        )}

        <div className="cp-modal-actions">
          <button type="button" className="cp-btn" disabled={saving} onClick={onClose}>
            {state.phase === 'done' || state.phase === 'error' ? '닫기' : '취소'}
          </button>
          {(state.phase === 'preview' || saving) && (
            <button
              type="button"
              className="cp-btn cp-btn-primary"
              disabled={saving || state.plan.fills.length === 0}
              onClick={onConfirm}
            >
              {saving ? '저장 중…' : `저장 (${num(state.plan.fills.length)}개)`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export default CoupangCompositionFillModal
