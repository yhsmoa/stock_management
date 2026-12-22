/* ================================================================
   사입관리 비고 3종 — 상세 패널의 저장 흐름
   - 규칙 · DB 는 services/purchaseNoteService.ts
   - 글은 화면을 먼저 바꾸고, 저장이 끝나면 DB 에 확인된 값으로 맞춘다 (실패하면 되돌아간다)
   - 저장은 한 번에 하나씩 순서대로 — 글을 치다가 '상품 전체' 를 누르면
     포커스 아웃 저장이 끝난 뒤에 공유를 처리한다
   ================================================================ */

import { useCallback, useRef } from 'react'
import type React from 'react'
import type { RgItem } from '../../types/purchase'
import { getCurrentLabelAccount } from '../../services/labelService'
import {
  applyNoteText,
  noteGroupRows,
  savePurchaseNoteText,
  sharePurchaseNote,
  toNoteColumns,
  toNoteState,
  unsharePurchaseNote,
  type PurchaseNoteKind,
  type PurchaseNoteState,
  type PurchaseNoteTarget,
} from '../../services/purchaseNoteService'

const CONFLICT_MESSAGE = '같은 상품의 다른 옵션상품에 다른 비고가 있어 충돌이 발생됩니다. 정리해주세요'
const EMPTY_MESSAGE = '비고 내용을 먼저 입력해 주세요.'

export interface PurchaseNoteActions {
  /** 글 저장 (포커스를 벗어날 때) */
  saveNoteText: (item: RgItem, kind: PurchaseNoteKind, text: string) => Promise<void>
  /** '상품 전체' 켜기 · 끄기 */
  setNoteShared: (item: RgItem, kind: PurchaseNoteKind, shared: boolean, text: string) => Promise<void>
}

/** 같은 (상품 × 종류)의 진행 중 저장 — confirmed = DB 에 있다고 확인된 마지막 값 */
interface PendingNote {
  count: number
  confirmed: PurchaseNoteState[]
}

/** 행의 비고를 바꾼다 — 바뀌지 않은 행은 같은 객체로 둔다 (표의 행 메모이제이션) */
function withNoteStates(items: RgItem[], kind: PurchaseNoteKind, states: readonly PurchaseNoteState[]): RgItem[] {
  const byId = new Map(states.map((s) => [s.id, s]))
  return items.map((item) => {
    const next = item.id ? byId.get(item.id) : undefined
    if (!next) return item
    const now = toNoteState({ ...item, id: next.id }, kind)
    return now.text === next.text && now.shared === next.shared ? item : { ...item, ...toNoteColumns(kind, next) }
  })
}

export function usePurchaseNotes(
  itemsRef: React.MutableRefObject<RgItem[]>,
  setItems: React.Dispatch<React.SetStateAction<RgItem[]>>,
): PurchaseNoteActions {
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingRef = useRef(new Map<string, PendingNote>())

  /**
   * 저장 하나를 줄 세워 실행한다.
   *   save 가 돌려준 행 = 확인된 값 (null = 바뀐 것 없음).
   *   같은 비고의 저장이 모두 끝나면 화면을 확인된 값으로 맞춘다.
   */
  const run = useCallback((
    item: RgItem,
    kind: PurchaseNoteKind,
    optimistic: ((rows: PurchaseNoteState[]) => PurchaseNoteState[]) | null,
    save: (userId: string, target: PurchaseNoteTarget) => Promise<PurchaseNoteState[] | null>,
  ): Promise<void> => {
    const account = getCurrentLabelAccount()
    if (!item.id || !account) {
      alert('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      return Promise.resolve()
    }
    const target: PurchaseNoteTarget = { id: item.id, seller_product_id: item.seller_product_id }
    const key = `${kind}:${target.seller_product_id || target.id}`

    const states = noteGroupRows(itemsRef.current, target)
      .flatMap((row) => (row.id ? [toNoteState({ ...row, id: row.id }, kind)] : []))
    const pending = pendingRef.current.get(key) ?? { count: 0, confirmed: states }
    pending.count += 1
    pendingRef.current.set(key, pending)
    if (optimistic) setItems((prev) => withNoteStates(prev, kind, optimistic(states)))

    const job = queueRef.current.then(async () => {
      try {
        const rows = await save(account.id, target)
        if (rows) pending.confirmed = rows
      } catch (e) {
        console.error('[비고] 저장 실패:', e)
        alert(`비고를 저장하지 못했습니다.\n${e instanceof Error ? e.message : String(e)}`)
      } finally {
        pending.count -= 1
        if (pending.count === 0) {
          pendingRef.current.delete(key)
          setItems((prev) => withNoteStates(prev, kind, pending.confirmed))
        }
      }
    })
    queueRef.current = job
    return job
  }, [itemsRef, setItems])

  // ── 글 저장 ───────────────────────────────────────────────────
  const saveNoteText = useCallback((item: RgItem, kind: PurchaseNoteKind, text: string) => run(
    item,
    kind,
    (rows) => applyNoteText(rows, item.id!, text),
    (userId, target) => savePurchaseNoteText(userId, target, kind, text),
  ), [run])

  // ── '상품 전체' ───────────────────────────────────────────────
  const setNoteShared = useCallback((item: RgItem, kind: PurchaseNoteKind, shared: boolean, text: string) => run(
    item,
    kind,
    null,   // 충돌은 DB 를 읽어야 알 수 있어 화면을 먼저 바꾸지 않는다
    async (userId, target) => {
      if (!shared) return unsharePurchaseNote(userId, target, kind)
      const result = await sharePurchaseNote(userId, target, kind, text)
      if (result.status === 'saved') return result.rows
      alert(result.status === 'conflict' ? CONFLICT_MESSAGE : EMPTY_MESSAGE)
      return null
    },
  ), [run])

  return { saveNoteText, setNoteShared }
}
