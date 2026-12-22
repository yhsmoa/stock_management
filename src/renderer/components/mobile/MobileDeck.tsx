/* ================================================================
   모바일 출고리스트 — 카드 덱 화면
   위 줄(카트명 · 지금 담는 박스) · 진행 막대 · 카드 스와이프 · 아래 버튼
   ================================================================ */

import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { OutboundCartItem } from '../../types/outboundCart'
import type { MobileOutbound } from '../../pages/useMobileOutbound'
import MobileEndCard from './MobileEndCard'
import MobileIcon from './MobileIcon'
import MobilePickCard from './MobilePickCard'

/** 스와이프가 멈춘 것으로 보는 시간 */
const SCROLL_SETTLE_MS = 80

interface Props {
  outbound: MobileOutbound
}

const MobileDeck: React.FC<Props> = ({ outbound }) => {
  const {
    cart, items, index, setIndex, move, goTo, summary, deckStatus, deckError, saving, currentBox, boxContents,
    openList, reloadDeck, markFound, clearMark, setSheet,
  } = outbound

  const deckRef = useRef<HTMLDivElement>(null)
  const settleTimer = useRef<number>()
  const loaded = items.length > 0

  // ══════════════════════════════════════════════════════════════
  // 스크롤 ↔ 카드 번호
  // ══════════════════════════════════════════════════════════════

  // ── 이동 요청 → 스크롤 ──
  useLayoutEffect(() => {
    const deck = deckRef.current
    if (!deck || !loaded) return
    deck.scrollTo({ left: move.index * deck.clientWidth, behavior: move.instant ? 'auto' : 'smooth' })
  }, [move, loaded])

  // ── 스와이프로 넘긴 뒤 → 카드 번호 ──
  const handleScroll = useCallback(() => {
    window.clearTimeout(settleTimer.current)
    settleTimer.current = window.setTimeout(() => {
      const deck = deckRef.current
      if (deck && deck.clientWidth > 0) setIndex(Math.round(deck.scrollLeft / deck.clientWidth))
    }, SCROLL_SETTLE_MS)
  }, [setIndex])
  useEffect(() => () => window.clearTimeout(settleTimer.current), [])

  // ── 폭이 바뀌면(회전 등) 보던 카드에 다시 맞춘다 ──
  //   높이만 바뀐 때(키보드 · 주소창)는 건드리지 않는다 — 넘기던 카드가 되돌아간다
  const indexRef = useRef(index)
  indexRef.current = index
  useEffect(() => {
    let width = deckRef.current?.clientWidth ?? 0
    const handleResize = () => {
      const deck = deckRef.current
      if (!deck || deck.clientWidth === width) return
      width = deck.clientWidth
      deck.scrollTo({ left: indexRef.current * width, behavior: 'auto' })
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  // ══════════════════════════════════════════════════════════════
  // 카드 동작
  // ══════════════════════════════════════════════════════════════
  const openShort = useCallback((item: OutboundCartItem) => setSheet({ kind: 'short', itemId: item.id }), [setSheet])
  const openMemo = useCallback((item: OutboundCartItem) => setSheet({ kind: 'memo', itemId: item.id }), [setSheet])
  const openShipNote = useCallback(
    (item: OutboundCartItem) => setSheet({ kind: 'shipNote', itemId: item.id }),
    [setSheet],
  )
  const openBox = useCallback(() => setSheet({ kind: 'box' }), [setSheet])
  const openMove = useCallback(
    (item: OutboundCartItem, from: number | null) => setSheet({ kind: 'move', itemId: item.id, from }),
    [setSheet],
  )

  /**
   * 아래 버튼을 누른 순간 화면에 보이는 카드에 동작한다 (완료 카드면 아무 일도 없다).
   *   카드 번호(index)는 스크롤이 멈춘 뒤에 바뀌고, [찾음] 뒤에는 화면보다 먼저 바뀐다 —
   *   번호만 믿으면 넘기는 도중 누른 것이 안 보이는 줄에 저장된다.
   */
  const withVisibleItem = (action: (item: OutboundCartItem) => void) => {
    const deck = deckRef.current
    const at = deck && deck.clientWidth > 0 ? Math.round(deck.scrollLeft / deck.clientWidth) : index
    setIndex(at)
    if (items[at]) action(items[at])
  }

  // ── 지금 카드 (완료 카드면 undefined) ──
  const current = items[index]
  const isFull = loaded && summary.left === 0
  const dim = current && current.pick_status !== null ? ' dim' : ''

  const progressText = () => {
    if (saving) return '저장 중…'
    if (deckStatus === 'loading') return '불러오는 중…'
    if (!loaded) return ''
    if (isFull) return `${summary.total} / ${summary.total} 완료`
    if (!current) return `처리 ${summary.done} / ${summary.total}`
    return <>{index + 1} / {summary.total} <span>· 처리 {summary.done}</span></>
  }

  return (
    <section className="mob-screen deck">
      {/* ── 위 줄 ── */}
      <div className="mob-top">
        <button type="button" className="mob-back" onClick={openList}>
          <MobileIcon name="chevronLeft" size={20} strokeWidth={2.5} />목록
        </button>
        <div className="mob-title">
          <b title={cart?.cart_name}>{cart?.cart_name}</b>
          {loaded && (
            <button
              type="button" className="mob-boxbtn" title="지금 담는 박스"
              onClick={openBox}
            >
              📦 {currentBox} ▾
            </button>
          )}
        </div>
        <button
          type="button" className="mob-ico" onClick={reloadDeck} disabled={saving || deckStatus === 'loading'}
          title="새로고침" aria-label="새로고침"
        >
          <MobileIcon name="refresh" size={20} strokeWidth={2.2} />
        </button>
      </div>

      {/* ── 진행 ── */}
      <div className="mob-progress">
        <div className="bar">
          <i
            className={isFull ? 'full' : ''}
            style={{ width: `${loaded ? Math.round((summary.done / summary.total) * 100) : 0}%` }}
          />
        </div>
        <div className={`txt${isFull ? ' full' : ''}`}>{progressText()}</div>
      </div>

      {/* ── 다시 읽기 실패 (보던 카드는 그대로) ── */}
      {loaded && deckStatus === 'error' && (
        <div className="mob-error strip" role="alert">
          <span>새로 불러오지 못했습니다. {deckError}</span>
          <button type="button" onClick={reloadDeck}>다시 시도</button>
        </div>
      )}

      {/* ── 카드 ── */}
      <div className="mob-deck" ref={deckRef} onScroll={handleScroll}>
        {!loaded && (
          <div className="mob-cardw">
            <div className="mob-card">
              {deckStatus === 'error' ? (
                <div className="mob-error" role="alert">
                  <span>카드를 불러오지 못했습니다.{'\n'}{deckError}</span>
                  <button type="button" onClick={reloadDeck}>다시 시도</button>
                </div>
              ) : <div className="mob-empty">불러오는 중…</div>}
            </div>
          </div>
        )}
        {items.map((item, i) => (
          <MobilePickCard
            key={item.id} item={item} position={i + 1} total={items.length}
            onEdit={openShort} onClear={clearMark} onOpenMemo={openMemo}
            onOpenShipNote={openShipNote} onOpenBox={openBox} onOpenMove={openMove}
          />
        ))}
        {loaded && (
          <MobileEndCard
            items={items} summary={summary} boxContents={boxContents} onGoTo={goTo} onNextCart={openList}
          />
        )}
      </div>

      {/* ── 아래 버튼 ── */}
      <div className={`mob-bottom${saving ? ' busy' : ''}`}>
        <div className="half">
          <button
            type="button" className={`act line${current?.memo ? ' has' : ''}`}
            disabled={!current} onClick={() => withVisibleItem(openMemo)}
          >
            메모
          </button>
          <button
            type="button" className={`act line${dim}`}
            disabled={!current} onClick={() => withVisibleItem(openShort)}
          >
            부족
          </button>
        </div>
        <button type="button" className={`act found${dim}`} disabled={!current} onClick={() => withVisibleItem((item) => void markFound(item))}>
          <MobileIcon name="check" size={24} strokeWidth={3} />찾음
        </button>
      </div>
    </section>
  )
}

export default MobileDeck
