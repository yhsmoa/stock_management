/* ================================================================
   모바일 출고리스트 — [부족] 키패드 시트 (찾은 수량 0 ~ 배정 수량)
   ================================================================ */

import React, { useState } from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import { parsePadQty } from '../../services/mobileOutboundRules'
import MobileSheetFrame, { SheetItemInfo } from './MobileSheetFrame'
import QtyPad from './QtyPad'

interface Props {
  item: OutboundCartItem
  onClose: () => void
  onConfirm: (item: OutboundCartItem, pickedQty: number) => void
  onReject: (message: string) => void
}

const ShortQtySheet: React.FC<Props> = ({ item, onClose, onConfirm, onReject }) => {
  const [value, setValue] = useState(item.picked_qty === null ? '' : String(item.picked_qty))
  const max = item.alloc_qty
  const qty = parsePadQty(value, max)

  return (
    <MobileSheetFrame title="찾은 수량" onClose={onClose}>
      <SheetItemInfo item={item} />
      <QtyPad
        value={value} max={max} placeholder="찾은 개수" onChange={setValue}
        onReject={() => onReject(`이 카드는 ${max}개까지예요`)}
      />
      <div className="mob-note">찾은 개수만 누르세요. 하나도 없으면 <b>0</b></div>
      <div className="mob-sheet-row short">
        <button type="button" className="mob-btn" onClick={onClose}>취소</button>
        <button
          type="button" className="mob-btn primary" disabled={qty === null}
          onClick={() => { if (qty !== null) onConfirm(item, qty) }}
        >
          확인
        </button>
      </div>
    </MobileSheetFrame>
  )
}

export default ShortQtySheet
