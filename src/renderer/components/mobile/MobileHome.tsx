/* ================================================================
   모바일 — 처음 화면 (이름 + 작업 고르기)
   ================================================================ */

import React from 'react'
import { Link } from 'react-router-dom'
import MobileIcon from './MobileIcon'

interface Props {
  worker: string | null
  onOpenOutbound: () => void
}

const MobileHome: React.FC<Props> = ({ worker, onOpenOutbound }) => (
  <section className="mob-screen">
    {/* ── 위 줄 ── */}
    <div className="mob-top home">
      <Link to="/" className="mob-ico" title="홈" aria-label="홈"><MobileIcon name="home" size={22} /></Link>
      <div className="mob-title"><b className="small">모바일</b></div>
      {worker && <span className="mob-pill">{worker}</span>}
    </div>

    <div className="mob-setup">
      <div className="mob-hero">
        <h1>작업을 고르세요</h1>
        <p>로그인한 이름으로 기록됩니다.</p>
      </div>
      <div className="mob-field">
        <label htmlFor="mob-worker">본인 이름</label>
        <input id="mob-worker" type="text" readOnly value={worker ?? ''} />
      </div>

      {/* ── 작업 ── */}
      <div className="mob-modes">
        <button type="button" className="mob-mode" onClick={onOpenOutbound}>
          <span className="ic"><MobileIcon name="truck" size={26} /></span>
          <span className="tx">
            <b>출고리스트</b>
            <small>출고 카트를 골라 위치별로 상품을 찾습니다</small>
          </span>
          <span className="go"><MobileIcon name="chevronRight" size={22} strokeWidth={2.5} /></span>
        </button>
      </div>
    </div>
  </section>
)

export default MobileHome
