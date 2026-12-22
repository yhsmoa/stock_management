/* ================================================================
   모바일 출고리스트 — 마지막 완료 카드 (요약 · 박스별 담긴 수량 · 부족/없음 줄 목록)
   ================================================================ */

import React from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import {
  boxText,
  findFirstPending,
  locationText,
  type BoxContent,
  type DeckSummary,
} from '../../services/mobileOutboundRules'
import MobileIcon from './MobileIcon'

interface Props {
  items: OutboundCartItem[]
  summary: DeckSummary
  boxContents: BoxContent[]
  onGoTo: (index: number) => void
  onNextCart: () => void
}

const TILES: readonly { key: 'found' | 'short' | 'none' | 'total'; label: string; tone: string }[] = [
  { key: 'found', label: '찾음', tone: ' ok' },
  { key: 'short', label: '부족', tone: ' miss' },
  { key: 'none', label: '없음', tone: ' miss' },
  { key: 'total', label: '전체', tone: '' },
]

function endMessage({ left, total, missingQty }: DeckSummary): string {
  if (left > 0) return '남은 카드를 확인하세요.'
  if (missingQty > 0) return `못 찾은 ${missingQty}개도 재고 차감 때 배정 수량대로 빠집니다.`
  return `${total}장 모두 찾았습니다.`
}

const MobileEndCard: React.FC<Props> = ({ items, summary, boxContents, onGoTo, onNextCart }) => {
  const { left } = summary
  const missing = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.pick_status === 'SHORT' || item.pick_status === 'NONE')

  return (
    <div className="mob-cardw">
      <div className="mob-card end">
        <div className={`mob-ring${left > 0 ? ' left' : ''}`}>
          {left > 0
            ? <MobileIcon name="search" size={40} strokeWidth={2.4} />
            : <MobileIcon name="check" size={44} strokeWidth={3} />}
        </div>
        <div>
          <h2>{left > 0 ? `아직 ${left}장 남았습니다` : '이 카트 끝'}</h2>
          <p>{endMessage(summary)}</p>
        </div>

        {/* ── 요약 타일 ── */}
        <div className="mob-tiles">
          {TILES.map(({ key, label, tone }) => (
            <div key={key} className={`mob-tile${tone}`}>
              <div className="k">{label}</div><div className="v">{summary[key]}</div>
            </div>
          ))}
        </div>

        {/* ── 박스별 담긴 수량 · 부족/없음 줄 (길면 이 안에서 스크롤) ── */}
        <div className="mob-endlist">
          {boxContents.length > 0 && (
            <>
              <div className="lab">박스별 담긴 수량</div>
              <div className="mob-boxsum">
                {boxContents.map(({ boxNo, kindCount, qty }) => (
                  <span key={boxNo ?? 'unboxed'} className={boxNo === null ? 'unboxed' : ''}>
                    <b>{boxText(boxNo)}</b>{qty > 0 ? `${kindCount}종 ${qty}개` : '비어 있음'}
                  </span>
                ))}
              </div>
            </>
          )}
          {/* 누르면 그 카드로 */}
          {missing.length > 0 && (
            <>
              <div className="lab">부족 · 없음으로 입력한 상품</div>
              {missing.map(({ item, index }) => (
                <button type="button" key={item.id} className="mob-missrow" onClick={() => onGoTo(index)}>
                  <span className="loc">{locationText(item.location)}</span>
                  <span className="b">
                    <span className="n">{[item.item_name, item.option_name].filter(Boolean).join(', ')}</span>
                    <span className="m">
                      <span className="mob-bc">{item.barcode}</span>
                      <span>{item.alloc_qty}개 중 {item.picked_qty ?? 0}개 찾음</span>
                    </span>
                  </span>
                </button>
              ))}
            </>
          )}
        </div>

        <div className="mob-end-foot">
          {left > 0 && (
            <button type="button" className="mob-btn" onClick={() => onGoTo(findFirstPending(items))}>남은 카드로</button>
          )}
          <button type="button" className="mob-btn primary" onClick={onNextCart}>
            다음 카트 <MobileIcon name="arrow" size={20} strokeWidth={2.5} />
          </button>
          {left === 0 && (
            <button type="button" className="mob-btn ghost" onClick={() => onGoTo(0)}>카드 다시 보기</button>
          )}
        </div>
      </div>
    </div>
  )
}

export default MobileEndCard
