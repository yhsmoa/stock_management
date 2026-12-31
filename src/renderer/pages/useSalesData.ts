// ═══════════════════════════════════════════════════════════════════
// useSalesData — 판매데이터(/sales-data) 화면 상태 · 조회
//   - 처음: 이 계정이 자료를 받은 기간(coverage)을 읽고, 마지막 받은 날 기준 30일로 연다
//   - 조건(query)이 바뀔 때마다 DB 함수 한 번 — 합계 · 정렬 · 페이지 나누기는 DB 가 한다
//   - 검색어는 Enter · [검색] 을 눌러야 조건에 들어가고, 기간 · 기준 · 판매방식 · 정렬은 바로 들어간다
//   - 줄을 누르면 상세 창(components/sales-data/SalesDetailPanel)의 대상이 된다
//   DB 는 services/salesDataService.ts, 규칙은 services/salesDataRules.ts.
// ═══════════════════════════════════════════════════════════════════

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentUserId } from '../services/coupangProductService'
import { fetchSalesCoverage, fetchSalesList, SALES_PAGE_SIZE } from '../services/salesDataService'
import {
  DEFAULT_RANGE_PRESET_KEY, SALES_RANGE_PRESETS, dayCountBetween, matchingPresetKey, presetRange, rangeProblem,
  type SalesDateRange, type SalesRangePreset,
} from '../services/salesDataRules'
import { buildPageNumbers } from '../utils/pagination'
import type {
  SalesChannelFilter, SalesCoverage, SalesGroup, SalesListResult, SalesQuery, SalesRow, SalesSortKey,
} from '../types/salesData'

// ── 상수 ──────────────────────────────────────────────────────────
const NO_USER_MESSAGE = '사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.'

/** 처음 여는 조건 — 기간만 받은 자료에 맞춰 채운다 */
const INITIAL_QUERY: Omit<SalesQuery, 'from' | 'to'> = {
  group: 'product',
  channel: 'all',
  search: '',
  sort: 'gross_qty',
  sortDir: 'desc',
  page: 1,
}

/** 받은 기간을 읽는 단계 */
export type SalesCoverageState = 'loading' | 'ready' | 'empty' | 'error'

const messageOf = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : '판매데이터를 불러오지 못했습니다.'

export function useSalesData() {
  // ═══════════════════════════════════════════════════════════════
  // 상태
  // ═══════════════════════════════════════════════════════════════
  const [coverage, setCoverage] = useState<SalesCoverage | null>(null)
  const [coverageState, setCoverageState] = useState<SalesCoverageState>('loading')

  /** 마지막으로 조회에 쓴 조건 (받은 기간을 읽기 전에는 null) */
  const [query, setQuery] = useState<SalesQuery | null>(null)
  /** 입력 중인 값 — 기간은 두 날짜가 모두 맞을 때만, 검색어는 [검색] 때만 조건에 들어간다 */
  const [rangeInput, setRangeInput] = useState<SalesDateRange>({ from: '', to: '' })
  const [searchInput, setSearchInput] = useState('')

  const [result, setResult] = useState<SalesListResult | null>(null)
  /** 화면에 보이는 결과(result)를 낸 조건 — 다시 읽는 동안에는 새 조건(query)과 다르다.
   *  결과와 같이 그리는 값(표의 기준 · 정렬 · 순번 · 받지 않은 날 수)은 이 조건으로 계산한다 */
  const [shownQuery, setShownQuery] = useState<SalesQuery | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** 상세 창에 띄운 줄 */
  const [selected, setSelected] = useState<SalesRow | null>(null)

  /** 연달아 조회하면 마지막 요청의 결과만 반영한다 */
  const requestSeq = useRef(0)

  // ═══════════════════════════════════════════════════════════════
  // 받은 기간 → 처음 조건
  // ═══════════════════════════════════════════════════════════════
  const loadCoverage = useCallback(async () => {
    const userId = getCurrentUserId()
    if (!userId) {
      setCoverageState('error')
      setError(NO_USER_MESSAGE)
      return
    }
    setCoverageState('loading')
    setError(null)
    try {
      const found = await fetchSalesCoverage(userId)
      setCoverage(found)
      if (!found) {
        setCoverageState('empty')
        return
      }
      const preset = SALES_RANGE_PRESETS.find(p => p.key === DEFAULT_RANGE_PRESET_KEY) ?? SALES_RANGE_PRESETS[0]
      const range = presetRange(found, preset)
      setRangeInput(range)
      setQuery({ ...INITIAL_QUERY, ...range })
      setCoverageState('ready')
    } catch (err) {
      console.error('판매데이터 받은 기간 조회 실패:', err)
      setCoverageState('error')
      setError(messageOf(err))
    }
  }, [])

  useEffect(() => {
    void loadCoverage()
  }, [loadCoverage])

  // ═══════════════════════════════════════════════════════════════
  // 목록 조회 — 조건이 바뀔 때마다
  // ═══════════════════════════════════════════════════════════════
  const fetchList = useCallback(async (target: SalesQuery) => {
    const userId = getCurrentUserId()
    if (!userId) {
      setError(NO_USER_MESSAGE)
      return
    }
    const seq = ++requestSeq.current
    setIsLoading(true)
    setError(null)
    try {
      const data = await fetchSalesList(userId, target)
      if (seq !== requestSeq.current) return
      setResult(data)
      setShownQuery(target)
    } catch (err) {
      if (seq !== requestSeq.current) return
      console.error('판매데이터 조회 실패:', err)
      setError(messageOf(err))
    } finally {
      if (seq === requestSeq.current) setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (query) void fetchList(query)
  }, [query, fetchList])

  /** 같은 조건으로 다시 읽기 */
  const reload = useCallback(() => {
    if (query) void fetchList(query)
    else void loadCoverage()
  }, [query, fetchList, loadCoverage])

  // ═══════════════════════════════════════════════════════════════
  // 조건 바꾸기 — 페이지를 따로 주지 않으면 1쪽으로, 상세 창은 닫는다
  // ═══════════════════════════════════════════════════════════════
  const applyQuery = useCallback((patch: Partial<SalesQuery>) => {
    setSelected(null)
    setQuery(prev => (prev ? { ...prev, ...patch, page: patch.page ?? 1 } : prev))
  }, [])

  // ── 기간 ──
  const rangeError = useMemo(
    () => (rangeInput.from || rangeInput.to ? rangeProblem(rangeInput) : null),
    [rangeInput],
  )

  /** 날짜 칸 하나를 바꾼다 — 두 날짜가 모두 맞을 때만 조회한다 */
  const setRangeDate = useCallback((key: keyof SalesDateRange, value: string) => {
    const next = { ...rangeInput, [key]: value }
    setRangeInput(next)
    if (rangeProblem(next) == null) applyQuery(next)
  }, [rangeInput, applyQuery])

  const applyPreset = useCallback((preset: SalesRangePreset) => {
    if (!coverage) return
    const range = presetRange(coverage, preset)
    setRangeInput(range)
    applyQuery(range)
  }, [coverage, applyQuery])

  const activePresetKey = useMemo(
    () => (query ? matchingPresetKey(coverage, { from: query.from, to: query.to }) : null),
    [coverage, query],
  )

  // ── 검색어 · 기준 · 판매방식 · 정렬 · 페이지 ──
  const search = useCallback(() => applyQuery({ search: searchInput.trim() }), [applyQuery, searchInput])

  const clearSearch = useCallback(() => {
    setSearchInput('')
    applyQuery({ search: '' })
  }, [applyQuery])

  const setGroup = useCallback((group: SalesGroup) => applyQuery({ group }), [applyQuery])
  const setChannel = useCallback((channel: SalesChannelFilter) => applyQuery({ channel }), [applyQuery])

  /** 같은 열을 다시 누르면 방향만 뒤집고, 다른 열은 큰 값부터 */
  const toggleSort = useCallback((key: SalesSortKey) => {
    if (!query) return
    if (query.sort === key) applyQuery({ sortDir: query.sortDir === 'desc' ? 'asc' : 'desc' })
    else applyQuery({ sort: key, sortDir: 'desc' })
  }, [query, applyQuery])

  const totalPages = Math.max(1, Math.ceil((result?.total ?? 0) / SALES_PAGE_SIZE))
  const currentPage = query?.page ?? 1
  const pageNumbers = useMemo(() => buildPageNumbers(currentPage, totalPages), [currentPage, totalPages])

  const goToPage = useCallback((page: number) => {
    applyQuery({ page: Math.min(Math.max(1, page), totalPages) })
  }, [applyQuery, totalPages])

  // ── 기간 안에서 아직 받지 않은 날 수 (0 이면 전부 받음) ──
  //    결과를 낸 조건의 기간으로 센다 — 새 기간과 옛 결과를 섞으면 읽는 동안 틀린 숫자가 잠깐 보인다
  const missingDays = useMemo(() => {
    if (!shownQuery || !result) return 0
    return Math.max(0, dayCountBetween(shownQuery.from, shownQuery.to) - result.received_days)
  }, [shownQuery, result])

  // ── 상세 창 — 다시 읽는 동안(흐린 옛 목록)에는 열지 않는다 ──
  const openDetail = useCallback((row: SalesRow) => {
    if (!isLoading) setSelected(row)
  }, [isLoading])
  const closeDetail = useCallback(() => setSelected(null), [])

  return {
    // 받은 기간
    coverage, coverageState,
    // 조건
    query, rangeInput, rangeError, searchInput, activePresetKey,
    setRangeDate, applyPreset, setSearchInput, search, clearSearch, setGroup, setChannel, toggleSort,
    // 결과
    result, shownQuery, isLoading, error, missingDays, reload,
    // 페이지
    currentPage, totalPages, pageNumbers, goToPage,
    /** 보이는 목록 첫 줄의 순번 (1부터) */
    firstRowNumber: ((shownQuery?.page ?? 1) - 1) * SALES_PAGE_SIZE + 1,
    // 상세 창
    selected, openDetail, closeDetail,
  }
}
