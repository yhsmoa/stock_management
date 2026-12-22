import React, { useState } from 'react'
import Button from '../common/Button'
import type { BoxSummary, BoxView } from '../../services/shipmentCartBoxRules'
import type { BoxTarget } from '../../pages/useShipmentCartBoxes'
import { theme } from '../../styles/theme'

/* ================================================================
   체크한 줄을 한꺼번에 박스로 — 옮기는 수량은 보는 범위에 따라 다르다
   ================================================================ */

interface OutboundBoxMoveBarProps {
  boxes: BoxSummary[]
  view: BoxView
  checkedCount: number
  disabled: boolean
  onMove: (target: BoxTarget) => void
}

const NEW_BOX_VALUE = 'new'

/** 무엇을 옮기는지 — 보는 범위마다 다르다 */
function movingText(view: BoxView, count: string): string {
  if (view === 'all') return `선택한 ${count}줄의 찾은 수량 전부(이미 다른 박스에 담은 것 포함)를`
  if (view === 'unboxed') return `선택한 ${count}줄의 미배정 수량을`
  return `📦${view} 에 담긴 선택한 ${count}줄의 수량 전부를`
}

const OutboundBoxMoveBar: React.FC<OutboundBoxMoveBarProps> = ({
  boxes, view, checkedCount, disabled, onMove,
}) => {
  const [selected, setSelected] = useState('')   // '' = 미선택
  const targets = boxes.filter((box) => box.boxNo !== view)
  // 고른 박스가 지워졌거나 지금 보는 박스면 다시 고르게 한다
  const value = selected === NEW_BOX_VALUE || targets.some((box) => String(box.boxNo) === selected) ? selected : ''

  return (
    <div style={{
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '8px',
      padding: '8px 14px',
      marginBottom: '12px',
      borderRadius: theme.radius.md,
      backgroundColor: theme.colors.primaryLight,
      fontSize: theme.fontSize.base,
      color: theme.colors.textPrimary,
    }}>
      <span>{movingText(view, checkedCount.toLocaleString())}</span>
      <select
        aria-label="옮길 박스"
        value={value}
        onChange={(e) => setSelected(e.target.value)}
        disabled={disabled}
        style={{ ...theme.input, padding: '6px 10px' }}
      >
        <option value="">박스 선택</option>
        {targets.map(({ boxNo }) => <option key={boxNo} value={boxNo}>📦{boxNo}</option>)}
        <option value={NEW_BOX_VALUE}>+ 새 박스</option>
      </select>
      <span>(으)로</span>
      <Button
        onClick={() => onMove(value === NEW_BOX_VALUE ? NEW_BOX_VALUE : Number(value))}
        disabled={disabled || value === ''}
        style={{ padding: '6px 14px', whiteSpace: 'nowrap' }}
      >
        옮기기
      </Button>
    </div>
  )
}

export default OutboundBoxMoveBar
