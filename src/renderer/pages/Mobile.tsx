// ═══════════════════════════════════════════════════════════════════
// 모바일 (/mobile) — 폰 전용 전체 화면 (사이드바 없음)
//   처음(작업 고르기) → 출고 카트 목록 → 위치 순 카드 덱
//   상태 · 저장은 useMobileOutbound, 화면은 components/mobile/*
// ═══════════════════════════════════════════════════════════════════

import React from 'react'
import './Mobile.css'
import BoxMoveSheet from '../components/mobile/BoxMoveSheet'
import BoxSheet from '../components/mobile/BoxSheet'
import MemoSheet from '../components/mobile/MemoSheet'
import MobileCartList from '../components/mobile/MobileCartList'
import MobileDeck from '../components/mobile/MobileDeck'
import MobileHome from '../components/mobile/MobileHome'
import ShipNoteSheet from '../components/mobile/ShipNoteSheet'
import ShortQtySheet from '../components/mobile/ShortQtySheet'
import { boxPartsOf } from '../services/mobileOutboundRules'
import { useMobileOutbound, type MobileOutbound } from './useMobileOutbound'

// ── 열려 있는 시트 (가리키던 줄이 없어졌으면 그리지 않는다) ────────
const ActiveSheet: React.FC<{ outbound: MobileOutbound }> = ({ outbound }) => {
  const { sheet, items, closeSheet, showToast, saving, currentBox, boxContents } = outbound
  if (!sheet) return null

  if (sheet.kind === 'box') {
    return (
      <BoxSheet
        contents={boxContents} currentBox={currentBox} saving={saving} onClose={closeSheet}
        onPick={outbound.chooseCurrentBox} onCreate={() => void outbound.createBox()}
      />
    )
  }

  const item = items.find((row) => row.id === sheet.itemId)
  if (!item) return null
  if (sheet.kind === 'move') {
    // 다시 읽은 뒤 그 박스에 담긴 것이 없어졌으면 옮길 것이 없다
    const part = boxPartsOf(item).find(({ boxNo }) => boxNo === sheet.from)
    if (!part) return null
    return (
      <BoxMoveSheet
        key={`${item.id}:${sheet.from}:${part.qty}`}
        item={item} from={sheet.from} max={part.qty} contents={boxContents} currentBox={currentBox}
        onClose={closeSheet} onReject={showToast}
        onMove={(target, qty) => outbound.moveBoxQty(item, sheet.from, target, qty)}
      />
    )
  }
  if (sheet.kind === 'shipNote') return <ShipNoteSheet item={item} onClose={closeSheet} />
  if (sheet.kind === 'short') {
    return (
      <ShortQtySheet
        key={item.id} item={item} onClose={closeSheet} onReject={showToast}
        onConfirm={(row, qty) => void outbound.confirmShort(row, qty)}
      />
    )
  }
  return (
    <MemoSheet
      key={item.id} item={item} saving={saving} onClose={closeSheet} onReject={showToast}
      onSave={(row, memo) => void outbound.saveMemo(row, memo)}
    />
  )
}

const Mobile: React.FC = () => {
  const outbound = useMobileOutbound()
  const { screen, toast } = outbound

  return (
    <div className="mob-root">
      <div className="mob-page">
        {screen === 'home' && <MobileHome worker={outbound.worker} onOpenOutbound={outbound.openList} />}
        {screen === 'list' && (
          <MobileCartList
            worker={outbound.worker} carts={outbound.carts}
            status={outbound.listStatus} error={outbound.listError}
            onBack={outbound.goHome} onReload={() => void outbound.loadCarts()}
            onOpen={outbound.openCart} onOpenNext={outbound.openNextPendingCart}
          />
        )}
        {screen === 'deck' && <MobileDeck key={outbound.cart?.id} outbound={outbound} />}
        {screen === 'deck' && <ActiveSheet outbound={outbound} />}
        <div className={`mob-toast${toast.visible ? ' show' : ''}`} role="status">{toast.text}</div>
      </div>
    </div>
  )
}

export default Mobile
