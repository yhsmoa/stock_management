/* ================================================================
   모바일 출고리스트 — 출고 카트 목록 (차감 전 카트만, 최신순)
   ================================================================ */

import React from 'react'
import type { OutboundCart } from '../../types/outboundCart'
import { cartLeft, formatCartDate, isCartDone, type MobileCart } from '../../services/mobileOutboundRules'
import MobileIcon from './MobileIcon'

interface Props {
  worker: string | null
  carts: MobileCart[]
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string
  onBack: () => void
  onReload: () => void
  onOpen: (cart: OutboundCart) => void
  onOpenNext: () => void
}

// ── 진행 표시 ─────────────────────────────────────────────────────
const CartProgress: React.FC<{ entry: MobileCart }> = ({ entry }) => {
  const { lineCount, doneCount } = entry.progress
  if (isCartDone(entry)) {
    return <span className="mob-prog ok"><MobileIcon name="check" size={15} strokeWidth={3} />완료</span>
  }
  return <span className={`mob-prog${doneCount > 0 ? ' part' : ''}`}>{doneCount} / {lineCount}</span>
}

const MobileCartList: React.FC<Props> = ({
  worker, carts, status, error, onBack, onReload, onOpen, onOpenNext,
}) => {
  const loading = status === 'loading' || status === 'idle'
  const pendingCount = carts.filter((entry) => cartLeft(entry) > 0).length

  return (
    <section className="mob-screen">
      <div className="mob-top">
        <button type="button" className="mob-back" onClick={onBack}>
          <MobileIcon name="chevronLeft" size={20} strokeWidth={2.5} />처음
        </button>
        <div className="mob-title"><b className="small">출고리스트</b><small>{worker}</small></div>
        <button type="button" className="mob-ico" onClick={onReload} title="새로고침" aria-label="새로고침">
          <MobileIcon name="refresh" size={20} strokeWidth={2.2} />
        </button>
      </div>

      <div className="mob-list">
        <div className="mob-list-head">
          <span>
            카트 {carts.length}개 · <b>남음 {pendingCount}</b>
            {loading && carts.length > 0 && <span className="busy">새로고침 중…</span>}
          </span>
          <button type="button" onClick={onOpenNext} disabled={carts.length === 0}>
            다음 미처리 카트<MobileIcon name="chevronRight" size={16} strokeWidth={2.5} />
          </button>
        </div>

        {/* ── 조회 실패 (가지고 있던 목록은 아래에 그대로) ── */}
        {status === 'error' && (
          <div className="mob-error" role="alert">
            <span>출고 카트를 불러오지 못했습니다.{'\n'}{error}</span>
            <button type="button" onClick={onReload}>다시 시도</button>
          </div>
        )}

        {loading && carts.length === 0 && <div className="mob-empty">불러오는 중…</div>}
        {status === 'ready' && carts.length === 0 && (
          <div className="mob-empty">
            출고 카트가 없습니다 —<br />PC 로켓그로스 사입 › [처리] › 출고 로 만드세요
          </div>
        )}

        {carts.map((entry) => (
          <button
            type="button"
            key={entry.cart.id}
            className={`mob-row${isCartDone(entry) ? ' done' : ''}`}
            onClick={() => onOpen(entry.cart)}
          >
            <span className="body">
              <span className="no">{entry.cart.cart_name}</span>
              <span className="meta">
                {formatCartDate(entry.cart.created_at)}
                {' · '}{entry.progress.lineCount === 0 ? '담긴 상품 없음' : `남음 ${cartLeft(entry)}`}
                <span className="qw">{entry.progress.allocQty}개</span>
              </span>
            </span>
            <CartProgress entry={entry} />
          </button>
        ))}
      </div>
    </section>
  )
}

export default MobileCartList
