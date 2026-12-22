/* ================================================================
   모바일 출고리스트 — 박스 이동 시트
   이 줄이 담긴 박스(또는 미배정)에서 몇 개를 어디로 옮길지 고른다.
   고르는 곳: 카트의 다른 박스 · 새 박스(옮길 때 만든다) · 박스에서 빼기(미배정으로)
   ================================================================ */

import React, { useState } from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import {
  boxText,
  parsePadQty,
  type BoxContent,
  type BoxMoveTarget,
} from '../../services/mobileOutboundRules'
import BoxTiles from './BoxTiles'
import MobileSheetFrame, { SheetItemInfo } from './MobileSheetFrame'
import QtyPad from './QtyPad'

const MIN_MOVE_QTY = 1

interface Props {
  item: OutboundCartItem
  /** null = 미배정 */
  from: number | null
  /** 그 박스에 담긴 이 줄의 수량 */
  max: number
  contents: BoxContent[]
  currentBox: number
  onClose: () => void
  onMove: (target: BoxMoveTarget, qty: number) => void
  onReject: (message: string) => void
}

const BoxMoveSheet: React.FC<Props> = ({
  item, from, max, contents, currentBox, onClose, onMove, onReject,
}) => {
  const [value, setValue] = useState(String(max))
  const [padOpen, setPadOpen] = useState(false)
  const [target, setTarget] = useState<BoxMoveTarget | null>(currentBox === from ? null : currentBox)

  const parsed = parsePadQty(value, max)
  const qty = parsed !== null && parsed >= MIN_MOVE_QTY ? parsed : null
  const step = (diff: number) => setValue(String(Math.min(max, Math.max(MIN_MOVE_QTY, (qty ?? 0) + diff))))

  return (
    <MobileSheetFrame title={`${boxText(from)} 에서 옮기기`} onClose={onClose}>
      <SheetItemInfo item={item} />

      {/* ── 몇 개 (가운데 숫자를 누르면 숫자 패드) ── */}
      <div className="lab">몇 개를 옮길까요?</div>
      {padOpen ? (
        <QtyPad
          value={value} max={max} placeholder="옮길 개수" onChange={setValue}
          onReject={() => onReject(`${max}개까지 옮길 수 있어요`)}
        />
      ) : (
        <div className="mob-stepper">
          <button type="button" aria-label="하나 줄이기" disabled={qty === MIN_MOVE_QTY} onClick={() => step(-1)}>−</button>
          <button type="button" className="value" onClick={() => { setValue(''); setPadOpen(true) }}>
            {value}<small>/ {max}개</small>
          </button>
          <button type="button" aria-label="하나 늘리기" disabled={qty === max} onClick={() => step(1)}>+</button>
          <button type="button" className="all" onClick={() => setValue(String(max))}>전부</button>
        </div>
      )}

      {/* ── 어디로 ── */}
      <div className="lab">어디로 옮길까요?</div>
      <div className="mob-boxgrid">
        <BoxTiles
          contents={contents} currentBox={currentBox} exclude={from}
          selected={typeof target === 'number' ? target : null} onPick={setTarget}
        />
        <button type="button" className={target === 'new' ? 'cur' : ''} onClick={() => setTarget('new')}>
          <b>새 박스</b><small>다음 번호로 만듦</small>
        </button>
        {from !== null && (
          <button type="button" className={target === 'unbox' ? 'cur' : ''} onClick={() => setTarget('unbox')}>
            <b>박스에서 빼기</b><small>미배정으로</small>
          </button>
        )}
      </div>

      <div className="mob-sheet-row short">
        <button type="button" className="mob-btn" onClick={onClose}>취소</button>
        <button
          type="button" className="mob-btn primary" disabled={qty === null || target === null}
          onClick={() => { if (qty !== null && target !== null) onMove(target, qty) }}
        >
          옮기기
        </button>
      </div>
    </MobileSheetFrame>
  )
}

export default BoxMoveSheet
