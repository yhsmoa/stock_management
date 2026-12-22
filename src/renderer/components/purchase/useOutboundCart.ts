/* ================================================================
   사입관리 [처리] › 출고 — 출고 카트에 담기
   - 출고 수량이 있는 행 → 재고 위치별 배정 계산 → OutboundAllocModal → [저장]
   - 규칙 services/outboundCartRules.ts · DB services/outboundCartService.ts
   - usePurchaseManagement 와 분리 — 그 훅의 filteredItems 만 읽고,
     저장 뒤 화면의 출고 수량은 applyInQtyUpdates 로 맞춘다
   ================================================================ */

import { useCallback, useRef, useState } from 'react'
import type { RgItem } from '../../types/purchase'
import type {
  OutboundAllocationPlan,
  OutboundCart,
  OutboundExcludedRow,
  OutboundRgUpdate,
} from '../../types/outboundCart'
import type { CartTarget } from '../../services/orderSendService'
import { getCurrentLabelAccount } from '../../services/labelService'
import { fetchShipmentSizesByOptionIds } from '../../services/purchaseService'
import { StockService } from '../../services/stockService'
import {
  allocateOutbound,
  buildCartLines,
  buildRgUpdates,
  collectOutboundRequests,
  hasOutboundQty,
} from '../../services/outboundCartRules'
import {
  OutboundCartUnknownResultError,
  addToOutboundCart,
  fetchOpenReservations,
  fetchOutboundCarts,
} from '../../services/outboundCartService'

/** 모달이 보여 주는 한 번의 배정 계산 */
export interface OutboundDraft {
  plan: OutboundAllocationPlan
  excluded: OutboundExcludedRow[]
  /** 담을 수 있는(OPEN) 기존 카트 */
  carts: OutboundCart[]
}

export interface OutboundCartFlow {
  /** null 이면 모달이 닫혀 있다 */
  draft: OutboundDraft | null
  /** 재고 · 예약을 읽어 배정을 계산하는 중 */
  preparing: boolean
  saving: boolean
  /** 모달 안에 보여 줄 오류 */
  error: string | null
  /** 저장됐는지 알 수 없는 상태 — 다시 저장하면 두 번 담길 수 있어 막는다 */
  resultUnknown: boolean
  openOutbound: () => Promise<void>
  reallocate: () => Promise<void>
  save: (target: CartTarget) => Promise<void>
  close: () => void
}

const messageOf = (e: unknown): string => (
  e && typeof e === 'object' && 'message' in e && typeof e.message === 'string' && e.message
    ? e.message
    : String(e)
)

// ── 배정 계산 (재고 · 예약 · 카트 · 쿠팡사이즈를 새로 읽는다. 실패 시 throw) ──
async function prepareDraft(userId: string, targets: RgItem[]): Promise<OutboundDraft> {
  const optionIds = targets.map((t) => t.vendor_item_id).filter((id): id is string => !!id)
  const [stocks, reserved, carts, sizes] = await Promise.all([
    StockService.getAllocatableStocks(userId),
    fetchOpenReservations(userId),
    fetchOutboundCarts(userId, { onlyOpen: true }),
    fetchShipmentSizesByOptionIds(userId, optionIds),
  ])
  const { requests, excluded } = collectOutboundRequests(targets, sizes)
  return { plan: allocateOutbound(requests, stocks, reserved), excluded, carts }
}

// ══════════════════════════════════════════════════════════════════
// 훅
// ══════════════════════════════════════════════════════════════════

export function useOutboundCart(
  filteredItems: RgItem[],
  /** 저장하지 않은 편집 수 — DB 의 출고 수량을 직접 고치므로 남아 있으면 시작하지 않는다 */
  unsavedCount: number,
  applyInQtyUpdates: (updates: readonly OutboundRgUpdate[]) => void,
): OutboundCartFlow {
  const [draft, setDraft] = useState<OutboundDraft | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resultUnknown, setResultUnknown] = useState(false)
  const busyRef = useRef(false)   // 재진입 방지 (빠른 연속 클릭)

  // ── [처리] › 출고 ─────────────────────────────────────────────
  const openOutbound = useCallback(async () => {
    if (busyRef.current) return
    const targets = filteredItems.filter(hasOutboundQty)
    if (targets.length === 0) {
      alert("'출고' 수량이 있는 행이 없습니다.")
      return
    }
    if (unsavedCount > 0) {
      alert(`저장하지 않은 변경이 ${unsavedCount.toLocaleString()}건 있습니다.\n먼저 [저장] 해 주세요.`)
      return
    }
    const account = getCurrentLabelAccount()
    if (!account) {
      alert('로그인 정보가 없습니다. 다시 로그인해주세요.')
      return
    }

    busyRef.current = true
    setPreparing(true)
    try {
      const next = await prepareDraft(account.id, targets)
      setError(null)
      setResultUnknown(false)
      setDraft(next)
    } catch (e) {
      console.error('[출고 카트] 배정 계산 실패:', e)
      alert(`출고 배정을 계산하지 못했습니다.\n${messageOf(e)}`)
    } finally {
      busyRef.current = false
      setPreparing(false)
    }
  }, [filteredItems, unsavedCount])

  // ── [다시 배정] — 재고 · 예약을 새로 읽는다 ────────────────────
  const reallocate = useCallback(async () => {
    const account = getCurrentLabelAccount()
    if (busyRef.current || !account) return

    busyRef.current = true
    setPreparing(true)
    try {
      setDraft(await prepareDraft(account.id, filteredItems.filter(hasOutboundQty)))
      setError(null)
    } catch (e) {
      console.error('[출고 카트] 다시 배정 실패:', e)
      setError(`다시 배정하지 못했습니다 — ${messageOf(e)}`)
    } finally {
      busyRef.current = false
      setPreparing(false)
    }
  }, [filteredItems])

  // ── [저장] ────────────────────────────────────────────────────
  const save = useCallback(async (target: CartTarget) => {
    if (busyRef.current || !draft) return
    const account = getCurrentLabelAccount()
    if (!account) {
      setError('로그인 정보가 없습니다. 다시 로그인해주세요.')
      return
    }

    busyRef.current = true
    setSaving(true)
    setError(null)
    try {
      const rgUpdates = buildRgUpdates(draft.plan)
      const result = await addToOutboundCart(account.id, target, buildCartLines(draft.plan), rgUpdates)
      applyInQtyUpdates(rgUpdates)
      setDraft(null)

      const lines = [`출고 카트 "${result.cartName}" 에 ${result.lines.toLocaleString()}줄 · ${result.qty.toLocaleString()}개를 담았습니다.`]
      if (draft.plan.shortageQty > 0) {
        lines.push(`부족한 ${draft.plan.shortageQty.toLocaleString()}개는 '출고' 칸에 남겨 두었습니다.`)
      }
      alert(lines.join('\n'))
    } catch (e) {
      console.error('[출고 카트] 저장 실패:', e)
      setError(messageOf(e))
      if (e instanceof OutboundCartUnknownResultError) setResultUnknown(true)
    } finally {
      busyRef.current = false
      setSaving(false)
    }
  }, [draft, applyInQtyUpdates])

  // ── 닫기 (진행 중에는 닫지 않는다) ────────────────────────────
  const close = useCallback(() => {
    if (busyRef.current) return
    setDraft(null)
    setError(null)
    setResultUnknown(false)
  }, [])

  return { draft, preparing, saving, error, resultUnknown, openOutbound, reallocate, save, close }
}
