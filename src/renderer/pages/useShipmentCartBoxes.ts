/* ================================================================
   출고리스트 › 출고 카트의 박스 — 보는 범위 · 줄 선택 · 이동 · 만들기
   - 조회 · 한 번에 하나만 실행 · 안내는 useShipmentCart 것을 받아 쓴다
   - 배분을 바꾸기 직전에 줄을 다시 읽어 화면과 같은지 본다 — DB 는 찾은 수량만 확인하므로,
     그사이 모바일이 박스만 옮긴 줄을 옛 배분으로 덮지 않게 한다
   ================================================================ */

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  createOutboundCartBox,
  deleteOutboundCartBox,
  fetchOutboundCartItems,
  OutboundCartChangedError,
  OutboundCartUnknownResultError,
  setOutboundCartItemBoxes,
} from '../services/outboundCartService'
import {
  isSameBoxing,
  planBulkBoxMove,
  rowsInView,
  summarizeBoxes,
  type BoxOverview,
  type BoxView,
  type BoxViewRow,
} from '../services/shipmentCartBoxRules'
import type { OutboundCartBox, OutboundCartItem, OutboundItemBox } from '../types/outboundCart'
import type { ShipmentCartNotice } from './useShipmentCart'

// ── 타입 · 상수 ───────────────────────────────────────────────────

/** 옮길 곳 — 박스 번호 또는 새 박스 */
export type BoxTarget = number | 'new'

interface Options {
  userId: string | null
  cartId: string | null
  /** null = 아직 읽지 못함 */
  items: OutboundCartItem[] | null
  boxes: OutboundCartBox[] | null
  runExclusive: (kind: 'box', task: () => Promise<void>) => Promise<void>
  loadContent: (cartId: string) => Promise<unknown>
  reload: () => Promise<unknown>
  setNotice: (notice: ShipmentCartNotice | null) => void
  showToast: (text: string) => void
}

const NO_ROWS: BoxViewRow[] = []
const NO_BOXES: BoxOverview = { boxes: [], unboxedQty: 0 }

function boxErrorText(err: unknown): string {
  if (err instanceof OutboundCartChangedError) return err.message   // DB 문구가 무엇이 바뀌었는지 말한다
  if (err instanceof OutboundCartUnknownResultError) {
    return '서버 응답을 받지 못했습니다. 박스 변경이 반영됐을 수 있습니다 — 다시 읽은 목록에서 확인해 주세요.'
  }
  return `박스를 바꾸지 못했습니다 — ${err instanceof Error ? err.message : String(err)}`
}

// ══════════════════════════════════════════════════════════════════
// 훅
// ══════════════════════════════════════════════════════════════════

export function useShipmentCartBoxes({
  userId, cartId, items, boxes, runExclusive, loadContent, reload, setNotice, showToast,
}: Options) {
  const [requestedView, setRequestedView] = useState<BoxView>('all')
  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(new Set())
  /** 박스 배정 창을 연 줄 */
  const [editingId, setEditingId] = useState<string | null>(null)

  // ── 카트를 바꾸면 처음부터 ─────────────────────────────────────
  useEffect(() => {
    setRequestedView('all')
    setCheckedIds(new Set())
    setEditingId(null)
  }, [cartId])

  // ═════════════════════════════════════════════════════════════════
  // 화면에 줄 값
  // ═════════════════════════════════════════════════════════════════

  const overview = useMemo(
    () => (items && boxes ? summarizeBoxes(boxes, items) : NO_BOXES),
    [items, boxes],
  )

  /** 보던 박스가 지워졌거나 미배정이 다 없어졌으면 전체로 */
  const view: BoxView = requestedView === 'all'
    || (requestedView === 'unboxed'
      ? overview.unboxedQty > 0
      : overview.boxes.some((box) => box.boxNo === requestedView))
    ? requestedView
    : 'all'

  const rows = useMemo(() => (items ? rowsInView(items, view) : NO_ROWS), [items, view])
  /** 체크한 줄 중 지금 보이는 것만 */
  const checkedItems = useMemo(
    () => rows.filter((row) => checkedIds.has(row.item.id)).map((row) => row.item),
    [rows, checkedIds],
  )
  const editingItem = useMemo(
    () => items?.find((item) => item.id === editingId && (item.picked_qty ?? 0) > 0) ?? null,
    [items, editingId],
  )

  // ═════════════════════════════════════════════════════════════════
  // 보기 · 선택
  // ═════════════════════════════════════════════════════════════════

  const selectView = useCallback((next: BoxView) => {
    setRequestedView(next)
    setCheckedIds(new Set())   // 보는 범위가 바뀌면 옮기는 수량의 뜻도 바뀐다
  }, [])

  const toggleRow = useCallback((itemId: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev)
      if (!next.delete(itemId)) next.add(itemId)
      return next
    })
  }, [])

  const toggleAll = useCallback(() => {
    setCheckedIds(checkedItems.length === rows.length ? new Set() : new Set(rows.map((row) => row.item.id)))
  }, [checkedItems, rows])

  const openEditor = useCallback((item: OutboundCartItem) => {
    setNotice(null)   // 창은 연 뒤에 난 오류만 보여 준다
    setEditingId(item.id)
  }, [setNotice])
  const closeEditor = useCallback(() => setEditingId(null), [])

  // ═════════════════════════════════════════════════════════════════
  // 작업 공통
  // ═════════════════════════════════════════════════════════════════

  /** 하나만 실행 → 다시 읽기. 실패하면 안내하고 카트 목록까지 다시 읽는다 (자동 재시도 없음) */
  const runBoxTask = useCallback((
    task: (userId: string, cartId: string) => Promise<void>,
    onError?: () => void,
  ) => runExclusive('box', async () => {
    if (!userId || !cartId) return
    try {
      await task(userId, cartId)
    } catch (err) {
      onError?.()
      setNotice({ tone: 'error', text: boxErrorText(err) })
      await reload()
      return
    }
    await loadContent(cartId)
  }), [runExclusive, loadContent, reload, setNotice, userId, cartId])

  /** 화면이 본 줄이 지금도 그대로인지 — 하나라도 다르면 아무것도 보내지 않는다 */
  const assertUnchanged = useCallback(async (uid: string, cid: string, seen: readonly OutboundCartItem[]) => {
    const current = new Map((await fetchOutboundCartItems(uid, cid)).map((item) => [item.id, item]))
    const isStale = seen.some((item) => {
      const now = current.get(item.id)
      return !now || now.deducted_at !== null || !isSameBoxing(now, item)
    })
    if (isStale) {
      throw new OutboundCartChangedError('그사이 찾은 수량이나 박스가 바뀐 줄이 있어 옮기지 않았습니다. 다시 읽은 목록을 확인해 주세요.')
    }
  }, [])

  // ═════════════════════════════════════════════════════════════════
  // 박스 만들기 · 지우기
  // ═════════════════════════════════════════════════════════════════

  const createBox = useCallback(() => runBoxTask(async (uid, cid) => {
    const boxNo = await createOutboundCartBox(uid, cid)
    showToast(`📦${boxNo} 을 만들었습니다`)
  }), [runBoxTask, showToast])

  const deleteBox = useCallback((boxNo: number) => runBoxTask(async (uid, cid) => {
    await deleteOutboundCartBox(uid, cid, boxNo)
    showToast(`📦${boxNo} 을 지웠습니다`)
  }), [runBoxTask, showToast])

  // ═════════════════════════════════════════════════════════════════
  // 배분 바꾸기
  // ═════════════════════════════════════════════════════════════════

  /** 체크한 줄을 한꺼번에 — 옮기는 수량은 보는 범위에 따라 다르다 (planBulkBoxMove) */
  const moveChecked = useCallback((target: BoxTarget) => {
    const lastBoxNo = overview.boxes[overview.boxes.length - 1]?.boxNo ?? 0
    return runBoxTask(async (uid, cid) => {
      // ── 옮길 것이 있을 때만 새 박스를 만든다 ──
      const draft = planBulkBoxMove(checkedItems, view, target === 'new' ? lastBoxNo + 1 : target)
      const skipped = [
        ...(draft.skippedNotPicked > 0 ? [`찾은 수량이 없는 ${draft.skippedNotPicked.toLocaleString()}줄은 건너뛰었습니다.`] : []),
        ...(draft.skippedSame > 0 ? [`이미 그 박스에 있는 ${draft.skippedSame.toLocaleString()}줄은 그대로입니다.`] : []),
      ]
      if (draft.entries.length === 0) {
        setNotice({ tone: 'error', text: ['옮길 수 있는 줄이 없습니다.', ...skipped].join(' ') })
        return
      }
      await assertUnchanged(uid, cid, checkedItems)

      // 새 박스의 번호는 DB 가 정한다 — 화면이 짐작한 번호를 그사이 다른 사람이 만들었을 수 있다
      const boxNo = target === 'new' ? await createOutboundCartBox(uid, cid) : target
      const { entries } = planBulkBoxMove(checkedItems, view, boxNo)
      await setOutboundCartItemBoxes(uid, cid, entries)

      setCheckedIds(new Set())
      const done = `${entries.length.toLocaleString()}줄을 📦${boxNo} 에 담았습니다.`
      if (skipped.length > 0) setNotice({ tone: 'info', text: [done, ...skipped].join(' ') })
      else showToast(done)
    })
  }, [runBoxTask, assertUnchanged, checkedItems, view, overview, setNotice, showToast])

  /** 박스 배정 창의 [저장] — 줄 하나의 새 배분 전체. 끝나면(실패해도) 창을 닫는다 */
  const saveItemBoxes = useCallback((item: OutboundCartItem, nextBoxes: OutboundItemBox[]) => runBoxTask(
    async (uid, cid) => {
      await assertUnchanged(uid, cid, [item])
      await setOutboundCartItemBoxes(uid, cid, [
        { itemId: item.id, expectedPickedQty: item.picked_qty ?? 0, boxes: nextBoxes },
      ])
      setEditingId(null)
      showToast('박스 배정을 저장했습니다')
    },
    closeEditor,
  ), [runBoxTask, assertUnchanged, closeEditor, showToast])

  return {
    // ── 보기 ──
    overview, view, selectView, rows,
    // ── 선택 · 일괄 이동 ──
    checkedIds, checkedCount: checkedItems.length, toggleRow, toggleAll, moveChecked,
    // ── 박스 ──
    createBox, deleteBox,
    // ── 배정 창 ──
    editingItem, openEditor, closeEditor, saveItemBoxes,
  }
}

export type ShipmentCartBoxesState = ReturnType<typeof useShipmentCartBoxes>
