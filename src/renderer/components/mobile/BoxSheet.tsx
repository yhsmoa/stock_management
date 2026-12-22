/* ================================================================
   모바일 출고리스트 — 지금 담는 박스 시트
   카트의 박스(빈 박스 포함)에서 고르거나 [새 박스] 를 만든다.
   고른 박스가 다음 [찾음] · [부족] 부터 쓰인다.
   ================================================================ */

import React from 'react'
import type { BoxContent } from '../../services/mobileOutboundRules'
import BoxTiles from './BoxTiles'
import MobileSheetFrame from './MobileSheetFrame'

interface Props {
  contents: BoxContent[]
  currentBox: number
  saving: boolean
  onClose: () => void
  onPick: (boxNo: number) => void
  onCreate: () => void
}

const BoxSheet: React.FC<Props> = ({ contents, currentBox, saving, onClose, onPick, onCreate }) => (
  <MobileSheetFrame title="지금 담는 박스" onClose={onClose}>
    <p>[찾음] · [부족] 을 누르면 고른 박스에 담깁니다.</p>
    <div className="mob-boxgrid">
      <BoxTiles contents={contents} currentBox={currentBox} selected={currentBox} onPick={onPick} />
    </div>
    <button type="button" className="mob-btn primary" disabled={saving} onClick={onCreate}>
      {saving ? '저장 중…' : '새 박스'}
    </button>
    <button type="button" className="mob-btn ghost" onClick={onClose}>닫기</button>
  </MobileSheetFrame>
)

export default BoxSheet
