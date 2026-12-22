/* ================================================================
   모바일 출고리스트 — [부족] 키패드 시트 (찾은 수량 0 ~ 배정 수량)
   화면 숫자 패드를 쓴다 — 폰 키보드가 시트를 가리지 않게
   ================================================================ */

import React, { useState } from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import { PAD_KEYS, parsePadQty, pressPadKey, type PadKey } from '../../services/mobileOutboundRules'
import MobileSheetFrame, { SheetItemInfo } from './MobileSheetFrame'

interface Props {
  item: OutboundCartItem
  onClose: () => void
  onConfirm: (item: OutboundCartItem, pickedQty: number) => void
  onReject: (message: string) => void
}

const FN_LABEL: Partial<Record<PadKey, string>> = { clear: '지우기', back: '⌫' }

const ShortQtySheet: React.FC<Props> = ({ item, onClose, onConfirm, onReject }) => {
  const [value, setValue] = useState(item.picked_qty === null ? '' : String(item.picked_qty))
  /** 넘는 자리를 누른 횟수 — key 로 써서 흔들림을 다시 재생한다 */
  const [rejectCount, setRejectCount] = useState(0)
  const max = item.alloc_qty
  const qty = parsePadQty(value, max)

  const press = (key: PadKey) => {
    const result = pressPadKey(value, key, max)
    setValue(result.value)
    if (!result.rejected) return
    setRejectCount((n) => n + 1)
    onReject(`이 카드는 ${max}개까지예요`)
  }

  return (
    <MobileSheetFrame title="찾은 수량" onClose={onClose}>
      <SheetItemInfo item={item} />
      <div
        key={rejectCount}
        className={`mob-pad-value${value === '' ? ' empty' : ''}${rejectCount > 0 ? ' shake' : ''}`}
      >
        <span>{value === '' ? '찾은 개수' : `${value}개`}</span><small>/ {max}개</small>
      </div>
      <div className="mob-pad">
        {PAD_KEYS.map((key) => (
          <button
            type="button" key={key} className={FN_LABEL[key] ? 'fn' : ''}
            aria-label={key === 'back' ? '한 자리 지우기' : undefined} onClick={() => press(key)}
          >
            {FN_LABEL[key] ?? key}
          </button>
        ))}
      </div>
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
