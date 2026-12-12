// ═══════════════════════════════════════════════════════════════════
// 박스라벨 (/label-box — 물류 › 라벨 출력 › 박스라벨)
//   위치 글자 + 그 값 그대로의 바코드 라벨을 [라벨 설정] 의 '박스 라벨' 템플릿으로 인쇄한다.
//   주문 관리(1688-invoice) [재고] › [위치라벨] 창을 이 앱의 위치(si_stocks.location)에 맞춰 옮겼다.
//   왼쪽: 번호 넣기 → 재고에 없는 위치(새 박스) → 재고에 있는 위치 묶음 / 오른쪽: 템플릿 · 이 PC 프린터
//   - 화면 틀 · 버튼은 재고관리와 같은 purchase-* (PurchaseManagement.css),
//     여기에만 필요한 규칙은 BoxLabel.css (.bxl-)
//   - 상태 · 동작은 useBoxLabel, 규칙은 services/boxLabelCodes.ts · boxLabelService.ts
// ═══════════════════════════════════════════════════════════════════

import React from 'react'
import './PurchaseManagement.css'
import './BoxLabel.css'
import BoxLocationGroupCard from '../components/box-label/BoxLocationGroupCard'
import PrinterAssignPanel from '../components/label/PrinterAssignPanel'
import { usePrinterAssignments } from '../components/label/usePrinterAssignments'
import { useBoxLabel } from './useBoxLabel'
import { BOX_LABEL_COPIES_MAX } from '../services/boxLabelCodes'

const BoxLabel: React.FC = () => {
  const s = useBoxLabel()
  // 이 PC 프린터 지정 — [라벨 설정] 프린터 탭 · 상품 라벨 창과 같은 저장소
  const printers = usePrinterAssignments(true)

  const isReady = s.loadState.kind === 'ready'
  const locked = s.isPrinting

  // Enter (한글 조합 중 Enter 는 글자 확정이라 넘긴다)
  const onEnter = (action: () => void) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) action()
  }

  return (
    <div className="purchase-container">
      {/* ── 상단: 타이틀 | 장수 · 인쇄 ───────────────────────── */}
      <div className="purchase-top-actions">
        <div className="purchase-toolbar-left">
          <h1 className="purchase-title">박스라벨</h1>
        </div>
        <div className="purchase-toolbar-right">
          <button className="purchase-btn" onClick={s.reload} disabled={locked || s.loadState.kind === 'loading'} title="재고의 위치 · 템플릿을 다시 읽습니다">
            새로고침
          </button>
          <label className="bxl-copies">
            위치마다
            <input
              type="text"
              inputMode="numeric"
              className={`bxl-count-input${s.copiesValid ? '' : ' is-invalid'}`}
              value={s.copiesText}
              onChange={e => s.setCopiesText(e.target.value)}
              onFocus={e => e.currentTarget.select()}
              disabled={locked}
              title={`1 ~ ${BOX_LABEL_COPIES_MAX}`}
              aria-label="위치마다 뽑을 장수"
            />
            장
          </label>
          <button
            className="purchase-btn bxl-print-btn"
            onClick={() => void s.print()}
            disabled={!s.canPrint}
            title={s.canPrint ? '담긴 위치를 번호순으로 인쇄합니다' : s.printBlockedReason}
          >
            {s.isPrinting ? '인쇄 중...' : `인쇄 (${s.sheets.toLocaleString()}장)`}
          </button>
        </div>
      </div>

      {/* ── 1) 번호 넣기 ─────────────────────────────────────── */}
      <div className="bxl-input-row">
        <input
          ref={s.inputRef}
          className="bxl-input"
          type="text"
          placeholder="위치 넣기 — 예: H61~H70, Z01"
          value={s.text}
          onChange={e => s.setText(e.target.value)}
          onKeyDown={onEnter(s.submitInput)}
          disabled={locked || !isReady}
          aria-label="위치 넣기"
        />
        <button className="purchase-btn bxl-add-btn" onClick={s.submitInput} disabled={locked || !isReady || !s.text.trim()}>
          담기
        </button>
      </div>
      <div className="bxl-hint bxl-input-hint">
        쉼표로 여러 개, ~ 로 이어진 번호를 한 번에 담습니다. 스캔해도 됩니다. 재고에 아직 없는 위치도 담아서 뽑을 수 있습니다.
      </div>

      {/* ── 안내: 읽기 실패(다시 시도) · 담기/인쇄 결과 ─────────── */}
      {s.loadState.kind === 'error' && (
        <div className="bxl-notice bxl-notice-error">
          <span>{s.loadState.message}</span>
          <button className="purchase-btn" onClick={s.reload}>다시 시도</button>
        </div>
      )}
      {s.notice && (
        <div className={`bxl-notice bxl-notice-${s.notice.tone}`} role="status">
          <span>{s.notice.text}</span>
        </div>
      )}

      <div className="bxl-body">
        {/* ════ 왼쪽: 인쇄할 위치 고르기 ════ */}
        <div className="bxl-main">
          {/* ── 담긴 위치 요약 ── */}
          <div className="bxl-summary">
            <strong>인쇄할 위치 {s.codes.length.toLocaleString()}개</strong>
            {s.newCodes.length > 0 && <span className="bxl-hint">(재고에 없는 위치 {s.newCodes.length.toLocaleString()}개)</span>}
            {s.codes.length > 0 && (
              <button type="button" className="bxl-link-btn" onClick={() => s.removeCodes(s.codes)} disabled={locked}>
                모두 빼기
              </button>
            )}
          </div>

          <div className="bxl-scroll">
            {/* ── 재고에 없는 위치 (새 박스 · 직접 넣은 번호) ── */}
            {s.newCodes.length > 0 && (
              <div className="bxl-group is-new">
                <div className="bxl-group-head">
                  <strong className="bxl-group-title">재고에 없는 위치 {s.newCodes.length.toLocaleString()}개</strong>
                  <span className="bxl-hint">새 박스에 붙일 라벨입니다. 누르면 뺍니다.</span>
                  <button type="button" className="bxl-link-btn" onClick={() => s.removeCodes(s.newCodes)} disabled={locked}>
                    모두 빼기
                  </button>
                </div>
                <div className="bxl-chips">
                  {s.newCodes.map(code => (
                    <button
                      key={code}
                      type="button"
                      className="bxl-chip is-on"
                      onClick={() => s.removeCodes([code])}
                      disabled={locked}
                      aria-label={`${code} 빼기`}
                    >
                      {code} ✕
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* ── 2) 재고에 있는 위치 · 3) 다음 번호 ── */}
            <div className="bxl-list-head">
              <strong>재고에 있는 위치 {s.knownCount.toLocaleString()}개</strong>
              <span className="bxl-hint">위치를 눌러 담거나 뺍니다.</span>
            </div>
            {s.loadState.kind === 'loading' ? (
              <div className="bxl-empty">불러오는 중...</div>
            ) : s.loadState.kind === 'error' ? (
              <div className="bxl-empty">위치를 불러오지 못했습니다</div>
            ) : s.groups.length === 0 ? (
              <div className="bxl-empty">재고에 위치가 없습니다. 위에서 위치를 넣어 주세요.</div>
            ) : (
              s.groups.map(group => (
                <BoxLocationGroupCard
                  key={group.key}
                  group={group}
                  selected={s.selected}
                  qtyByCode={s.qtyByCode}
                  disabled={locked}
                  onToggle={s.toggle}
                  onSetAll={s.setAll}
                  onAddNew={s.addCodes}
                />
              ))
            )}
          </div>
        </div>

        {/* ════ 오른쪽: 템플릿 · 이 PC 프린터 ════ */}
        <aside className="bxl-side">
          <div className="bxl-side-card">
            <div className="bxl-side-title">템플릿</div>
            {!isReady ? (
              <div className="bxl-hint">{s.loadState.kind === 'loading' ? '불러오는 중...' : '불러오지 못했습니다'}</div>
            ) : s.templates.length === 0 ? (
              <div className="bxl-side-missing">
                박스 라벨 템플릿이 없습니다. [라벨 설정] 에서 종류가 '박스 라벨' 인 템플릿을 만들어 주세요.
              </div>
            ) : (
              <>
                <select
                  className="bxl-select"
                  value={s.template?.id ?? ''}
                  onChange={e => s.pickTemplate(e.target.value)}
                  disabled={locked}
                  aria-label="박스 라벨 템플릿"
                >
                  {s.templates.map(tpl => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}{tpl.is_default ? ' (기본)' : ''}
                    </option>
                  ))}
                </select>
                {s.template && (
                  <div className="bxl-hint">
                    {s.template.width_mm}×{s.template.height_mm}mm · {s.template.dpi}dpi
                    {s.template.description ? ` · ${s.template.description}` : ''}
                  </div>
                )}
              </>
            )}
          </div>

          <PrinterAssignPanel templates={s.template ? [s.template] : []} printers={printers} disabled={locked} />
        </aside>
      </div>
    </div>
  )
}

export default BoxLabel
