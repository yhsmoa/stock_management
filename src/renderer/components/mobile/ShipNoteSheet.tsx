/* ================================================================
   모바일 출고리스트 — 출고요청 전체 보기 (사입 화면에서 적은 글, 읽기만)
   ================================================================ */

import React from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import MobileSheetFrame, { SheetItemInfo } from './MobileSheetFrame'

const ShipNoteSheet: React.FC<{ item: OutboundCartItem; onClose: () => void }> = ({ item, onClose }) => (
  <MobileSheetFrame title="🚀 출고요청" onClose={onClose}>
    <SheetItemInfo item={item} />
    <div className="mob-ship-text">{item.ship_note}</div>
    <button type="button" className="mob-btn ghost" onClick={onClose}>닫기</button>
  </MobileSheetFrame>
)

export default ShipNoteSheet
