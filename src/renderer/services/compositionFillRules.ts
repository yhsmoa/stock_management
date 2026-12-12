/* ================================================================
   혼용률 채우기(주문내역) — 규칙 (순수 함수, 2026-12-12)
   - 라벨 혼용률이 없는 바코드(직접 입력값 · 쿠팡 값 모두 없음)를 중국 주문 내역(ft_order_items.composition)과
     같은 상품의 다른 옵션 값으로 채울 계획을 세운다. DB 조회 · 저장은 services/compositionFillService.ts
   - "혼용률 있음" 판정은 coupangNotices.isRealComposition 그대로 (안내 문구 · 빈 값 = 없음)
   - 값은 trim 만 하고 표기는 바꾸지 않는다 ("COTTON 100" / "cotton 100" 은 고른 쪽 글자 그대로)

   ── 한 바코드의 값 ──
     ① 자기 바코드에 바로 맞는 주문 값 — 주문 행의 barcode = 바코드, 또는 vendor_option_id = 그 바코드 옵션의 option_id.
        여럿이면 가장 최근 주문(created_at)의 값
     ② 없으면 같은 상품 묶음의 값 — 등록상품 ID(item_id) · 노출상품 ID(product_id) · 바코드 중 하나라도 같으면 한 묶음.
        묶음 안 출처 = 실제 혼용률(직접 입력값 → 쿠팡 값)이 있는 바코드 · 옵션, ①로 주문 값을 찾은 바코드 · 옵션.
        값이 갈리면 가장 많은 바코드(바코드 없는 옵션은 옵션 1개 = 1표)가 가진 값, 동률이면 가장 최근 값.
        표를 셀 때는 대소문자 · 공백만 다른 값을 같은 값으로 센다(글자는 그 값들 중 가장 최근 것)
     ③ 둘 다 없으면 못 찾음
   ================================================================ */

import { isRealComposition } from './coupangNotices'

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 상품관리 옵션 1행 (si_coupang_items) */
export interface FillOptionRow {
  optionId: string
  itemId: string | null
  productId: string | null
  barcode: string | null
  /** 쿠팡 고시정보 혼용률 ([상세 받기] 가 저장한 값) */
  coupangComposition: string | null
  /** 상세를 받은 시각 — 쿠팡 값의 '최근' 기준 */
  detailSyncedAt: string | null
}

/** 직접 입력 혼용률 (si_item_info, 바코드 기준) */
export interface ManualComposition {
  composition: string | null
  updatedAt: string | null
}

/** 주문 DB 주문 행 (ft_order_items — 혼용률이 있는 행) */
export interface OrderCompositionRow {
  barcode: string | null
  vendorOptionId: string | null
  composition: string | null
  createdAt: string | null
}

/** 채울 바코드 1개 */
export interface CompositionFill {
  barcode: string
  composition: string
  /** order = 자기 바코드의 주문 값 · group = 같은 상품의 다른 옵션에서 퍼뜨림 */
  source: 'order' | 'group'
  /** group 일 때 묶음 안 값이 갈려 많이 · 최근 순으로 골랐는지 */
  conflicted: boolean
}

export interface CompositionFillPlan {
  /** 바코드가 있는 옵션의 바코드 수 */
  barcodes: number
  /** 혼용률 없는 바코드 수 (대상) */
  missing: number
  /** 주문 내역에서 직접 찾은 수 */
  direct: number
  /** 같은 상품에서 퍼뜨린 수 */
  spread: number
  /** 그중 묶음 안 값이 갈렸던 수 */
  spreadConflicted: number
  /** 끝내 못 찾은 수 */
  notFound: number
  /** 저장할 목록 (바코드 순) */
  fills: CompositionFill[]
}

/** 묶음 안의 한 표 — 바코드 하나 또는 바코드 없는 옵션 하나 */
interface Vote {
  value: string
  at: number
}

// ══════════════════════════════════════════════════════════════════
// 작은 도우미
// ══════════════════════════════════════════════════════════════════

/** 빈 값 · 'null' 글자는 없음 (상품라벨 옵션 ID 스캔 — labelOptionIdRules 도 같이 쓴다) */
export function idOf(v: string | null | undefined): string | null {
  const s = (v ?? '').trim()
  return s && s !== 'null' && s !== 'undefined' ? s : null
}

/**
 * 노출상품 ID 로 묶어도 되는 값인지 — 숫자 ID 만.
 * si_coupang_items.product_id 는 예전 엑셀 업로드에서 칸이 밀린 행이 있다(CLAUDE.md 사입관리 절) —
 * 상품명 같은 글자가 들어 있으면 서로 다른 상품이 한 묶음이 되므로 쓰지 않는다.
 * (상품라벨 옵션 ID 스캔의 '같은 상품' 판정 — labelOptionIdRules 도 같이 쓴다)
 */
export function productIdOf(v: string | null | undefined): string | null {
  const s = idOf(v)
  return s && /^\d+$/.test(s) ? s : null
}

/** ISO 시각 → 비교용 숫자 (없거나 읽지 못하면 가장 오래된 것) */
function timeOf(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t
}

/** 실제 혼용률이면 trim 한 값, 아니면 null */
function realValue(v: string | null | undefined): string | null {
  return isRealComposition(v) ? (v ?? '').trim() : null
}

/** 표를 셀 때만 쓰는 키 — 대소문자 · 공백만 다른 값은 같은 값 */
const voteKeyOf = (value: string): string => value.replace(/\s+/g, '').toLowerCase()

// ══════════════════════════════════════════════════════════════════
// 주문 값 고르기 — 키마다 가장 최근 주문의 값
// ══════════════════════════════════════════════════════════════════

/** 더 최근이면 바꾼다 (같은 시각이면 뒤에 온 행 — 조회가 id 오름차순이라 나중에 넣은 행) */
function keepLatest(map: Map<string, Vote>, key: string, vote: Vote): void {
  const prev = map.get(key)
  if (!prev || vote.at >= prev.at) map.set(key, vote)
}

/** 주문 행 → 바코드별 · 옵션 ID별 가장 최근 값 */
export function latestOrderCompositions(orders: readonly OrderCompositionRow[]): {
  byBarcode: Map<string, Vote>
  byOptionId: Map<string, Vote>
} {
  const byBarcode = new Map<string, Vote>()
  const byOptionId = new Map<string, Vote>()
  for (const o of orders) {
    const value = realValue(o.composition)
    if (!value) continue
    const vote: Vote = { value, at: timeOf(o.createdAt) }
    const barcode = idOf(o.barcode)
    const optionId = idOf(o.vendorOptionId)
    if (barcode) keepLatest(byBarcode, barcode, vote)
    if (optionId) keepLatest(byOptionId, optionId, vote)
  }
  return { byBarcode, byOptionId }
}

/** 여러 후보 중 가장 최근 (없으면 null) */
function latestOf(votes: readonly (Vote | undefined)[]): Vote | null {
  let best: Vote | null = null
  for (const v of votes) if (v && (!best || v.at > best.at)) best = v
  return best
}

// ══════════════════════════════════════════════════════════════════
// 상품 묶음 — item_id · product_id · 바코드 중 하나라도 같으면 연결 (union-find)
// ══════════════════════════════════════════════════════════════════

/** 옵션 번호(배열 위치) → 묶음 대표 번호 */
export function groupOptions(options: readonly FillOptionRow[]): number[] {
  const parent = options.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb)
  }
  // 키마다 처음 본 옵션에 잇는다
  const firstByKey = new Map<string, number>()
  const link = (key: string | null, i: number) => {
    if (!key) return
    const first = firstByKey.get(key)
    if (first === undefined) firstByKey.set(key, i)
    else union(first, i)
  }
  options.forEach((o, i) => {
    link(idOf(o.itemId) && `item:${idOf(o.itemId)}`, i)
    link(productIdOf(o.productId) && `product:${productIdOf(o.productId)}`, i)
    link(idOf(o.barcode) && `barcode:${idOf(o.barcode)}`, i)
  })
  return options.map((_, i) => find(i))
}

/**
 * 묶음 값 고르기 — 가장 많은 표, 동률이면 가장 최근, 그래도 같으면 키 글자 순(결과가 매번 같게).
 * 표가 없으면 null.
 */
export function pickGroupValue(votes: readonly Vote[]): { value: string; conflicted: boolean } | null {
  const tally = new Map<string, { count: number; latest: Vote }>()
  for (const v of votes) {
    const key = voteKeyOf(v.value)
    const t = tally.get(key)
    if (!t) tally.set(key, { count: 1, latest: v })
    else {
      t.count++
      if (v.at > t.latest.at) t.latest = v
    }
  }
  let bestKey: string | null = null
  for (const [key, t] of tally) {
    if (bestKey === null) { bestKey = key; continue }
    const b = tally.get(bestKey)!
    if (
      t.count > b.count ||
      (t.count === b.count && t.latest.at > b.latest.at) ||
      (t.count === b.count && t.latest.at === b.latest.at && key < bestKey)
    ) bestKey = key
  }
  if (bestKey === null) return null
  return { value: tally.get(bestKey)!.latest.value, conflicted: tally.size > 1 }
}

// ══════════════════════════════════════════════════════════════════
// 계획
// ══════════════════════════════════════════════════════════════════

/**
 * 채울 계획을 세운다.
 * @param options 계정의 상품관리 옵션 (바코드 없는 옵션도 — 같은 상품의 출처 · 묶음 연결에 쓴다)
 * @param manual  바코드 → 직접 입력 혼용률 (si_item_info. 행이 없는 바코드는 빠져 있어도 된다)
 * @param orders  주문 행 (혼용률 있는 것 — 안내 문구 · 빈 값은 여기서 다시 거른다)
 */
export function planCompositionFill(
  options: readonly FillOptionRow[],
  manual: ReadonlyMap<string, ManualComposition>,
  orders: readonly OrderCompositionRow[],
): CompositionFillPlan {
  const orderLatest = latestOrderCompositions(orders)
  const roots = groupOptions(options)

  // ── ① 바코드마다: 옵션 번호들 · 실제 값 · 주문 값 ──
  const optionIdxByBarcode = new Map<string, number[]>()
  options.forEach((o, i) => {
    const barcode = idOf(o.barcode)
    if (!barcode) return
    const list = optionIdxByBarcode.get(barcode)
    if (list) list.push(i)
    else optionIdxByBarcode.set(barcode, [i])
  })

  /** 실제 혼용률 — 직접 입력값이 우선, 없으면 그 바코드 옵션들의 쿠팡 값 중 가장 최근에 받은 것 */
  const actualOfBarcode = (barcode: string, idxs: readonly number[]): Vote | null => {
    const m = manual.get(barcode)
    const manualValue = realValue(m?.composition)
    if (manualValue) return { value: manualValue, at: timeOf(m?.updatedAt) }
    return latestOf(idxs.map((i) => {
      const value = realValue(options[i].coupangComposition)
      return value ? { value, at: timeOf(options[i].detailSyncedAt) } : undefined
    }))
  }
  /** 자기에게 바로 맞는 주문 값 — 바코드 또는 옵션 ID */
  const orderOf = (barcode: string | null, optionIds: readonly string[]): Vote | null =>
    latestOf([
      barcode ? orderLatest.byBarcode.get(barcode) : undefined,
      ...optionIds.map((id) => orderLatest.byOptionId.get(id)),
    ])

  // ── ② 묶음마다 표 모으기 ──
  const votesByRoot = new Map<number, Vote[]>()
  const addVote = (root: number, vote: Vote) => {
    const list = votesByRoot.get(root)
    if (list) list.push(vote)
    else votesByRoot.set(root, [vote])
  }

  const missing: { barcode: string; root: number; direct: Vote | null }[] = []
  for (const [barcode, idxs] of optionIdxByBarcode) {
    const root = roots[idxs[0]] // 같은 바코드의 옵션은 groupOptions 가 이미 한 묶음으로 이었다
    const actual = actualOfBarcode(barcode, idxs)
    if (actual) { addVote(root, actual); continue }
    const direct = orderOf(barcode, idxs.map((i) => options[i].optionId.trim()))
    if (direct) addVote(root, direct)
    missing.push({ barcode, root, direct })
  }
  // 바코드 없는 옵션 — 쿠팡 값, 없으면 옵션 ID 로 맞는 주문 값 (대상은 아니고 출처만)
  options.forEach((o, i) => {
    if (idOf(o.barcode)) return
    const coupang = realValue(o.coupangComposition)
    const vote = coupang ? { value: coupang, at: timeOf(o.detailSyncedAt) } : orderOf(null, [o.optionId.trim()])
    if (vote) addVote(roots[i], vote)
  })

  // ── ③ 대상 바코드마다 값 정하기 ──
  const plan: CompositionFillPlan = {
    barcodes: optionIdxByBarcode.size,
    missing: missing.length,
    direct: 0,
    spread: 0,
    spreadConflicted: 0,
    notFound: 0,
    fills: [],
  }
  const groupValueCache = new Map<number, ReturnType<typeof pickGroupValue>>()
  for (const m of missing) {
    if (m.direct) {
      plan.fills.push({ barcode: m.barcode, composition: m.direct.value, source: 'order', conflicted: false })
      plan.direct++
      continue
    }
    if (!groupValueCache.has(m.root)) groupValueCache.set(m.root, pickGroupValue(votesByRoot.get(m.root) ?? []))
    const picked = groupValueCache.get(m.root)
    if (!picked) { plan.notFound++; continue }
    plan.fills.push({ barcode: m.barcode, composition: picked.value, source: 'group', conflicted: picked.conflicted })
    plan.spread++
    if (picked.conflicted) plan.spreadConflicted++
  }
  plan.fills.sort((a, b) => (a.barcode < b.barcode ? -1 : a.barcode > b.barcode ? 1 : 0))
  return plan
}
