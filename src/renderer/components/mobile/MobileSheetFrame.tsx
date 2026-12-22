/* ================================================================
   모바일 — 아래에서 올라오는 시트 틀 (바깥을 누르면 닫힌다)
   ================================================================ */

import React from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import { locationText } from '../../services/mobileOutboundRules'

interface Props {
  title: string
  onClose: () => void
  children: React.ReactNode
}

const MobileSheetFrame: React.FC<Props> = ({ title, onClose, children }) => (
  <div className="mob-sheet-back" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
    <div className="mob-sheet" role="dialog" aria-modal="true" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </div>
  </div>
)

/** 시트 제목 아래 — 어느 줄인지 (위치 · 바코드 · 상품명) */
export const SheetItemInfo: React.FC<{ item: OutboundCartItem }> = ({ item }) => (
  <p>
    <b>{locationText(item.location)}</b> · {item.barcode}
    <span className="name">{[item.item_name, item.option_name].filter(Boolean).join(', ')}</span>
  </p>
)

export default MobileSheetFrame
