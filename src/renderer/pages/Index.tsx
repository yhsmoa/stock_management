/* ================================================================
   홈 (/) — 인사말 한 줄
   - 상품 랭킹은 /ranking (pages/ProductRanking.tsx) 으로 옮겼다.
   ================================================================ */

import React from 'react'
import { theme } from '../styles/theme'

const Index: React.FC = () => (
  // ── 본문 영역(Layout 의 <main>) 한가운데 ──
  <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
    <h1 style={{ margin: 0, fontSize: theme.fontSize['4xl'], color: theme.colors.textPrimary }}>
      안녕하세요
    </h1>
  </div>
)

export default Index
