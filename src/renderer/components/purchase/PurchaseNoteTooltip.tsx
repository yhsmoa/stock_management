/* ================================================================
   표 note 칸 말풍선 — 마우스 왼쪽 · 세로 가운데에 비고 내용을 보여 준다
   - 화면 왼쪽으로 넘칠 때만 오른쪽으로 뒤집고, 위 · 아래로 넘치면 화면 안으로 당긴다
   - 상태는 페이지에 하나 (행마다 두지 않는다 — PurchaseRow 메모이제이션)
   ================================================================ */

import React, { useLayoutEffect, useRef, useState } from 'react'
import { theme } from '../../styles/theme'
import type { RgItem } from '../../types/purchase'
import { isNoteShared, noteTextOf, visibleNotes } from '../../services/purchaseNoteService'

export interface PurchaseNoteTip {
  x: number
  y: number
  item: RgItem
}

// ── 상수 ──────────────────────────────────────────────────────────
const MAX_WIDTH = 320
/** 마우스와 말풍선 사이 */
const CURSOR_GAP = 12
/** 화면 가장자리 여백 */
const EDGE_GAP = 8

const PurchaseNoteTooltip: React.FC<{ tip: PurchaseNoteTip }> = ({ tip }) => {
  const boxRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  // ── 실제 크기를 잰 뒤 자리를 정한다 (그리기 전이라 깜빡이지 않는다) ──
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box) return
    const { width, height } = box.getBoundingClientRect()
    const onLeft = tip.x - CURSOR_GAP - width
    const lowest = window.innerHeight - EDGE_GAP - height
    setPos({
      left: onLeft >= EDGE_GAP ? onLeft : tip.x + CURSOR_GAP,
      top: Math.max(EDGE_GAP, Math.min(tip.y - height / 2, lowest)),
    })
  }, [tip])

  return (
    <div
      ref={boxRef}
      role="tooltip"
      style={{
        position: 'fixed',
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? 'visible' : 'hidden',
        width: 'max-content',
        maxWidth: MAX_WIDTH,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '8px 12px',
        borderRadius: theme.radius.sm,
        background: 'rgba(17, 24, 39, 0.92)',
        color: theme.colors.textWhite,
        fontSize: theme.fontSize.xs,
        lineHeight: 1.5,
        pointerEvents: 'none',
        zIndex: 2100,
      }}
    >
      {visibleNotes(tip.item).map((def) => (
        <div key={def.kind}>
          <div style={{ fontWeight: 600 }}>
            {def.emoji} {def.label}
            {isNoteShared(tip.item, def.kind) && (
              <span style={{ marginLeft: 6, fontWeight: 400, color: theme.colors.sidebarSubText }}>상품 전체</span>
            )}
          </div>
          <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{noteTextOf(tip.item, def.kind)}</div>
        </div>
      ))}
    </div>
  )
}

export default PurchaseNoteTooltip
