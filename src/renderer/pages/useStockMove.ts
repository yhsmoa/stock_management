// ═══════════════════════════════════════════════════════════════════
// useStockMove — 재고 이동(/stock-move) 화면 상태 · 동작
//   왼쪽 = 보내는 위치, 오른쪽 = 받는 위치.
//   - 왼쪽 위치 스캔 → 그 위치의 재고 목록(체크박스) → 입력 커서는 오른쪽 위치 칸으로
//   - 오른쪽 위치 스캔 → 그 위치의 재고 목록 (재고가 없는 새 위치도 받는 위치가 될 수 있다)
//   - [이동]: 체크한 줄을 받는 위치로 — DB 함수 한 번이라 전부 옮기거나 하나도 안 옮긴다.
//     끝나면(성공 · 실패 모두) 두 목록을 DB 에서 다시 읽는다.
//   조회 결과는 요청 번호로만 반영한다 — 연달아 스캔하면 마지막 스캔만 남는다.
//   규칙은 services/stockMoveService.ts, DB 는 StockService.
// ═══════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StockService } from '../services/stockService'
import type { Stock } from '../types/stock'
import {
  buildDestinationPreview,
  buildStockMovePlan,
  isAllPicked,
  isDbAnswered,
  moveErrorText,
  normalizeLocation,
  prunePicks,
  toggleAllPicks,
  togglePick,
  type StockMovePicks,
} from '../services/stockMoveService'

// ── 타입 ──────────────────────────────────────────────────────────
export type StockMoveSide = 'from' | 'to'

/** 한쪽 보드의 상태 — location 은 목록을 읽은 위치 (입력칸 글자와 다를 수 있다) */
export interface StockMoveSideState {
  location: string
  rows: Stock[]
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string
}

/** 보드 위 안내 한 줄 */
export interface StockMoveNotice {
  tone: 'error' | 'success'
  text: string
}

/** 조회 한 번의 결과 — stale = 그사이 같은 쪽에서 다른 조회가 시작돼 이 결과는 버렸다 */
type LoadResult = { kind: 'ok'; rows: Stock[] } | { kind: 'failed' } | { kind: 'stale' }

const IDLE_SIDE: StockMoveSideState = { location: '', rows: [], status: 'idle', error: '' }

const SIDE_LABEL: Record<StockMoveSide, string> = { from: '보내는 위치', to: '받는 위치' }

// ── 사용자 ID ─────────────────────────────────────────────────────
const getUserId = (): string | null => {
  const raw = localStorage.getItem('user')
  if (!raw) return null
  try { return JSON.parse(raw)?.id ?? null } catch { return null }
}

const NO_USER_TEXT = '사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.'

export function useStockMove() {
  // ═══════════════════════════════════════════════════════════════
  // 상태
  // ═══════════════════════════════════════════════════════════════
  const [fromInput, setFromInput] = useState('')
  const [toInput, setToInput] = useState('')
  const [from, setFrom] = useState<StockMoveSideState>(IDLE_SIDE)
  const [to, setTo] = useState<StockMoveSideState>(IDLE_SIDE)
  const [picks, setPicks] = useState<StockMovePicks>({})
  const [notice, setNotice] = useState<StockMoveNotice | null>(null)
  const [isMoving, setIsMoving] = useState(false)

  const movingRef = useRef(false)                          // 연속 클릭의 중복 실행 방지
  const seqRef = useRef<Record<StockMoveSide, number>>({ from: 0, to: 0 })   // 쪽마다 마지막 조회 번호
  const fromRef = useRef<HTMLInputElement>(null)
  const toRef = useRef<HTMLInputElement>(null)

  // ── 처음 들어오면 보내는 위치 칸으로 ──
  useEffect(() => { fromRef.current?.focus() }, [])

  /** 입력칸으로 가서 글자를 모두 고른다 (다음 스캔이 덮어쓰도록) */
  const focusInput = useCallback((side: StockMoveSide) => {
    const el = side === 'from' ? fromRef.current : toRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [])

  // ═══════════════════════════════════════════════════════════════
  // 조회
  // ═══════════════════════════════════════════════════════════════

  /**
   * 한쪽 목록을 읽어 그쪽 상태에 반영한다.
   *   keepRows: 같은 위치를 다시 읽을 때 목록을 비우지 않는다 (이동 직후).
   */
  const loadSide = useCallback(
    async (side: StockMoveSide, location: string, keepRows = false): Promise<LoadResult> => {
      const setSide = side === 'from' ? setFrom : setTo
      const seq = ++seqRef.current[side]
      const userId = getUserId()
      if (!userId) {
        setSide({ location, rows: [], status: 'error', error: NO_USER_TEXT })
        if (side === 'from') setPicks({})
        return { kind: 'failed' }
      }

      setSide(prev => ({ location, rows: keepRows ? prev.rows : [], status: 'loading', error: '' }))
      try {
        const rows = await StockService.getStocksByLocationStrict(userId, location)
        if (seq !== seqRef.current[side]) return { kind: 'stale' }
        setSide({ location, rows, status: 'ready', error: '' })
        if (side === 'from') setPicks(prev => prunePicks(prev, rows))
        return { kind: 'ok', rows }
      } catch (e) {
        if (seq !== seqRef.current[side]) return { kind: 'stale' }
        console.error(`[useStockMove] ${SIDE_LABEL[side]} 조회 실패:`, e)
        setSide({ location, rows: [], status: 'error', error: `재고를 불러오지 못했습니다: ${moveErrorText(e)}` })
        if (side === 'from') setPicks({})
        return { kind: 'failed' }
      }
    },
    [],
  )

  /** 한쪽을 비운다 (진행 중인 조회 결과도 버린다) */
  const resetSide = useCallback((side: StockMoveSide) => {
    seqRef.current[side]++
    if (side === 'from') {
      setFrom(IDLE_SIDE)
      setPicks({})
    } else {
      setTo(IDLE_SIDE)
    }
  }, [])

  // ═══════════════════════════════════════════════════════════════
  // 위치 스캔
  // ═══════════════════════════════════════════════════════════════

  /** 보내는 위치 Enter → 목록을 읽고 받는 위치 칸으로 */
  const submitFrom = useCallback(async () => {
    if (movingRef.current) return
    const location = normalizeLocation(fromInput)
    if (!location) {
      setNotice({ tone: 'error', text: '보내는 위치를 입력하세요.' })
      return
    }

    setFromInput(location)
    setPicks({})          // 위치가 바뀌면 체크는 새로
    setNotice(null)

    // 받는 위치와 같아지면 받는 쪽을 비운다 (같은 위치끼리는 옮길 수 없다)
    if (to.location === location) {
      resetSide('to')
      setToInput('')
    }

    // 조회를 기다리지 않고 바로 받는 위치 칸으로 — 연달아 스캔해도 두 번째 값이 오른쪽에 들어간다
    focusInput('to')

    // 옮길 것이 없으면(재고 없음 · 조회 실패) 보내는 위치 칸으로 되돌린다.
    // 그사이 다시 스캔했으면(stale) 그 스캔이 스스로 커서를 옮긴다.
    const result = await loadSide('from', location)
    if (result.kind === 'ok' && result.rows.length === 0) {
      setNotice({ tone: 'error', text: `'${location}' 위치에 재고가 없습니다.` })
      focusInput('from')
    } else if (result.kind === 'failed') {
      focusInput('from')
    }
  }, [fromInput, to.location, resetSide, focusInput, loadSide])

  /** 받는 위치 Enter → 목록을 읽는다 */
  const submitTo = useCallback(async () => {
    if (movingRef.current) return
    const location = normalizeLocation(toInput)
    if (!location) {
      setNotice({ tone: 'error', text: '받는 위치를 입력하세요.' })
      return
    }

    setToInput(location)
    if (location === from.location) {
      resetSide('to')
      setNotice({ tone: 'error', text: `받는 위치가 보내는 위치와 같습니다 ('${location}'). 다른 위치를 스캔하세요.` })
      focusInput('to')
      return
    }

    setNotice(null)
    focusInput('to')
    await loadSide('to', location)
  }, [toInput, from.location, resetSide, focusInput, loadSide])

  /** 조회 실패한 쪽 다시 읽기 */
  const retrySide = useCallback((side: StockMoveSide) => {
    if (movingRef.current) return
    const location = side === 'from' ? from.location : to.location
    if (location) void loadSide(side, location)
  }, [from.location, to.location, loadSide])

  // ═══════════════════════════════════════════════════════════════
  // 체크 · 이동 수량
  // ═══════════════════════════════════════════════════════════════

  const toggleRow = useCallback((row: Stock) => {
    if (movingRef.current) return
    setPicks(prev => togglePick(prev, row))
  }, [])

  const toggleAll = useCallback(() => {
    if (movingRef.current) return
    setPicks(prev => toggleAllPicks(prev, from.rows))
  }, [from.rows])

  /** 체크한 줄의 이동 수량 입력 (검사는 계획에서 — 여기서는 글자만 담는다) */
  const setMoveQty = useCallback((id: string, text: string) => {
    if (movingRef.current) return
    setPicks(prev => (id in prev ? { ...prev, [id]: text } : prev))
  }, [])

  // ═══════════════════════════════════════════════════════════════
  // 파생값
  // ═══════════════════════════════════════════════════════════════

  /** 지금 체크대로 만든 계획 — 버튼 · 미리 보기 · 실행이 같은 값을 본다 */
  const plan = useMemo(
    () => buildStockMovePlan(from.rows, picks, from.location, to.location),
    [from.rows, picks, from.location, to.location],
  )

  const destRows = useMemo(
    () => buildDestinationPreview(to.rows, from.rows, picks),
    [to.rows, from.rows, picks],
  )

  const pickedCount = useMemo(() => from.rows.filter(r => r.id in picks).length, [from.rows, picks])
  const allPicked = useMemo(() => isAllPicked(picks, from.rows), [picks, from.rows])
  const fromQty = useMemo(() => from.rows.reduce((sum, r) => sum + (r.qty ?? 0), 0), [from.rows])
  const toQty = useMemo(() => to.rows.reduce((sum, r) => sum + (r.qty ?? 0), 0), [to.rows])

  /** [이동] 을 누를 수 있는가 — 두 목록을 다 읽었고 계획에 막는 사유가 없다 */
  const bothReady = from.status === 'ready' && to.status === 'ready'
  const canMove = bothReady && plan.errors.length === 0 && !isMoving

  /** [이동] 이 잠긴 이유 (버튼 title) */
  const moveBlockedReason = useMemo(() => {
    if (isMoving) return '옮기는 중입니다'
    if (from.status === 'loading' || to.status === 'loading') return '재고를 불러오는 중입니다'
    if (from.status === 'error' || to.status === 'error') return '재고를 불러오지 못한 위치가 있습니다'
    return plan.errors[0] ?? ''
  }, [isMoving, from.status, to.status, plan.errors])

  // ═══════════════════════════════════════════════════════════════
  // [이동]
  // ═══════════════════════════════════════════════════════════════

  const move = useCallback(async () => {
    if (movingRef.current || !bothReady) return
    if (plan.errors.length > 0) {
      setNotice({ tone: 'error', text: plan.errors.join(' ') })
      return
    }
    const userId = getUserId()
    if (!userId) {
      setNotice({ tone: 'error', text: NO_USER_TEXT })
      return
    }

    const fromLocation = from.location
    const toLocation = to.location
    const summary = `${plan.moves.length.toLocaleString()}줄 · 수량 ${plan.totalQty.toLocaleString()}`
    if (!window.confirm(`재고를 옮깁니다.\n\n${fromLocation}  →  ${toLocation}\n${summary}`)) return

    movingRef.current = true
    setIsMoving(true)
    try {
      const result = await StockService.moveStocks(userId, plan.moves)
      setPicks({})
      setNotice({
        tone: 'success',
        text: `옮겼습니다 — ${fromLocation} → ${toLocation} · ${result.movedRows.toLocaleString()}줄 · 수량 ${result.movedQty.toLocaleString()}`,
      })
    } catch (e) {
      console.error('[useStockMove] 재고 이동 실패:', e)
      setNotice({
        tone: 'error',
        text: isDbAnswered(e)
          ? `옮기지 못했습니다 (바뀐 것 없음): ${moveErrorText(e)} — 목록을 다시 읽었습니다.`
          : `응답을 받지 못했습니다: ${moveErrorText(e)} — 옮겨졌을 수도 있으니 아래 목록을 확인하세요.`,
      })
    } finally {
      // 성공 · 실패 모두 DB 의 지금 모습을 다시 읽는다 (실패 사유가 '그사이 재고가 바뀜' 일 수 있다)
      await Promise.all([loadSide('from', fromLocation, true), loadSide('to', toLocation, true)])
      movingRef.current = false
      setIsMoving(false)
    }
  }, [bothReady, plan, from.location, to.location, loadSide])

  // ── 이동이 끝나면 보내는 위치 칸으로 (옮기는 중에는 입력칸이 잠겨 있어 다시 그려진 뒤에 잡는다) ──
  const wasMovingRef = useRef(false)
  useEffect(() => {
    if (wasMovingRef.current && !isMoving) focusInput('from')
    wasMovingRef.current = isMoving
  }, [isMoving, focusInput])

  return {
    // 입력
    fromInput,
    setFromInput,
    toInput,
    setToInput,
    fromRef,
    toRef,
    submitFrom,
    submitTo,
    retrySide,
    // 목록
    from,
    to,
    destRows,
    fromQty,
    toQty,
    // 체크
    picks,
    pickedCount,
    allPicked,
    toggleRow,
    toggleAll,
    setMoveQty,
    // 이동
    plan,
    canMove,
    moveBlockedReason,
    isMoving,
    move,
    // 안내
    notice,
  }
}
