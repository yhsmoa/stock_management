/* ================================================================
   모바일 출고리스트 — 카드 1장 (바코드 × 위치 배정 1건)
   처리 띠 · 순번 · 위치 → 박스 · 이미지 · 상품명 · 메모 · 출고개수
   ================================================================ */

import React, { useEffect, useState } from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import { formatPickedAt, locationText, pickLabel } from '../../services/mobileOutboundRules'
import { findModelBadge } from '../../utils/label/labelRender'
import MobileIcon from './MobileIcon'

interface Props {
  item: OutboundCartItem
  /** 1부터 */
  position: number
  total: number
  onEdit: (item: OutboundCartItem) => void
  onClear: (item: OutboundCartItem) => void
  onOpenMemo: (item: OutboundCartItem) => void
  /** 처리한 줄 = 그 줄의 박스, 아직이면 지금 담는 박스 */
  onOpenBox: (item: OutboundCartItem) => void
}

// ── 상품 이미지 (없거나 못 받으면 자리만) ─────────────────────────
const Thumb: React.FC<{ url: string | null }> = ({ url }) => {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [url])

  return (
    <div className="mob-thumb">
      {url && !failed
        ? <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />
        : <><MobileIcon name="image" size={40} strokeWidth={1.6} /><div>이미지 없음</div></>}
    </div>
  )
}

// ── 상품명 — 마지막 단어가 모델코드(영문+숫자)면 배지 (라벨과 같은 규칙) ──
const ProductName: React.FC<{ name: string | null; option: string | null }> = ({ name, option }) => {
  const text = name?.trim() || '상품명 없음'
  const token = findModelBadge(`${text},`)   // 규칙이 '첫 콤마 앞' 을 보므로 콤마가 없는 이름은 끝에 붙여 준다
  const at = token ? `${text},`.split(',')[0].lastIndexOf(token) : -1
  return (
    <div className="nm">
      {token && at >= 0
        ? <>{text.slice(0, at)}<span className="mob-name-badge">{token}</span>{text.slice(at + token.length)}</>
        : text}
      {option && <>{' '}<span className="mob-name-badge opt">{option}</span></>}
    </div>
  )
}

// ── 담는 박스 칩 ──────────────────────────────────────────────────
const BoxChip: React.FC<{ item: OutboundCartItem; onOpen: () => void }> = ({ item, onOpen }) => {
  // 하나도 못 찾은 줄은 담을 것이 없다
  if (item.pick_status === 'NONE') return <span className="mob-chip none">담을 상품 없음</span>
  return (
    <button type="button" className={`mob-chip pick${item.box_no === null ? ' none' : ''}`} onClick={onOpen}>
      <MobileIcon name="box" size={item.box_no === null ? 18 : 20} />
      {item.box_no ?? '박스 미정'}
    </button>
  )
}

const CARD_CLASS = { FOUND: ' found', SHORT: ' missing', NONE: ' missing' } as const

const MobilePickCard: React.FC<Props> = ({
  item, position, total, onEdit, onClear, onOpenMemo, onOpenBox,
}) => {
  const stateClass = item.pick_status ? CARD_CLASS[item.pick_status] : ''

  return (
    <div className="mob-cardw">
      <div className={`mob-card${stateClass}`}>
        {/* ── 처리 띠 ── */}
        {item.pick_status && (
          <div className={`mob-band${stateClass}`}>
            <div className="l">
              {item.pick_status === 'FOUND' && <MobileIcon name="check" size={22} strokeWidth={3} />}
              <b>{pickLabel(item)}</b>
              {/* 폭이 좁아도 시각이 잘리지 않게 두 줄로 */}
              <small><span>{item.picked_by}</span><span>{formatPickedAt(item.picked_at)}</span></small>
            </div>
            <span className="r">
              <button type="button" onClick={() => onEdit(item)}>수정</button>
              <button type="button" onClick={() => onClear(item)}>취소</button>
            </span>
          </div>
        )}

        {/* ── 순번 · 쿠팡사이즈 ── */}
        <div className="mob-meta">
          <span className="batch">{position} / {total}</span>
          {item.coupang_shipment_size && <span>쿠팡사이즈 {item.coupang_shipment_size}</span>}
        </div>

        {/* ── 꺼내는 곳 → 담는 곳 ── */}
        <div className="mob-boxrow">
          <span className="mob-chip src">
            <MobileIcon name="pin" size={18} strokeWidth={2.2} />{locationText(item.location)}
          </span>
          <span className="arrow"><MobileIcon name="arrow" size={24} strokeWidth={2.5} /></span>
          <BoxChip item={item} onOpen={() => onOpenBox(item)} />
        </div>

        <Thumb url={item.img_url} />

        <div className="mob-pname">
          <ProductName name={item.item_name} option={item.option_name} />
          <span className="mob-bc badge">{item.barcode}</span>
        </div>

        {item.memo && (
          <button type="button" className="mob-memo-line" onClick={() => onOpenMemo(item)}>
            <span>📝</span><span className="t">{item.memo}</span>
          </button>
        )}

        <div className="mob-qty">
          <span className="k">출고개수</span><span className="v">{item.alloc_qty}</span><span className="u">개</span>
        </div>
      </div>
    </div>
  )
}

// 저장할 때마다 덱 전체를 다시 그리지 않게 — 바뀐 줄의 카드만
export default React.memo(MobilePickCard)
