// ═══════════════════════════════════════════════════════════════════
// useBoxLabel — 박스라벨(/label-box) 화면 상태 · 동작
//   담는 길은 세 가지 — 어느 길로 담아도 한 목록(인쇄할 위치)에 모인다
//     1) 번호 넣기       : "H61~H70, Z01" — 쉼표로 여러 개, ~ 로 이어진 번호
//     2) 재고에 있는 위치 : 앞부분이 같은 위치끼리 묶어 보여 준다 — 칩 하나씩 / 묶음째
//     3) 다음 번호       : 묶음의 가장 큰 번호 다음부터 n개 (H60 → H61 ~)
//   [인쇄] 는 담긴 위치를 번호순으로, 위치마다 n장.
//   목록은 화면 상태다 (DB 에 쓰지 않는다 — 위치는 재고가 들어갈 때 생긴다).
//   규칙은 services/boxLabelCodes.ts, 조회 · 인쇄는 services/boxLabelService.ts.
// ═══════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentLabelAccount } from '../services/labelService'
import { loadBoxLabelContext, printBoxLabels, type BoxLabelContext } from '../services/boxLabelService'
import {
  BOX_LABEL_COPIES_MAX,
  BOX_LABEL_LIMIT,
  compareBoxLocations,
  groupBoxLocations,
  parseBoxLocationInput,
} from '../services/boxLabelCodes'

// ── 타입 ──────────────────────────────────────────────────────────

/** 처음 읽기(위치 · 템플릿 · 계정) 상태 */
export type BoxLabelLoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; context: BoxLabelContext }

/** 입력칸 아래 안내 한 줄 */
export interface BoxLabelNotice {
  tone: 'error' | 'success'
  text: string
}

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e))

export function useBoxLabel() {
  // ═══════════════════════════════════════════════════════════════
  // 상태
  // ═══════════════════════════════════════════════════════════════
  const [loadState, setLoadState] = useState<BoxLabelLoadState>({ kind: 'loading' })
  const [loadNonce, setLoadNonce] = useState(0)            // [새로고침] 마다 +1
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [text, setText] = useState('')
  const [copiesText, setCopiesText] = useState('1')
  const [pickedTemplateId, setPickedTemplateId] = useState<string | null>(null)   // 직접 고른 템플릿 (없으면 기본)
  const [notice, setNotice] = useState<BoxLabelNotice | null>(null)
  const [isPrinting, setIsPrinting] = useState(false)

  const printingRef = useRef(false)                        // 연속 클릭의 중복 인쇄 방지
  const inputRef = useRef<HTMLInputElement>(null)

  // ═══════════════════════════════════════════════════════════════
  // 처음 읽기 · [새로고침]
  // ═══════════════════════════════════════════════════════════════
  useEffect(() => {
    const account = getCurrentLabelAccount()
    if (!account) {
      setLoadState({ kind: 'error', message: '사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.' })
      return
    }
    let cancelled = false
    setLoadState({ kind: 'loading' })
    loadBoxLabelContext(account.id)
      .then(context => { if (!cancelled) setLoadState({ kind: 'ready', context }) })
      .catch(e => {
        if (cancelled) return
        console.error('[useBoxLabel] 위치 · 템플릿 조회 실패:', e)
        setLoadState({ kind: 'error', message: `위치 · 템플릿을 불러오지 못했습니다: ${errorText(e)}` })
      })
    return () => { cancelled = true }
  }, [loadNonce])

  const reload = useCallback(() => {
    if (printingRef.current) return
    setLoadNonce(n => n + 1)
  }, [])

  // ── 읽기가 끝나면 번호 넣기 칸으로 (읽는 동안은 입력칸이 잠겨 있어 커서를 둘 수 없다) ──
  const isReady = loadState.kind === 'ready'
  useEffect(() => {
    if (isReady) inputRef.current?.focus()
  }, [isReady])

  // ═══════════════════════════════════════════════════════════════
  // 파생값 — 위치 · 템플릿
  // ═══════════════════════════════════════════════════════════════
  const context = loadState.kind === 'ready' ? loadState.context : null

  /** 재고에 있는 위치 (글자 그대로) */
  const knownCodes = useMemo(() => (context ? context.locations.map(l => l.location) : []), [context])
  const known = useMemo(() => new Set(knownCodes), [knownCodes])
  const qtyByCode = useMemo(
    () => new Map((context?.locations ?? []).map(l => [l.location, l.qty])),
    [context],
  )
  const groups = useMemo(() => groupBoxLocations(knownCodes), [knownCodes])

  /** 인쇄 순서 = 번호순 */
  const codes = useMemo(() => Array.from(selected).sort(compareBoxLocations), [selected])
  /** 담긴 위치 중 재고에 없는 것 (새 박스 · 직접 넣은 번호) */
  const newCodes = useMemo(() => codes.filter(c => !known.has(c)), [codes, known])

  const templates = useMemo(() => context?.templates ?? [], [context])
  /** 인쇄에 쓸 템플릿 — 직접 고른 것(아직 있으면) → 기본 */
  const template = useMemo(() => {
    const picked = pickedTemplateId ? templates.find(tpl => tpl.id === pickedTemplateId) : undefined
    return picked ?? templates.find(tpl => tpl.id === context?.defaultTemplateId) ?? null
  }, [templates, pickedTemplateId, context])

  const copies = Number(copiesText)
  const copiesValid = /^\d+$/.test(copiesText.trim()) && copies >= 1 && copies <= BOX_LABEL_COPIES_MAX
  const sheets = copiesValid ? codes.length * copies : 0

  // ═══════════════════════════════════════════════════════════════
  // 담기 · 빼기
  // ═══════════════════════════════════════════════════════════════

  /** 여러 위치를 담는다 — 한도를 넘으면 하나도 담지 않고 알린다 */
  const addCodes = useCallback((list: readonly string[]): boolean => {
    if (printingRef.current || list.length === 0) return false
    const next = new Set(selected)
    list.forEach(c => next.add(c))
    if (next.size > BOX_LABEL_LIMIT) {
      setNotice({ tone: 'error', text: `한 번에 ${BOX_LABEL_LIMIT.toLocaleString()}개까지만 담을 수 있습니다.` })
      return false
    }
    setSelected(next)
    setNotice(null)
    return true
  }, [selected])

  const removeCodes = useCallback((list: readonly string[]) => {
    if (printingRef.current) return
    setSelected(prev => {
      const next = new Set(prev)
      list.forEach(c => next.delete(c))
      return next
    })
    setNotice(null)
  }, [])

  const toggle = useCallback((code: string) => {
    if (selected.has(code)) removeCodes([code])
    else addCodes([code])
  }, [selected, addCodes, removeCodes])

  const setAll = useCallback((list: readonly string[], on: boolean) => {
    if (on) addCodes(list)
    else removeCodes(list)
  }, [addCodes, removeCodes])

  /** 번호 넣기 — 하나라도 읽지 못하면 담지 않고 고치게 한다 (입력은 그대로 둔다) */
  const submitInput = useCallback(() => {
    if (printingRef.current || !context) return
    const parsed = parseBoxLocationInput(text, knownCodes)
    const errors: string[] = []
    if (parsed.badRanges.length > 0) {
      errors.push(`이어진 번호를 읽지 못했습니다: ${parsed.badRanges.join(', ')} (예: H61~H70 — 끝이 숫자여야 하고, 앞부분이 같고, 뒤 번호가 더 커야 합니다)`)
    }
    if (parsed.tooLong.length > 0) {
      errors.push(`이어진 번호가 너무 깁니다: ${parsed.tooLong.join(', ')} (한 번에 ${BOX_LABEL_LIMIT.toLocaleString()}개까지)`)
    }
    if (errors.length > 0) {
      setNotice({ tone: 'error', text: errors.join('\n') })
      return
    }
    if (parsed.codes.length > 0 && addCodes(parsed.codes)) setText('')
    inputRef.current?.focus()
  }, [context, text, knownCodes, addCodes])

  // ═══════════════════════════════════════════════════════════════
  // [인쇄]
  // ═══════════════════════════════════════════════════════════════

  /** [인쇄] 가 잠긴 이유 (버튼 title · 누를 수 있으면 빈 글자) */
  const printBlockedReason = useMemo(() => {
    if (isPrinting) return '인쇄하는 중입니다'
    if (loadState.kind === 'loading') return '위치 · 템플릿을 불러오는 중입니다'
    if (loadState.kind === 'error') return '위치 · 템플릿을 불러오지 못했습니다'
    if (!template) return "박스 라벨 템플릿이 없습니다 — [라벨 설정] 에서 종류가 '박스 라벨' 인 템플릿을 만들어 주세요"
    if (codes.length === 0) return '인쇄할 위치를 담으세요'
    if (!copiesValid) return `장수는 1 ~ ${BOX_LABEL_COPIES_MAX} 의 숫자여야 합니다`
    return ''
  }, [isPrinting, loadState.kind, template, codes.length, copiesValid])

  const canPrint = printBlockedReason === ''

  const print = useCallback(async () => {
    if (printingRef.current || !canPrint || !template || !context) return
    printingRef.current = true
    setIsPrinting(true)
    setNotice(null)
    try {
      const printed = await printBoxLabels({ template, codes, copies, account: context.account })
      setSelected(new Set())
      setNotice({
        tone: 'success',
        text: `박스라벨 ${printed.toLocaleString()}장을 프린터로 보냈습니다 (위치 ${codes.length.toLocaleString()}개 × ${copies}장).`,
      })
    } catch (e) {
      setNotice({ tone: 'error', text: errorText(e) })
    } finally {
      printingRef.current = false
      setIsPrinting(false)
    }
  }, [canPrint, template, context, codes, copies])

  // ── 인쇄가 끝나면 번호 넣기 칸으로 (인쇄 중에는 입력칸이 잠겨 있어 다시 그려진 뒤에 잡는다) ──
  const wasPrintingRef = useRef(false)
  useEffect(() => {
    if (wasPrintingRef.current && !isPrinting) inputRef.current?.focus()
    wasPrintingRef.current = isPrinting
  }, [isPrinting])

  return {
    // 읽기
    loadState,
    reload,
    // 위치
    groups,
    known,
    qtyByCode,
    knownCount: knownCodes.length,
    // 담긴 위치
    selected,
    codes,
    newCodes,
    addCodes,
    removeCodes,
    toggle,
    setAll,
    // 번호 넣기
    text,
    setText,
    inputRef,
    submitInput,
    // 템플릿
    templates,
    template,
    pickTemplate: setPickedTemplateId,
    // 장수 · 인쇄
    copiesText,
    setCopiesText,
    copiesValid,
    sheets,
    canPrint,
    printBlockedReason,
    isPrinting,
    print,
    // 안내
    notice,
  }
}
