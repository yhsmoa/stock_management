/* ================================================================
   출고리스트 › 출고 카트 보기 — 상태 · 동작
   - 카트를 고르지 않으면(null) '직접 리스트' — 기존 화면 그대로
   - 되돌릴 수 없는 작업(차감 · 카트 삭제)은 확인 창을 띄우기 직전에 카트를 다시 읽는다
     (그사이 모바일에서 처리하거나 사입 화면에서 더 담았을 수 있다)
   - 출고박스 보기 · 이동은 useShipmentCartBoxes
   - DB 호출은 services/outboundCartService, 수량 규칙은 services/outboundCartRules
   ================================================================ */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deductOutboundCart,
  deleteOutboundCart,
  deleteOutboundCartItem,
  fetchOutboundCartBoxes,
  fetchOutboundCartItems,
  fetchOutboundCartProgress,
  fetchOutboundCarts,
  fetchOutboundCartStock,
  OutboundCartChangedError,
  OutboundCartUnknownResultError,
} from '../services/outboundCartService'
import { deductQtyOf, findStockShortages, outboundCartLabel } from '../services/outboundCartRules'
import { getCurrentLabelAccount } from '../services/labelService'
import { useShipmentCartBoxes } from './useShipmentCartBoxes'
import type {
  OutboundCart,
  OutboundCartBox,
  OutboundCartItem,
  OutboundCartProgress,
  OutboundStockShortage,
} from '../types/outboundCart'

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 표 위 안내 — 사라지는 토스트로는 놓치면 안 되는 내용 (거절 사유 · 차감 결과) */
export interface ShipmentCartNotice {
  tone: 'info' | 'error'
  text: string
  /** 문구 아래 목록 (재고가 모자란 줄 등) */
  details?: string[]
}

/** 카트 하나를 읽은 결과 — 재고는 줄과 같은 때의 것이라 한 번에 바꾼다 */
interface CartContent {
  items: OutboundCartItem[]
  boxes: OutboundCartBox[]
  /** null = 읽지 않음(차감 완료 카트) 또는 읽지 못함(stockError) */
  stockByKey: Map<string, number> | null
  stockError: string | null
}

/** 진행 중인 작업 (한 번에 하나) */
export type ShipmentCartBusy = 'deduct' | 'deleteCart' | 'deleteItem' | 'box'

/** 카트 줄 요약 */
export interface ShipmentCartSummary {
  lineCount: number
  allocQty: number
  found: number
  short: number
  none: number
  waiting: number
  /** 부족 · 없음 줄에서 못 찾은 수량 합 (기록 — 차감 수량을 바꾸지 않는다) */
  missingQty: number
  /** 차감 예정 수량 합 (deductQtyOf) */
  deductQty: number
}

export interface ShipmentCartOption {
  id: string
  label: string
}

// ══════════════════════════════════════════════════════════════════
// 순수 함수
// ══════════════════════════════════════════════════════════════════

function summarizeItems(items: readonly OutboundCartItem[]): ShipmentCartSummary {
  const summary: ShipmentCartSummary = {
    lineCount: items.length, allocQty: 0, found: 0, short: 0, none: 0, waiting: 0, missingQty: 0, deductQty: 0,
  }
  for (const item of items) {
    summary.allocQty += item.alloc_qty
    summary.deductQty += deductQtyOf(item)
    if (item.pick_status === 'FOUND') summary.found += 1
    else if (item.pick_status === 'SHORT') summary.short += 1
    else if (item.pick_status === 'NONE') summary.none += 1
    else summary.waiting += 1
    if (item.pick_status !== null) summary.missingQty += item.alloc_qty - (item.picked_qty ?? 0)
  }
  return summary
}

/** 드롭다운 한 줄 — 카트명 · 날짜 · 진행 · 차감 완료 */
function optionLabelOf(cart: OutboundCart, progress: OutboundCartProgress | undefined): string {
  const parts = [outboundCartLabel(cart)]
  if (progress) parts.push(`처리 ${progress.doneCount}/줄 ${progress.lineCount}`)
  if (cart.status === 'DONE') parts.push('차감 완료')
  return parts.join(' · ')
}

/** 이 줄들로 보아 차감이 끝난 카트인가 (목록보다 줄이 더 새것일 수 있다) */
const hasDeductedLine = (items: readonly OutboundCartItem[]): boolean =>
  items.some((item) => item.deducted_at !== null)

const NO_SHORTAGES: ReadonlyMap<string, OutboundStockShortage> = new Map()

/** 재고가 모자란 줄 (재고를 모르면 빈 값 — 판정은 DB 가 한다) */
const shortagesOf = ({ items, stockByKey }: CartContent): ReadonlyMap<string, OutboundStockShortage> =>
  stockByKey ? findStockShortages(items, stockByKey) : NO_SHORTAGES

/** 모자란 줄 하나의 안내 문구 */
function shortageLineText(item: OutboundCartItem, shortage: OutboundStockShortage): string {
  const name = [item.item_name, item.option_name].filter(Boolean).join(' · ')
  return [
    ...(name ? [name] : []),
    item.barcode,
    `위치 ${item.location || '(위치없음)'}`,
    `재고 ${shortage.availableQty.toLocaleString()}`,
    `차감 ${shortage.neededQty.toLocaleString()}`,
  ].join(' | ')
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

// ══════════════════════════════════════════════════════════════════
// 훅
// ══════════════════════════════════════════════════════════════════

export function useShipmentCart(showToast: (text: string) => void) {
  const account = useMemo(getCurrentLabelAccount, [])
  const userId = account?.id ?? null

  // ── 카트 목록 ──────────────────────────────────────────────────
  const [carts, setCarts] = useState<OutboundCart[]>([])
  const [progress, setProgress] = useState<Map<string, OutboundCartProgress>>(new Map())
  const [cartsLoading, setCartsLoading] = useState(false)
  const [cartsError, setCartsError] = useState<string | null>(null)

  // ── 고른 카트의 줄 (null = 아직 모름 — 0건과 구분한다) ─────────
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [content, setContent] = useState<CartContent | null>(null)
  const items = content?.items ?? null
  const [itemsLoading, setItemsLoading] = useState(false)
  const [itemsError, setItemsError] = useState<string | null>(null)

  const [notice, setNotice] = useState<ShipmentCartNotice | null>(null)
  const [busy, setBusy] = useState<ShipmentCartBusy | null>(null)

  // ── 늦게 온 응답 · 중복 클릭 방지 ──────────────────────────────
  const cartsRequestRef = useRef(0)
  const itemsRequestRef = useRef(0)
  const selectedIdRef = useRef<string | null>(null)
  const busyRef = useRef(false)

  // ═════════════════════════════════════════════════════════════════
  // 조회
  // ═════════════════════════════════════════════════════════════════

  /** 고른 카트를 바꾼다 — 진행 중이던 줄 조회는 버린다 */
  const switchTo = useCallback((cartId: string | null) => {
    itemsRequestRef.current += 1
    selectedIdRef.current = cartId
    setSelectedId(cartId)
    setContent(null)
    setItemsError(null)
    setItemsLoading(false)
  }, [])

  /** 카트 목록 + 진행. 실패했거나 더 새 요청이 있으면 null */
  const loadCarts = useCallback(async (): Promise<OutboundCart[] | null> => {
    const requestId = ++cartsRequestRef.current
    if (!userId) {
      setCartsError('로그인 정보를 찾을 수 없습니다')
      return null
    }
    setCartsLoading(true)
    try {
      const list = await fetchOutboundCarts(userId)
      const nextProgress = await fetchOutboundCartProgress(userId, list.map((cart) => cart.id))
      if (requestId !== cartsRequestRef.current) return null
      setCarts(list)
      setProgress(nextProgress)
      setCartsError(null)

      // ── 고른 카트가 그사이 지워졌으면 '직접 리스트' 로 ──
      const current = selectedIdRef.current
      if (current && !list.some((cart) => cart.id === current)) {
        switchTo(null)
        setNotice({ tone: 'error', text: '선택한 출고 카트가 그사이 지워져 직접 리스트로 돌아왔습니다.' })
      }
      return list
    } catch (err) {
      if (requestId === cartsRequestRef.current) setCartsError(messageOf(err))
      return null
    } finally {
      if (requestId === cartsRequestRef.current) setCartsLoading(false)
    }
  }, [userId, switchTo])

  /** 카트의 줄 + (차감 전이면) 지금 재고. 줄을 못 읽었거나 더 새 요청이 있으면 null */
  const loadContent = useCallback(async (cartId: string): Promise<CartContent | null> => {
    if (!userId) return null
    const requestId = ++itemsRequestRef.current
    setItemsLoading(true)
    try {
      const [rows, boxes] = await Promise.all([
        fetchOutboundCartItems(userId, cartId),
        fetchOutboundCartBoxes(userId, cartId),
      ])
      const next: CartContent = {
        items: rows,
        boxes,
        stockByKey: null,
        stockError: null,
      }
      if (requestId !== itemsRequestRef.current) return null
      if (!hasDeductedLine(next.items)) {
        // 재고만 못 읽었으면 줄은 그대로 보여 준다
        try {
          next.stockByKey = await fetchOutboundCartStock(userId, next.items)
        } catch (err) {
          next.stockError = messageOf(err)
        }
        if (requestId !== itemsRequestRef.current) return null
      }
      setContent(next)
      setItemsError(null)
      return next
    } catch (err) {
      if (requestId === itemsRequestRef.current) {
        // 예전 줄을 남겨 두면 지금 상태로 오해한다
        setContent(null)
        setItemsError(messageOf(err))
      }
      return null
    } finally {
      if (requestId === itemsRequestRef.current) setItemsLoading(false)
    }
  }, [userId])

  /** 목록 + 고른 카트의 줄을 다시 읽는다. 둘 다 새로 읽었고 카트가 남아 있을 때만 값을 준다 */
  const reload = useCallback(async (): Promise<{ cart: OutboundCart; content: CartContent } | null> => {
    const cartId = selectedIdRef.current
    const [list, next] = await Promise.all([loadCarts(), cartId ? loadContent(cartId) : null])
    const cart = list?.find((c) => c.id === cartId)
    return cart && next ? { cart, content: next } : null
  }, [loadCarts, loadContent])

  useEffect(() => { void loadCarts() }, [loadCarts])

  // ═════════════════════════════════════════════════════════════════
  // 카트 선택 · 새로고침
  // ═════════════════════════════════════════════════════════════════

  const selectCart = useCallback(async (cartId: string | null) => {
    if (busyRef.current) return
    switchTo(cartId)
    setNotice(null)
    if (!cartId) return
    const rows = (await loadContent(cartId))?.items
    // 줄이 없거나 이미 차감됐으면 목록이 오래됐을 수 있다 (지워진 카트 확인 포함)
    if (rows && (rows.length === 0 || hasDeductedLine(rows))) await loadCarts()
  }, [switchTo, loadContent, loadCarts])

  const refresh = useCallback(async () => {
    if (busyRef.current) return
    setNotice(null)
    await reload()
  }, [reload])

  // ═════════════════════════════════════════════════════════════════
  // 작업 공통
  // ═════════════════════════════════════════════════════════════════

  /** 한 번에 하나만 — 진행 중이면 무시한다 */
  const runExclusive = useCallback(async (kind: ShipmentCartBusy, task: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(kind)
    setNotice(null)
    try {
      await task()
    } finally {
      busyRef.current = false
      setBusy(null)
    }
  }, [])

  /** 확인 창 직전에 다시 읽기 — 목록 · 줄을 새로 읽었고 서로 맞을 때만 값을 준다 (아니면 사유를 안내) */
  const readFreshCart = useCallback(async () => {
    const cartId = selectedIdRef.current
    if (!cartId) return null
    const fresh = await reload()
    if (!fresh) {
      // 지워진 카트면 loadCarts 가 이미 안내했다
      if (selectedIdRef.current === cartId) {
        setNotice({ tone: 'error', text: '카트의 최신 상태를 읽지 못해 진행하지 않았습니다. 다시 시도해 주세요.' })
      }
      return null
    }
    // 목록과 줄은 따로 읽는다 — 그 사이에 차감이 끝났으면 상태와 줄이 어긋난다
    const { cart, content: { items: rows } } = fresh
    const isMismatched = cart.status === 'OPEN'
      ? hasDeductedLine(rows)
      : rows.some((item) => item.deducted_at === null)
    if (isMismatched) {
      setNotice({ tone: 'error', text: '확인하는 사이에 카트의 상태가 바뀌었습니다. 다시 눌러 주세요.' })
      return null
    }
    return fresh
  }, [reload])

  /** 삭제 실패 안내 — 그사이 바뀜 / 그 밖 */
  const noticeDeleteError = useCallback((err: unknown) => {
    setNotice({
      tone: 'error',
      text: err instanceof OutboundCartChangedError
        ? `그사이 바뀌었습니다 — ${err.message}`
        : `삭제하지 못했습니다 — ${messageOf(err)}`,
    })
  }, [])

  // ═════════════════════════════════════════════════════════════════
  // 재고 차감
  // ═════════════════════════════════════════════════════════════════

  const deduct = useCallback(() => runExclusive('deduct', async () => {
    if (!userId) return
    const fresh = await readFreshCart()
    if (!fresh) return
    const { cart, content: { items: rows, stockError } } = fresh
    if (cart.status !== 'OPEN') {
      setNotice({ tone: 'error', text: '그사이 재고 차감이 끝난 카트입니다 — 더 차감하지 않습니다.' })
      return
    }
    if (rows.length === 0) {
      setNotice({ tone: 'error', text: '카트에 줄이 없어 차감할 것이 없습니다.' })
      return
    }

    // ── 재고가 모자란 줄이 있으면 보내지 않는다 (DB 는 첫 줄 하나만 알려 준다) ──
    const freshShortages = shortagesOf(fresh.content)
    if (freshShortages.size > 0) {
      setNotice({
        tone: 'error',
        text: `재고가 모자란 줄이 ${freshShortages.size.toLocaleString()}개 있습니다. `
          + '재고를 맞추거나 그 줄을 지운 뒤 다시 눌러 주세요. 아무것도 차감하지 않았습니다.',
        details: rows.flatMap((item) => {
          const shortage = freshShortages.get(item.id)
          return shortage ? [shortageLineText(item, shortage)] : []
        }),
      })
      return
    }

    // ── 확인 ──
    const summary = summarizeItems(rows)
    const missingLines = summary.short + summary.none
    const confirmed = window.confirm([
      `[${cart.cart_name}] 재고를 차감하시겠습니까?`,
      '',
      `차감될 수량: ${summary.deductQty.toLocaleString()}개 (${summary.lineCount.toLocaleString()}줄)`,
      '찾음 · 부족 · 없음 표시와 상관없이 배정된 수량 그대로 차감됩니다.',
      ...(missingLines > 0
        ? [`※ 부족 · 없음 ${missingLines.toLocaleString()}줄(못 찾은 ${summary.missingQty.toLocaleString()}개)도 배정 수량대로 차감됩니다.`]
        : []),
      ...(summary.waiting > 0
        ? [`※ 아직 찾지 않은(대기) 줄 ${summary.waiting.toLocaleString()}개도 배정 수량 전부 차감됩니다.`]
        : []),
      ...(stockError
        ? ['※ 재고를 읽지 못해 모자란 줄을 미리 확인하지 못했습니다 (모자라면 아무것도 차감되지 않습니다).']
        : []),
      '',
      '되돌릴 수 없습니다.',
    ].join('\n'))
    if (!confirmed) return

    // ── 실행 (응답을 못 받아도 자동으로 다시 보내지 않는다) ──
    let result: ShipmentCartNotice
    try {
      const { lines, qty } = await deductOutboundCart(userId, cart.id, account?.username ?? null)
      result = {
        tone: 'info',
        text: `[${cart.cart_name}] ${lines.toLocaleString()}줄 · ${qty.toLocaleString()}개 차감 완료 — 이 카트는 더 차감되지 않습니다.`,
      }
    } catch (err) {
      result = {
        tone: 'error',
        text: err instanceof OutboundCartUnknownResultError
          ? '서버 응답을 받지 못했습니다. 재고 차감이 반영됐을 수 있습니다 — [새로고침] 으로 차감 완료 여부를 확인해 주세요.'
          : messageOf(err),
      }
    }
    setNotice(result)
    await reload()
  }), [runExclusive, readFreshCart, reload, userId, account])

  // ═════════════════════════════════════════════════════════════════
  // 삭제 — 카트는 언제든, 줄은 차감 전에만
  //   (차감된 줄 하나만 지우면 카트의 차감 기록이 어긋난다)
  // ═════════════════════════════════════════════════════════════════

  const removeCart = useCallback(() => runExclusive('deleteCart', async () => {
    if (!userId) return
    const fresh = await readFreshCart()
    if (!fresh) return
    const { cart, content: { items: rows } } = fresh
    const deductedQty = rows.reduce((sum, item) => sum + (item.deducted_qty ?? 0), 0)
    if (!window.confirm([
      `출고 카트 [${cart.cart_name}] 을(를) 삭제하시겠습니까?`,
      ...(cart.status === 'DONE'
        ? [
            '',
            '재고 차감이 끝난 카트입니다.',
            `지우면 이 카트의 기록(줄 ${rows.length.toLocaleString()}개 · 차감 ${deductedQty.toLocaleString()}개)만 사라지고 재고는 되돌아가지 않습니다.`,
            '되돌릴 수 없습니다.',
          ]
        : [
            `담긴 ${rows.length.toLocaleString()}줄과 처리 기록도 함께 지워지며 되돌릴 수 없습니다.`,
            "재고는 바뀌지 않고(예약만 풀림), 사입 화면의 '출고' 수량도 다시 채워지지 않습니다.",
          ]),
    ].join('\n'))) return

    try {
      await deleteOutboundCart(userId, cart.id, cart.status)
      switchTo(null)
      showToast('카트 삭제 완료')
    } catch (err) {
      noticeDeleteError(err)
    }
    await reload()
  }), [runExclusive, readFreshCart, reload, switchTo, noticeDeleteError, showToast, userId])

  const removeItem = useCallback((item: OutboundCartItem) => runExclusive('deleteItem', async () => {
    if (!userId) return
    const name = [item.item_name, item.option_name].filter(Boolean).join(' · ') || item.barcode
    if (!window.confirm([
      '이 줄을 카트에서 삭제하시겠습니까?',
      name,
      `바코드 ${item.barcode} · 위치 ${item.location || '(위치없음)'} · ${item.alloc_qty.toLocaleString()}개`,
      '',
      "되돌릴 수 없으며, 사입 화면의 '출고' 수량도 다시 채워지지 않습니다.",
    ].join('\n'))) return

    try {
      await deleteOutboundCartItem(userId, item.id)
      showToast('삭제 완료')
    } catch (err) {
      noticeDeleteError(err)
    }
    await reload()
  }), [runExclusive, reload, noticeDeleteError, showToast, userId])

  // ═════════════════════════════════════════════════════════════════
  // 화면에 줄 값
  // ═════════════════════════════════════════════════════════════════

  const selectedCart = useMemo(
    () => carts.find((cart) => cart.id === selectedId) ?? null,
    [carts, selectedId],
  )
  const summary = useMemo(() => (items ? summarizeItems(items) : null), [items])
  const isDone = selectedCart?.status === 'DONE' || (items !== null && hasDeductedLine(items))

  const shortages = useMemo(
    () => (content && !isDone ? shortagesOf(content) : NO_SHORTAGES),
    [content, isDone],
  )
  const stockError = isDone ? null : content?.stockError ?? null

  const options = useMemo<ShipmentCartOption[]>(
    () => carts.map((cart) => ({ id: cart.id, label: optionLabelOf(cart, progress.get(cart.id)) })),
    [carts, progress],
  )

  // ── 출고박스 (보기 · 이동 · 만들기) ────────────────────────────
  const boxes = useShipmentCartBoxes({
    userId, cartId: selectedId, items, boxes: content?.boxes ?? null,
    runExclusive, loadContent, reload, setNotice, showToast,
  })

  const isLoading = cartsLoading || itemsLoading
  const canDeduct = selectedCart !== null && !isDone && !isLoading && busy === null && (items?.length ?? 0) > 0

  return {
    // ── 목록 · 선택 ──
    options, cartsLoading, cartsError, selectedId, selectedCart, selectCart,
    // ── 줄 ──
    items, itemsError, summary, isDone, isLoading, shortages, stockError,
    // ── 작업 ──
    busy, canDeduct, refresh, deduct, removeCart, removeItem,
    // ── 출고박스 ──
    boxes,
    // ── 안내 ──
    notice, dismissNotice: useCallback(() => setNotice(null), []),
  }
}

export type ShipmentCartState = ReturnType<typeof useShipmentCart>
