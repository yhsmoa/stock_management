/* ================================================================
   모바일 — 박스 고르기 칸들 (지금 담는 박스 · 박스 이동 시트 공용, .mob-boxgrid 안에 쓴다)
   지금 담는 박스가 아직 만들어지지 않은 번호여도 고를 수 있게 함께 보여 준다
   ================================================================ */

import React from 'react'
import { boxText, mergeBoxNos, type BoxContent } from '../../services/mobileOutboundRules'

interface Props {
  contents: BoxContent[]
  currentBox: number
  selected: number | null
  /** 목록에서 뺄 박스 (옮기기의 출발 박스) */
  exclude?: number | null
  onPick: (boxNo: number) => void
}

function describe(content: BoxContent | undefined): string {
  if (!content) return '담을 때 만들어짐'
  return content.qty > 0 ? `${content.kindCount}종 ${content.qty}개` : '비어 있음'
}

const BoxTiles: React.FC<Props> = ({ contents, currentBox, selected, exclude = null, onPick }) => {
  const existing = contents.flatMap(({ boxNo }) => (boxNo === null ? [] : [boxNo]))
  const boxNos = mergeBoxNos(existing, [currentBox]).filter((boxNo) => boxNo !== exclude)
  return (
    <>
      {boxNos.map((boxNo) => (
        <button type="button" key={boxNo} className={boxNo === selected ? 'cur' : ''} onClick={() => onPick(boxNo)}>
          <b>{boxText(boxNo)}</b>
          <small>{describe(contents.find((content) => content.boxNo === boxNo))}</small>
        </button>
      ))}
    </>
  )
}

export default BoxTiles
