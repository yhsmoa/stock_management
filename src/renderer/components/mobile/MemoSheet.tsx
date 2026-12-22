/* ================================================================
   모바일 출고리스트 — 메모 시트 (줄마다 하나, 처리 상태와 별개로 저장)
   ================================================================ */

import React, { useState } from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import MobileSheetFrame, { SheetItemInfo } from './MobileSheetFrame'

const MEMO_MAX_LENGTH = 500

interface Props {
  item: OutboundCartItem
  saving: boolean
  onClose: () => void
  /** 빈 글자 = 지우기 */
  onSave: (item: OutboundCartItem, memo: string) => void
  onReject: (message: string) => void
}

const MemoSheet: React.FC<Props> = ({ item, saving, onClose, onSave, onReject }) => {
  const [text, setText] = useState(item.memo ?? '')

  const save = () => {
    if (text.trim()) onSave(item, text)
    else onReject('메모를 입력하세요. 지우려면 [지우기]')
  }

  return (
    <MobileSheetFrame title={item.memo ? '메모 수정' : '메모'} onClose={onClose}>
      <SheetItemInfo item={item} />
      <textarea
        autoFocus maxLength={MEMO_MAX_LENGTH} value={text} aria-label="메모"
        placeholder="예) 박스 찢어짐 · 2개만 있음 · 색상 다름"
        onChange={(e) => setText(e.target.value)}
      />
      <div className="mob-sheet-row">
        <button type="button" className="mob-btn" disabled={saving || !item.memo} onClick={() => onSave(item, '')}>
          지우기
        </button>
        <button type="button" className="mob-btn primary" disabled={saving} onClick={save}>
          {saving ? '저장 중…' : '저장'}
        </button>
      </div>
      <button type="button" className="mob-btn ghost" onClick={onClose}>닫기</button>
    </MobileSheetFrame>
  )
}

export default MemoSheet
