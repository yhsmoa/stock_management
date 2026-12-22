// ═══════════════════════════════════════════════════════════════════
// useMobileOutbound — 모바일 출고리스트(/mobile) 화면 상태 · 저장
//   화면: home(작업 고르기) → list(출고 카트) → deck(카드 덱)
//   - 조회 결과는 요청 번호로만 반영한다 — 빠르게 다른 카트를 열어도 마지막 것만 남는다.
//     진행 중인 저장이 있으면 끝난 뒤에 읽고, 읽는 도중 저장을 시작하면 그 조회는 버린다
//     (저장 전 값이 저장한 값을 덮지 않게).
//   - 처리 저장은 화면을 먼저 바꾸고 실패하면 되돌린다. 저장은 한 번에 하나만.
//   - 네트워크 오류는 같은 값으로 다시 보낸다 (같은 값을 다시 써도 결과가 같다).
//   규칙은 services/mobileOutboundRules.ts, DB 는 services/outboundCartService.ts
// ═══════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { OutboundCart, OutboundCartItem } from '../types/outboundCart'
import { getCurrentLabelAccount } from '../services/labelService'
import {
  fetchOutboundCartItems,
  fetchOutboundCartProgress,
  fetchOutboundCarts,
  markOutboundCartItem,
  OutboundCartChangedError,
  saveOutboundCartItemMemo,
  setOutboundCartItemBox,
} from '../services/outboundCartService'
import {
  applyMark,
  boxNoForMark,
  findFirstPending,
  findNextPending,
  findNextPendingCart,
  FIRST_BOX_NO,
  isNetworkError,
  isSamePick,
  parseBoxMemory,
  pruneBoxMemory,
  relocateIndex,
  resolveCurrentBox,
  sortItemsForPicking,
  summarizeDeck,
  type BoxMemory,
  type MobileCart,
  type PickMark,
} from '../services/mobileOutboundRules'

// ── 상수 ──────────────────────────────────────────────────────────
/** 네트워크 오류 때 다시 보내기 전 쉬는 시간 — 항목 수 = 재시도 횟수 */
const RETRY_DELAYS_MS: readonly number[] = [400, 800]
const TOAST_MS = 2600
/** 카트마다 지금 담는 박스 (계정별로 나눈다) */
const BOX_MEMORY_KEY = 'mobile_outbound_box_v1'

const NO_ACCOUNT_TEXT = '로그인 정보를 찾을 수 없습니다. 다시 로그인해 주세요.'
const NETWORK_TEXT = '네트워크가 끊겼습니다.\n와이파이 · 데이터를 확인하고 다시 눌러 주세요.'

// ── 타입 ──────────────────────────────────────────────────────────
export type MobileScreen = 'home' | 'list' | 'deck'

/** 열려 있는 시트 — 카드는 줄 id 로 가리킨다 (다시 읽으면 순번이 달라질 수 있다) */
export type MobileSheet =
  | { kind: 'short'; itemId: string }
  | { kind: 'memo'; itemId: string }
  /** itemId null = 지금 담는 박스 고르기 · 값이 있으면 그 줄의 박스만 바꾸기 */
  | { kind: 'box'; itemId: string | null }

/** 덱을 이 카드로 넘기라는 요청 (같은 자리로 다시 보낼 수 있게 매번 새 객체) */
export interface DeckMove {
  index: number
  instant: boolean
}

type LoadStatus = 'idle' | 'loading' | 'ready' | 'error'
type DeckLoadResult = 'ok' | 'closed' | 'empty' | 'failed' | 'stale'

// ── 도우미 ────────────────────────────────────────────────────────
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

const errorText = (e: unknown): string => {
  if (isNetworkError(e)) return NETWORK_TEXT
  return e instanceof Error && e.message ? e.message : '알 수 없는 오류'
}

/** 네트워크 오류면 같은 요청을 다시 보낸다 — 그 밖의 오류는 바로 throw */
async function withNetworkRetry<T>(run: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await run()
    } catch (e) {
      if (!isNetworkError(e)) throw e
      await wait(delay)
    }
  }
  return run()
}

const boxMemoryKey = (userId: string): string => `${BOX_MEMORY_KEY}:${userId}`

function readBoxMemory(userId: string): BoxMemory {
  try {
    return parseBoxMemory(localStorage.getItem(boxMemoryKey(userId)))
  } catch {
    return {}   // 저장소를 못 쓰는 브라우저 — 기억 없이 동작한다
  }
}

function writeBoxMemory(userId: string, memory: BoxMemory): void {
  try {
    localStorage.setItem(boxMemoryKey(userId), JSON.stringify(memory))
  } catch {
    // 기억하지 못해도 작업에는 지장이 없다 (다음에 열면 카트에서 쓴 최대 번호로 시작)
  }
}

// ══════════════════════════════════════════════════════════════════
// 훅
// ══════════════════════════════════════════════════════════════════

export function useMobileOutbound() {
  const account = useMemo(() => getCurrentLabelAccount(), [])
  const userId = account?.id ?? null
  const worker = account?.username ?? null

  const [screen, setScreen] = useState<MobileScreen>('home')

  // ── 토스트 ────────────────────────────────────────────────────
  const [toast, setToast] = useState({ text: '', visible: false })
  const toastTimer = useRef<number>()
  const showToast = useCallback((text: string) => {
    window.clearTimeout(toastTimer.current)
    setToast({ text, visible: true })
    toastTimer.current = window.setTimeout(
      () => setToast((prev) => ({ ...prev, visible: false })),
      TOAST_MS,
    )
  }, [])
  useEffect(() => () => window.clearTimeout(toastTimer.current), [])

  // ══════════════════════════════════════════════════════════════
  // 저장 잠금 — 저장은 한 번에 하나 (중복 탭 방지)
  // ══════════════════════════════════════════════════════════════
  const [saving, setSaving] = useState(false)
  /** 진행 중인 저장 (끝나면 null). 조회는 이것을 기다린 뒤 읽는다 */
  const pendingSave = useRef<Promise<void> | null>(null)

  // ══════════════════════════════════════════════════════════════
  // 출고 카트 목록
  // ══════════════════════════════════════════════════════════════
  const [carts, setCarts] = useState<MobileCart[]>([])
  const [listStatus, setListStatus] = useState<LoadStatus>('idle')
  const [listError, setListError] = useState('')
  const listSeq = useRef(0)

  const loadCarts = useCallback(async () => {
    const seq = ++listSeq.current
    setListStatus('loading')
    try {
      if (!userId) throw new Error(NO_ACCOUNT_TEXT)
      await pendingSave.current
      const openCarts = await fetchOutboundCarts(userId, { onlyOpen: true })
      const progress = await fetchOutboundCartProgress(userId, openCarts.map((cart) => cart.id))
      if (seq !== listSeq.current) return
      setCarts(openCarts.map((cart) => ({
        cart,
        progress: progress.get(cart.id) ?? { lineCount: 0, doneCount: 0, allocQty: 0 },
      })))
      setListError('')
      setListStatus('ready')
      writeBoxMemory(userId, pruneBoxMemory(readBoxMemory(userId), openCarts.map((cart) => cart.id)))
    } catch (e) {
      if (seq !== listSeq.current) return
      setListError(errorText(e))
      setListStatus('error')
    }
  }, [userId])

  // ══════════════════════════════════════════════════════════════
  // 카드 덱
  // ══════════════════════════════════════════════════════════════
  const [cart, setCart] = useState<OutboundCart | null>(null)
  const [items, setItems] = useState<OutboundCartItem[]>([])
  const [index, setIndex] = useState(0)
  const [move, setMove] = useState<DeckMove>({ index: 0, instant: true })
  const [deckStatus, setDeckStatus] = useState<LoadStatus>('idle')
  const [deckError, setDeckError] = useState('')
  const [currentBox, setCurrentBox] = useState(FIRST_BOX_NO)
  const [sheet, setSheet] = useState<MobileSheet | null>(null)
  const deckSeq = useRef(0)

  // ── 비동기 처리에서 읽는 최신 값 (저장이 끝났을 때 화면이 바뀌어 있을 수 있다) ──
  const live = useRef({ screen, cart, items, index, currentBox })
  live.current = { screen, cart, items, index, currentBox }

  /** 카드로 이동 (items.length = 완료 카드) */
  const goTo = useCallback((target: number, instant = false) => {
    const next = Math.max(0, Math.min(live.current.items.length, target))
    setIndex(next)
    setMove({ index: next, instant })
  }, [])

  const openList = useCallback(() => {
    deckSeq.current += 1   // 열던 덱의 조회 결과는 버린다
    setSheet(null)
    setScreen('list')
    void loadCarts()
  }, [loadCarts])

  /** 카트의 줄을 읽어 덱에 싣는다. first = 카트를 처음 열 때 (첫 미처리 카드부터) */
  const loadDeck = useCallback(async (target: OutboundCart, first: boolean): Promise<DeckLoadResult> => {
    const seq = ++deckSeq.current
    setDeckStatus('loading')
    try {
      if (!userId) throw new Error(NO_ACCOUNT_TEXT)
      await pendingSave.current
      const [openCarts, rows] = await Promise.all([
        fetchOutboundCarts(userId, { onlyOpen: true }),
        fetchOutboundCartItems(userId, target.id),
      ])
      if (seq !== deckSeq.current) return 'stale'

      // ── 열 수 없는 카트 → 목록으로 ──
      if (!openCarts.some((open) => open.id === target.id)) {
        showToast(`'${target.cart_name}' 은(는) 재고 차감이 끝났거나 지워진 카트입니다.`)
        openList()
        return 'closed'
      }
      if (rows.length === 0) {
        showToast(`'${target.cart_name}' 에 담긴 상품이 없습니다.`)
        openList()
        return 'empty'
      }

      // ── 카드 자리: 처음이면 첫 미처리, 다시 읽기면 보던 줄 ──
      const sorted = sortItemsForPicking(rows)
      const before = live.current
      const at = first
        ? findFirstPending(sorted)
        : relocateIndex(sorted, before.items[before.index]?.id ?? null, before.index)
      if (first) setCurrentBox(resolveCurrentBox(sorted, readBoxMemory(userId)[target.id]))
      setItems(sorted)
      setIndex(at)
      setMove({ index: at, instant: true })
      setDeckError('')
      setDeckStatus('ready')
      return 'ok'
    } catch (e) {
      if (seq !== deckSeq.current) return 'stale'
      setDeckError(errorText(e))
      setDeckStatus('error')
      return 'failed'
    }
  }, [openList, showToast, userId])

  const openCart = useCallback((target: OutboundCart) => {
    listSeq.current += 1   // 목록을 새로 읽던 중이면 버린다 (돌아올 때 다시 읽는다)
    setCart(target)
    setItems([])
    setIndex(0)
    setDeckError('')
    setSheet(null)
    setScreen('deck')
    void loadDeck(target, true)
  }, [loadDeck])

  const openNextPendingCart = useCallback(() => {
    const next = findNextPendingCart(carts)
    if (next) openCart(next.cart)
    else showToast('남은 카트가 없습니다.')
  }, [carts, openCart, showToast])

  /** [새로고침] · [다시 시도] — 아직 한 번도 못 읽었으면 처음 여는 것과 같다 */
  const reloadDeck = useCallback(() => {
    const { cart: opened, items: loaded } = live.current
    if (opened) void loadDeck(opened, loaded.length === 0)
  }, [loadDeck])

  // ══════════════════════════════════════════════════════════════
  // 저장
  // ══════════════════════════════════════════════════════════════

  /** 줄 하나를 바꿔 끼운다 — 그사이 다른 카트를 열었으면 맞는 줄이 없어 아무 일도 없다 */
  const replaceItem = useCallback((row: OutboundCartItem) => {
    setItems((prev) => prev.map((item) => (item.id === row.id ? row : item)))
  }, [])

  /**
   * 줄 하나 저장 — 성공하면 true.
   *   optimistic: 먼저 보여 줄 모습 (null = 저장된 뒤에만 바꾼다)
   *   isSaved   : 응답을 못 받았을 때, 다시 읽은 줄이 이미 저장된 모습인가
   */
  const saveItem = useCallback(async (
    before: OutboundCartItem,
    optimistic: OutboundCartItem | null,
    request: (uid: string) => Promise<OutboundCartItem>,
    isSaved: (row: OutboundCartItem) => boolean,
  ): Promise<boolean> => {
    const { cart: savedCart } = live.current
    if (!userId || !savedCart || pendingSave.current) return false

    // ── 잠금 · 읽는 중이던 덱은 버린다 (저장 전 값이라) ──
    let release = () => {}
    pendingSave.current = new Promise<void>((resolve) => { release = resolve })
    setSaving(true)
    deckSeq.current += 1
    setDeckStatus('ready')
    if (optimistic) replaceItem(optimistic)

    const isStillOpen = () => live.current.screen === 'deck' && live.current.cart?.id === savedCart.id
    let changed = false
    try {
      replaceItem(await withNetworkRetry(() => request(userId)))
      return true
    } catch (e) {
      if (optimistic) replaceItem(before)

      if (e instanceof OutboundCartChangedError) {
        changed = true
        return false
      }
      // ── 응답을 못 받음 — 저장됐는지 다시 읽어 화면을 맞춘다 ──
      if (isNetworkError(e)) {
        try {
          const row = (await fetchOutboundCartItems(userId, savedCart.id)).find((r) => r.id === before.id)
          if (row) {
            replaceItem(row)
            if (isSaved(row)) {
              showToast('연결이 불안정했지만 저장은 됐습니다.')
              return true
            }
          }
        } catch (readError) {
          console.error('[useMobileOutbound:saveItem] 저장 확인 실패', readError)
        }
      }
      showToast(`저장 실패 — ${errorText(e)}`)
      return false
    } finally {
      pendingSave.current = null
      setSaving(false)
      release()
      // ── 그사이 바뀐 줄 — 잠금을 푼 뒤 덱을 다시 읽는다 (차감 완료면 목록으로) ──
      if (changed) {
        showToast('그사이 바뀐 줄입니다 (재고 차감 · 삭제 · 배정 수량 변경).\n다시 불러옵니다.')
        if (isStillOpen()) {
          setSheet(null)
          void loadDeck(savedCart, false)
        }
      }
    }
  }, [loadDeck, replaceItem, showToast, userId])

  /** 줄 처리 저장 (찾음 · 부족 · 없음 · 대기로 되돌리기) */
  const saveMark = useCallback((item: OutboundCartItem, mark: PickMark): Promise<boolean> => {
    const optimistic = applyMark(item, mark, worker, new Date().toISOString())
    return saveItem(
      item,
      optimistic,
      (uid) => markOutboundCartItem(uid, item, { ...mark, by: worker }),
      (row) => isSamePick(row, optimistic),
    )
  }, [saveItem, worker])

  /** 저장한 카드를 아직 보고 있으면 다음 미처리 카드로 (없으면 완료 카드) */
  const advanceFrom = useCallback((itemId: string) => {
    const { items: rows, index: at } = live.current
    if (rows[at]?.id === itemId) goTo(findNextPending(rows, at))
  }, [goTo])

  // ── [찾음] = 배정 수량 전부 ───────────────────────────────────
  const markFound = useCallback(async () => {
    const { items: rows, index: at, currentBox: box } = live.current
    const item = rows[at]
    if (!item) return
    // 이미 찾아 박스에 담은 줄 — 다시 쓰면 처리자 · 시각만 바뀐다
    if (item.pick_status === 'FOUND' && item.box_no !== null) {
      goTo(findNextPending(rows, at))
      return
    }
    const mark = { pickedQty: item.alloc_qty, boxNo: boxNoForMark(item, item.alloc_qty, box) }
    if (await saveMark(item, mark)) advanceFrom(item.id)
  }, [advanceFrom, goTo, saveMark])

  // ── [부족] 키패드 확인 ────────────────────────────────────────
  const confirmShort = useCallback(async (item: OutboundCartItem, pickedQty: number) => {
    setSheet(null)
    const mark = { pickedQty, boxNo: boxNoForMark(item, pickedQty, live.current.currentBox) }
    if (await saveMark(item, mark)) advanceFrom(item.id)
  }, [advanceFrom, saveMark])

  // ── [취소] = 대기로 되돌림 ────────────────────────────────────
  const clearMark = useCallback((item: OutboundCartItem) => {
    void saveMark(item, { pickedQty: null, boxNo: null })
  }, [saveMark])

  // ── 출고박스 ──────────────────────────────────────────────────
  /** 지금 담는 박스 바꾸기 (이 폰에 기억) */
  const chooseCurrentBox = useCallback((boxNo: number) => {
    setSheet(null)
    setCurrentBox(boxNo)
    const opened = live.current.cart
    if (userId && opened) writeBoxMemory(userId, { ...readBoxMemory(userId), [opened.id]: boxNo })
  }, [userId])

  /** 처리한 줄의 박스만 바꾸기 */
  const changeItemBox = useCallback((item: OutboundCartItem, boxNo: number) => {
    setSheet(null)
    if (item.box_no === boxNo) return
    void saveItem(
      item,
      { ...item, box_no: boxNo },
      (uid) => setOutboundCartItemBox(uid, item.id, boxNo),
      (row) => row.box_no === boxNo,
    )
  }, [saveItem])

  // ── 메모 (저장된 뒤에 시트를 닫는다 — 실패해도 쓴 글이 남게) ──
  const saveMemo = useCallback(async (item: OutboundCartItem, memo: string) => {
    const next = memo.trim() || null
    const ok = await saveItem(
      item,
      null,
      (uid) => saveOutboundCartItemMemo(uid, item.id, next),
      (row) => row.memo === next,
    )
    if (!ok) return
    setSheet((prev) => (prev?.kind === 'memo' && prev.itemId === item.id ? null : prev))
    showToast(next ? '메모를 저장했습니다.' : '메모를 지웠습니다.')
  }, [saveItem, showToast])

  const closeSheet = useCallback(() => setSheet(null), [])
  const goHome = useCallback(() => {
    listSeq.current += 1
    setScreen('home')
  }, [])

  const summary = useMemo(() => summarizeDeck(items), [items])

  return {
    worker, screen, toast, showToast, saving,
    // 목록
    carts, listStatus, listError, loadCarts, openList, goHome, openCart, openNextPendingCart,
    // 덱
    cart, items, index, setIndex, move, goTo, summary, deckStatus, deckError, reloadDeck,
    // 처리 · 시트
    currentBox, sheet, setSheet, closeSheet,
    markFound, confirmShort, clearMark, chooseCurrentBox, changeItemBox, saveMemo,
  }
}

export type MobileOutbound = ReturnType<typeof useMobileOutbound>
