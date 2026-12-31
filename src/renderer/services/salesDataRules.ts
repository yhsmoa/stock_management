// ═══════════════════════════════════════════════════════════════════
// salesDataRules — 판매데이터(/sales-data) 규칙 (순수 함수)
//   날짜 계산 · 기간 빠른 선택 · 날짜별 값 묶기(일 · 주 · 월) · 표시 값.
//   DB 는 services/salesDataService.ts 가 읽는다 — 여기서는 받은 값만 다룬다.
// ═══════════════════════════════════════════════════════════════════

import type {
  SalesBucket, SalesBucketUnit, SalesCoverage, SalesDayPoint, SalesMetrics, SalesRow,
} from '../types/salesData'

// ══════════════════════════════════════════════════════════════════
// 날짜 ('yyyy-MM-dd' 글자 — 시간대와 무관하게 UTC 로만 계산)
// ══════════════════════════════════════════════════════════════════

const DAY_MS = 24 * 60 * 60 * 1000
const toUtcMs = (date: string): number => Date.parse(`${date}T00:00:00Z`)
const toDateString = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** 달력에 있는 'yyyy-MM-dd' 인지 (2026-02-30 같은 값은 아님) */
export function isDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = toUtcMs(value)
  return !Number.isNaN(ms) && toDateString(ms) === value
}

/** n 일 뒤 (음수면 앞) */
export const shiftDate = (date: string, days: number): string => toDateString(toUtcMs(date) + days * DAY_MS)

/** from ~ to 의 날 수 (양 끝 포함) */
export const dayCountBetween = (from: string, to: string): number =>
  Math.round((toUtcMs(to) - toUtcMs(from)) / DAY_MS) + 1

/** 그 날짜가 든 주의 월요일 */
function weekStartOf(date: string): string {
  const weekday = new Date(toUtcMs(date)).getUTCDay()   // 0 = 일요일
  return shiftDate(date, -((weekday + 6) % 7))
}

// ══════════════════════════════════════════════════════════════════
// 기간 빠른 선택 — 오늘이 아니라 **마지막으로 받은 날** 기준
//   (자료는 한 달이 지난 날짜만 넣으므로 오늘 기준 '최근 7일' 은 늘 비어 있다)
// ══════════════════════════════════════════════════════════════════

export interface SalesRangePreset {
  key: string
  label: string
  /** 마지막 받은 날부터 거슬러 올라갈 날 수 — null 이면 받은 기간 전체 */
  days: number | null
}

export const SALES_RANGE_PRESETS: SalesRangePreset[] = [
  { key: '7d',  label: '7일',  days: 7 },
  { key: '30d', label: '30일', days: 30 },
  { key: '90d', label: '90일', days: 90 },
  { key: 'all', label: '전체', days: null },
]

/** 처음 열었을 때의 기간 */
export const DEFAULT_RANGE_PRESET_KEY = '30d'

export interface SalesDateRange {
  from: string
  to: string
}

export function presetRange(coverage: SalesCoverage, preset: SalesRangePreset): SalesDateRange {
  if (preset.days == null) return { from: coverage.firstDate, to: coverage.lastDate }
  const from = shiftDate(coverage.lastDate, -(preset.days - 1))
  return { from: from < coverage.firstDate ? coverage.firstDate : from, to: coverage.lastDate }
}

/** 지금 기간과 똑같은 빠른 선택 (없으면 null — 직접 고른 기간) */
export function matchingPresetKey(coverage: SalesCoverage | null, range: SalesDateRange): string | null {
  if (!coverage) return null
  const hit = SALES_RANGE_PRESETS.find(preset => {
    const r = presetRange(coverage, preset)
    return r.from === range.from && r.to === range.to
  })
  return hit?.key ?? null
}

/** 기간이 조회할 수 있는 값인지 — 문제가 있으면 안내 문구, 없으면 null */
export function rangeProblem(range: SalesDateRange): string | null {
  if (!isDateString(range.from) || !isDateString(range.to)) return '기간의 날짜를 확인해 주세요.'
  if (range.from > range.to) return '시작일이 종료일보다 늦습니다.'
  return null
}

// ══════════════════════════════════════════════════════════════════
// 날짜별 값 묶기 (일 · 주 · 월)
// ══════════════════════════════════════════════════════════════════

/** 막대를 이 개수까지만 그린다 — 넘는 단위는 고를 수 없다 (막대가 1px 아래로 가늘어진다) */
export const MAX_CHART_BARS = 100

const METRIC_KEYS: (keyof SalesMetrics)[] = [
  'gross_qty', 'cancel_qty', 'net_qty', 'gross_revenue', 'net_revenue', 'visitors', 'view_count', 'cart_count',
]

const bucketKeyOf = (date: string, unit: SalesBucketUnit): string =>
  unit === 'day' ? date : unit === 'week' ? weekStartOf(date) : date.slice(0, 7)

/** 날짜순으로 들어온 값을 단위별로 더한다 (받지 않은 날은 애초에 목록에 없다) */
export function bucketSeries(points: SalesDayPoint[], unit: SalesBucketUnit): SalesBucket[] {
  const buckets: SalesBucket[] = []
  let currentKey: string | null = null
  for (const point of points) {
    const key = bucketKeyOf(point.date, unit)
    if (key !== currentKey) {
      currentKey = key
      buckets.push({
        start: point.date, end: point.date, days: 0,
        gross_qty: 0, cancel_qty: 0, net_qty: 0, gross_revenue: 0, net_revenue: 0,
        visitors: 0, view_count: 0, cart_count: 0,
      })
    }
    const bucket = buckets[buckets.length - 1]
    bucket.end = point.date
    bucket.days += 1
    for (const metric of METRIC_KEYS) bucket[metric] += point[metric]
  }
  return buckets
}

export const BUCKET_UNITS: { unit: SalesBucketUnit; label: string }[] = [
  { unit: 'day',   label: '일' },
  { unit: 'week',  label: '주' },
  { unit: 'month', label: '월' },
]

/** 그 단위로 묶었을 때 막대 수가 한도 안인지 */
export const isUnitAllowed = (points: SalesDayPoint[], unit: SalesBucketUnit): boolean =>
  bucketSeries(points, unit).length <= MAX_CHART_BARS

/** 처음 보여 줄 단위 — 막대가 60개 안쪽이 되는 가장 잘게 나눈 단위 */
export function defaultBucketUnit(points: SalesDayPoint[]): SalesBucketUnit {
  const READABLE_BARS = 62
  for (const { unit } of BUCKET_UNITS) {
    if (bucketSeries(points, unit).length <= READABLE_BARS) return unit
  }
  return 'month'
}

/** 묶음의 이름 — 일 '11-30' · 주 '11-24 ~ 11-30' · 월 '2026-11' */
export function bucketLabel(bucket: SalesBucket, unit: SalesBucketUnit): string {
  if (unit === 'month') return bucket.start.slice(0, 7)
  if (unit === 'day' || bucket.start === bucket.end) return bucket.start.slice(5)
  return `${bucket.start.slice(5)} ~ ${bucket.end.slice(5)}`
}

/** 날짜별 값의 합 */
export function sumSeries(points: SalesDayPoint[]): SalesMetrics {
  const total: SalesMetrics = {
    gross_qty: 0, cancel_qty: 0, net_qty: 0, gross_revenue: 0, net_revenue: 0,
    visitors: 0, view_count: 0, cart_count: 0,
  }
  for (const point of points) for (const metric of METRIC_KEYS) total[metric] += point[metric]
  return total
}

// ══════════════════════════════════════════════════════════════════
// 표시 값
// ══════════════════════════════════════════════════════════════════

/** 취소율(%) = 취소 ÷ 총 판매수. 팔린 것이 없으면 null (취소만 있는 날 — 나눌 수 없다) */
export const cancelRateOf = (grossQty: number, cancelQty: number): number | null =>
  grossQty > 0 ? (cancelQty / grossQty) * 100 : null

export const formatCancelRate = (grossQty: number, cancelQty: number): string => {
  const rate = cancelRateOf(grossQty, cancelQty)
  return rate == null ? '-' : `${rate.toFixed(1)}%`
}

export const formatNumber = (value: number): string => value.toLocaleString('ko-KR')

/** 화면에 보여 줄 상품명 — 등록상품명, 없으면 노출상품명 */
export const productNameOf = (row: Pick<SalesRow, 'item_name' | 'seller_product_name'>): string =>
  row.seller_product_name || row.item_name

/**
 * 옵션 부분만 — 엑셀 '옵션명' 은 "노출상품명, 옵션1, 옵션2" 꼴이라 앞의 노출상품명을 뗀다.
 * 그 꼴이 아니면 그대로 돌려준다.
 */
export function optionLabelOf(row: Pick<SalesRow, 'item_name' | 'option_name'>): string {
  const full = row.option_name ?? ''
  const prefix = `${row.item_name}, `
  return full.startsWith(prefix) ? full.slice(prefix.length) : full
}

export const CHANNEL_LABELS: Record<SalesRow['channel'], string> = {
  RG: '로켓그로스',
  MP: '판매자배송',
  BOTH: '로켓 + 판매자',
}

/** 쿠팡 상품 페이지 주소 (노출상품 ID 기준) — 옵션 ID 를 붙이면 그 옵션이 골라진 채로 열린다 */
export const coupangProductUrl = (exposedProductId: string, optionId?: string | null): string =>
  `https://www.coupang.com/vp/products/${encodeURIComponent(exposedProductId)}`
  + (optionId ? `?vendorItemId=${encodeURIComponent(optionId)}` : '')

// ══════════════════════════════════════════════════════════════════
// 옵션별 판매 — 판매방식별로 묶기 (상세 창)
// ══════════════════════════════════════════════════════════════════

/** 한 판매방식의 옵션들 + 그 합 */
export interface SalesOptionGroup {
  channel: SalesRow['channel']
  rows: SalesRow[]
  totals: Pick<SalesMetrics, 'gross_qty' | 'cancel_qty' | 'net_qty' | 'net_revenue'>
}

/** 묶음을 놓는 순서 — 로켓그로스가 먼저 */
const OPTION_GROUP_ORDER: SalesRow['channel'][] = ['RG', 'MP', 'BOTH']

/**
 * 옵션 줄을 판매방식별로 묶고, 묶음 안에서는 옵션 이름 순으로 놓는다.
 * 두 묶음이 같은 비교 함수를 쓰므로 같은 옵션이 같은 자리에 온다 (로켓 1 · 2 → 판매자 1 · 2).
 * 비교 함수는 화면이 넘긴다 (상품관리의 옵션 순서 — 색상끼리 · S → M → L).
 */
export function groupOptionsByChannel(
  rows: SalesRow[],
  compareLabels: (a: string, b: string) => number,
): SalesOptionGroup[] {
  return OPTION_GROUP_ORDER.flatMap(channel => {
    const members = rows
      .filter(row => row.channel === channel)
      .sort((a, b) => compareLabels(optionLabelOf(a), optionLabelOf(b)) || a.key.localeCompare(b.key))
    if (members.length === 0) return []
    const totals = { gross_qty: 0, cancel_qty: 0, net_qty: 0, net_revenue: 0 }
    for (const row of members) {
      totals.gross_qty += row.gross_qty
      totals.cancel_qty += row.cancel_qty
      totals.net_qty += row.net_qty
      totals.net_revenue += row.net_revenue
    }
    return [{ channel, rows: members, totals }]
  })
}
