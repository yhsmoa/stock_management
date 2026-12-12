// ═══════════════════════════════════════════════════════════════════
// BoxLocationGroupCard — 박스라벨의 '재고에 있는 위치' 한 묶음 (앞부분이 같은 위치들: H01 ~ H60)
//   · 위치 칩을 눌러 하나씩 담고 뺀다 / [모두 선택] 으로 묶음째
//   · [새로 담기] — 가장 큰 번호 다음부터 새 번호를 만든다 (H60 → H61 ~ H70)
//     끝 숫자가 없는 묶음(그 밖의 위치)에는 없다
// ═══════════════════════════════════════════════════════════════════

import React, { useState } from 'react'
import { nextBoxLocations, type BoxLocationGroup } from '../../services/boxLabelCodes'

/** [다음 번호] 의 기본 개수 · 한 번에 만들 수 있는 최대 개수 */
const DEFAULT_NEXT_COUNT = 10
const NEXT_COUNT_MAX = 100

interface Props {
  group: BoxLocationGroup
  selected: ReadonlySet<string>
  /** 위치 → 지금 들어 있는 수량 (칩 설명) */
  qtyByCode: ReadonlyMap<string, number>
  disabled: boolean
  onToggle: (code: string) => void
  /** 묶음의 위치를 모두 담거나(on) 뺀다 */
  onSetAll: (codes: readonly string[], on: boolean) => void
  /** 새 번호 담기 */
  onAddNew: (codes: readonly string[]) => void
}

const BoxLocationGroupCard: React.FC<Props> = ({
  group, selected, qtyByCode, disabled, onToggle, onSetAll, onAddNew,
}) => {
  const [countText, setCountText] = useState(String(DEFAULT_NEXT_COUNT))

  const allOn = group.codes.every(c => selected.has(c))
  const count = Number(countText)
  const countValid = /^\d+$/.test(countText.trim()) && count >= 1 && count <= NEXT_COUNT_MAX
  const nextCodes = countValid ? nextBoxLocations(group, count) : []

  const title = !group.numbered
    ? '그 밖의 위치'
    : `${group.codes[0]} ~ ${group.codes[group.codes.length - 1]}`

  return (
    <div className="bxl-group">
      <div className="bxl-group-head">
        <strong className="bxl-group-title">{title}</strong>
        <span className="bxl-hint">{group.codes.length.toLocaleString()}개</span>
        <button type="button" className="bxl-link-btn" onClick={() => onSetAll(group.codes, !allOn)} disabled={disabled}>
          {allOn ? '모두 빼기' : '모두 선택'}
        </button>

        {/* ── 다음 번호 (재고에 아직 없는 새 위치) ── */}
        {group.numbered && (
          <span className="bxl-next">
            <span className="bxl-hint">다음 번호</span>
            <input
              type="text"
              inputMode="numeric"
              className={`bxl-count-input${countValid ? '' : ' is-invalid'}`}
              value={countText}
              onChange={e => setCountText(e.target.value)}
              onFocus={e => e.currentTarget.select()}
              disabled={disabled}
              aria-label={`${title} 다음 번호 개수`}
            />
            <span className="bxl-hint">개</span>
            <button
              type="button"
              className="purchase-btn"
              onClick={() => onAddNew(nextCodes)}
              disabled={disabled || nextCodes.length === 0}
              title={nextCodes.length > 0 ? `${nextCodes[0]} ~ ${nextCodes[nextCodes.length - 1]}` : `1 ~ ${NEXT_COUNT_MAX} 의 숫자`}
            >
              새로 담기
            </button>
          </span>
        )}
      </div>

      <div className="bxl-chips">
        {group.codes.map(code => (
          <button
            key={code}
            type="button"
            className={`bxl-chip${selected.has(code) ? ' is-on' : ''}`}
            title={`재고 ${(qtyByCode.get(code) ?? 0).toLocaleString()}개`}
            onClick={() => onToggle(code)}
            disabled={disabled}
            aria-pressed={selected.has(code)}
          >
            {code}
          </button>
        ))}
      </div>
    </div>
  )
}

export default BoxLocationGroupCard
