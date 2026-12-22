/* ================================================================
   모바일 출고리스트 — 출고박스 시트
   - item 없음 : 지금 담는 박스 고르기 (다음 [찾음] 부터 이 번호로 저장)
   - item 있음 : 이미 처리한 그 줄의 박스만 바꾸기
   ================================================================ */

import React, { useMemo } from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import { buildBoxOptions, nextBoxNo } from '../../services/mobileOutboundRules'
import MobileSheetFrame, { SheetItemInfo } from './MobileSheetFrame'

interface Props {
  items: OutboundCartItem[]
  item: OutboundCartItem | null
  currentBox: number
  onClose: () => void
  onPickCurrent: (boxNo: number) => void
  onPickItem: (item: OutboundCartItem, boxNo: number) => void
}

const BoxSheet: React.FC<Props> = ({ items, item, currentBox, onClose, onPickCurrent, onPickItem }) => {
  const selected = item ? item.box_no : currentBox
  // 지금 담는 박스는 아직 아무것도 안 담았어도 고를 수 있어야 한다
  const options = useMemo(() => buildBoxOptions(items, currentBox), [items, currentBox])
  const next = nextBoxNo(items)
  const pick = (boxNo: number) => (item ? onPickItem(item, boxNo) : onPickCurrent(boxNo))

  return (
    <MobileSheetFrame title={item ? '이 상품의 박스 바꾸기' : '지금 담는 박스'} onClose={onClose}>
      {item ? <SheetItemInfo item={item} /> : <p>[찾음] · [부족] 을 누르면 고른 박스 번호로 저장됩니다.</p>}
      <div className="mob-boxgrid">
        {options.map(({ boxNo, lineCount }) => (
          <button type="button" key={boxNo} className={boxNo === selected ? 'cur' : ''} onClick={() => pick(boxNo)}>
            <b>📦 {boxNo}</b>
            <small>{lineCount > 0 ? `${lineCount}건 담음` : '비어 있음'}</small>
          </button>
        ))}
      </div>
      <button type="button" className="mob-btn primary" disabled={next === selected} onClick={() => pick(next)}>
        다음 박스 📦 {next}
      </button>
      <button type="button" className="mob-btn ghost" onClick={onClose}>닫기</button>
    </MobileSheetFrame>
  )
}

export default BoxSheet
