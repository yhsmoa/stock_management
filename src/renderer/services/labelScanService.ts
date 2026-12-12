// ═══════════════════════════════════════════════════════════════════
// 상품라벨 서비스 (/label-print — 물류 › 라벨 출력 › 상품라벨)
//   바코드를 스캔(또는 입력 + Enter)해 목록을 만들고 라벨을 찍는다.
//
//   ── 스캔 값 한 개가 거치는 길 ──
//     ① 이 계정 상품에서 바코드로 찾는다 → 찾으면 라벨 정보까지 채운다
//        (쿠팡 S바코드는 대부분 여기서 끝난다)
//     ①-2 못 찾았고 옵션 ID 처럼 생긴 값(숫자 10~11자리)이면 옵션 ID 로 바코드를 정해 ①과 같은 라벨을 만든다
//        — 그 옵션의 바코드, 없으면 같은 상품 · 같은 옵션명의 바코드 옵션 (lookupOptionIdScan, 규칙 labelOptionIdRules.ts)
//     ② 못 찾았고 S바코드가 아니면 '주문번호'일 수 있다 → [주문번호 변환] 을 기다린다
//     ③ [주문번호 변환] = 주문 DB(ft_order_items)에서 주문번호(product_no) · 품목번호(item_no)로
//        바코드를 찾고, 그 바코드로 ①을 다시 한다
//
//   ── 상품 찾기 (어느 화면에서 찍어도 같은 라벨이 나오도록 사입관리 [라벨] 과 같은 값) ──
//     · 상품관리(si_coupang_items)에 그 바코드가 있으면 그 행 (여러 행이면 옵션 ID 가 가장 작은 행)
//     · 없으면 사입관리(si_rg_items)의 바코드 → 옵션 ID 로 상품관리 행을 찾아 합친다
//       (purchaseLabelService.toSourceItem — 상품관리에 없으면 사입관리 값만)
//     · 둘 다 없으면 '상품 없음' — 이름을 모르는 채로는 찍지 않는다
//
//   ── 출력 조건 ──
//     labelService 의 순서 그대로: toLabelPrintItems → applyLabelInfo → splitPrintableLabelItems
//     (성인 = 혼용률 / 키즈 = 혼용률 + 권장연령)
//
//   목록 규칙(스캔 방식 · 인쇄 순서 · 상태)은 순수 함수 services/labelScanRules.ts,
//   화면 상태 · 동작은 pages/useLabelPrint.ts.
// ═══════════════════════════════════════════════════════════════════

import { supabase } from './supabase'
import { orderSupabase, isOrderSupabaseConfigured } from './orderSupabase'
import { compareIdText } from './stockImportService'
import { toLabelPrintItems, applyLabelInfo, type LabelSourceItem } from './labelService'
import type { LabelPrintItem } from './labelPrintService'
import { idOf, productIdOf } from './compositionFillRules'
import { isOptionIdLike, resolveOptionIdMatch, type OptionIdMatch, type OptionIdRow } from './labelOptionIdRules'
import {
  COUPANG_LABEL_COLUMNS,
  fetchCoupangLabelRows,
  toSourceItem,
  validOptionId,
  type CoupangLabelRow,
  type RgLabelRow,
} from './purchaseLabelService'

// ── 상수 ──────────────────────────────────────────────────────────
const PAGE_SIZE = 1000   // PostgREST 기본 반환 상한 — 조회 루프 단위
/** in() 한 번에 넣는 값 수 (URL 길이 제한) */
const IN_CHUNK = 100
/** 사입관리 행에서 라벨 원천 값에 쓰는 열 (RgLabelRow) + 정렬용 id */
const RG_LABEL_COLUMNS = 'id, barcode, seller_product_name, option_name, vendor_item_id, sale_price'
/** 옵션 ID 스캔 — 한 상품의 옵션 행에서 쓰는 열만 (고시정보 JSON 은 받지 않는다) */
const OPTION_ID_COLUMNS = 'option_id, item_id, product_id, barcode, option_name'

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 주문번호 → 바코드 */
export type OrderBarcodeMatch =
  | { kind: 'found'; barcode: string }
  /** 주문 행에 바코드 대신 옵션 ID 만 있다 (바코드 칸에 옵션 ID 가 적혔거나, 바코드가 비고 vendor_option_id 만 있음)
   *  → 호출하는 쪽이 옵션 ID 스캔과 같은 길(lookupOptionIdScan)로 바코드를 정한다 */
  | { kind: 'optionId'; optionId: string }
  | { kind: 'noBarcode' }
  | { kind: 'ambiguous'; barcodes: string[] }

// ══════════════════════════════════════════════════════════════════
// 조회: 바코드 → 라벨 원천 값 (이 계정 상품)
// ══════════════════════════════════════════════════════════════════

/** 상품관리(si_coupang_items)에서 바코드로 — 한 바코드에 여러 행이면 옵션 ID 가 가장 작은 행 */
async function fetchCoupangRowsByBarcodes(userId: string, barcodes: string[]): Promise<Map<string, CoupangLabelRow>> {
  const best = new Map<string, CoupangLabelRow>()
  for (let i = 0; i < barcodes.length; i += IN_CHUNK) {
    const chunk = barcodes.slice(i, i + IN_CHUNK)
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('si_coupang_items')
        .select(COUPANG_LABEL_COLUMNS)
        .eq('user_id', userId)
        .in('barcode', chunk)
        .order('option_id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1)
      if (error) {
        console.error('[fetchCoupangRowsByBarcodes]', error)
        throw error
      }
      const rows = (data ?? []) as unknown as CoupangLabelRow[]
      for (const row of rows) {
        const barcode = (row.barcode ?? '').trim()
        if (!barcode) continue
        const prev = best.get(barcode)
        if (prev && compareIdText(String(prev.option_id), String(row.option_id)) <= 0) continue
        best.set(barcode, row)
      }
      if (rows.length < PAGE_SIZE) break
    }
  }
  return best
}

/** 사입관리(si_rg_items)에서 바코드로 — 한 바코드에 여러 행이면 id 가 앞선 행 (늘 같은 결과) */
async function fetchRgRowsByBarcodes(userId: string, barcodes: string[]): Promise<Map<string, RgLabelRow>> {
  const first = new Map<string, RgLabelRow>()
  for (let i = 0; i < barcodes.length; i += IN_CHUNK) {
    const chunk = barcodes.slice(i, i + IN_CHUNK)
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('si_rg_items')
        .select(RG_LABEL_COLUMNS)
        .eq('user_id', userId)
        .in('barcode', chunk)
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1)
      if (error) {
        console.error('[fetchRgRowsByBarcodes]', error)
        throw error
      }
      const rows = (data ?? []) as unknown as RgLabelRow[]
      for (const row of rows) {
        const barcode = (row.barcode ?? '').trim()
        if (barcode && !first.has(barcode)) first.set(barcode, row)
      }
      if (rows.length < PAGE_SIZE) break
    }
  }
  return first
}

/**
 * 바코드 → 라벨 원천 값. 이 계정 상품에 없는 바코드는 결과에 없다.
 * 조회에 실패하면 throw — 일부만 받은 결과로 '상품 없음' 이라고 하지 않는다.
 */
export async function fetchLabelSourcesByBarcodes(
  userId: string,
  barcodes: readonly string[],
): Promise<Map<string, LabelSourceItem>> {
  if (!userId) throw new Error('로그인 정보가 없습니다. 다시 로그인해주세요.')
  const unique = Array.from(new Set(barcodes.map((b) => b.trim()).filter(Boolean)))
  const sources = new Map<string, LabelSourceItem>()
  if (unique.length === 0) return sources

  // ── 1) 상품관리에 그 바코드가 있는 행 ──
  const coupangByBarcode = await fetchCoupangRowsByBarcodes(userId, unique)
  for (const [barcode, row] of coupangByBarcode) sources.set(barcode, { ...row, barcode })

  // ── 2) 나머지는 사입관리 바코드 → 옵션 ID 로 상품관리 행 (사입관리 [라벨] 과 같은 변환) ──
  const rest = unique.filter((b) => !sources.has(b))
  if (rest.length === 0) return sources
  const rgByBarcode = await fetchRgRowsByBarcodes(userId, rest)
  if (rgByBarcode.size === 0) return sources
  const optionIds = Array.from(
    new Set(Array.from(rgByBarcode.values(), (rg) => validOptionId(rg.vendor_item_id)).filter(Boolean)),
  )
  const coupangByOptionId = optionIds.length > 0 ? await fetchCoupangLabelRows(userId, optionIds) : new Map<string, CoupangLabelRow>()
  for (const [barcode, rg] of rgByBarcode) {
    const optionId = validOptionId(rg.vendor_item_id)
    sources.set(barcode, toSourceItem({ ...rg, barcode }, optionId ? coupangByOptionId.get(optionId) : undefined))
  }
  return sources
}

/**
 * 바코드 → 인쇄 항목 (1장, 혼용률 · 권장연령까지 실은 값). 이 계정 상품에 없는 바코드는 결과에 없다.
 * 출력 조건(labelItemBlockReason)은 호출하는 쪽이 본다 — 빠진 값이 있어도 항목은 돌려준다(표에 보여 주려고).
 */
export async function buildScanLabelItems(
  userId: string,
  barcodes: readonly string[],
): Promise<Map<string, LabelPrintItem>> {
  const sources = await fetchLabelSourcesByBarcodes(userId, barcodes)
  const byBarcode = new Map<string, LabelPrintItem>()
  for (const [barcode, source] of sources) {
    // 원천 값에 바코드가 있으므로 빠지는 행이 없다 (toLabelPrintItems 는 바코드 없는 행만 뺀다)
    const [item] = toLabelPrintItems([source]).items
    if (item) byBarcode.set(barcode, item)
  }
  if (byBarcode.size > 0) await applyLabelInfo(Array.from(byBarcode.values()), userId)
  return byBarcode
}

// ══════════════════════════════════════════════════════════════════
// 조회: 옵션 ID → 바코드 → 라벨 (바코드로 못 찾은 옵션 ID 처럼 생긴 값)
//   · 그 옵션 행: 상품관리 option_id · 사입관리 vendor_item_id (toSourceItem 의 연결 키) — 둘 다 이 계정만
//   · 그 옵션에 바코드가 없으면 같은 상품의 옵션 행: 등록상품 ID((user_id, item_id) 인덱스) ·
//     노출상품 ID(숫자인 값만 — 칸 밀린 행) 로 읽고, 바코드 있는 행만 받는다
//   · 바코드를 정하면 buildScanLabelItems 로 바코드 스캔과 같은 항목을 만든다
// ══════════════════════════════════════════════════════════════════

type OptionIdDbRow = {
  option_id: string | number
  item_id: string | number | null
  product_id: string | number | null
  barcode: string | null
  option_name: string | null
}

const toOptionIdRow = (r: OptionIdDbRow): OptionIdRow => ({
  optionId: String(r.option_id),
  itemId: r.item_id == null ? null : String(r.item_id),
  productId: r.product_id == null ? null : String(r.product_id),
  barcode: r.barcode,
  optionName: r.option_name,
})

/** 상품관리 옵션 행 — column = value (이 계정, 1000행 루프). withBarcodeOnly 면 바코드 있는 행만 */
async function fetchOptionRowsBy(
  userId: string,
  column: 'option_id' | 'item_id' | 'product_id',
  value: string,
  withBarcodeOnly: boolean,
): Promise<OptionIdRow[]> {
  const out: OptionIdRow[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase
      .from('si_coupang_items')
      .select(OPTION_ID_COLUMNS)
      .eq('user_id', userId)
      .eq(column, value)
    if (withBarcodeOnly) query = query.not('barcode', 'is', null)
    const { data, error } = await query
      .order('option_id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) {
      console.error(`[fetchOptionRowsBy:${column}]`, error)
      throw error
    }
    const rows = (data ?? []) as unknown as OptionIdDbRow[]
    out.push(...rows.map(toOptionIdRow))
    if (rows.length < PAGE_SIZE) break
  }
  return out
}

/** 사입관리에서 옵션 ID 로 — 바코드 있는 행이 우선, 같으면 id 가 앞선 행 (늘 같은 결과). 없으면 undefined */
async function fetchRgByOptionId(
  userId: string,
  optionId: string,
): Promise<{ barcode: string; optionName: string } | undefined> {
  let picked: { barcode: string; optionName: string } | undefined
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('si_rg_items')
      .select('id, barcode, option_name')
      .eq('user_id', userId)
      .eq('vendor_item_id', optionId)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) {
      console.error('[fetchRgByOptionId]', error)
      throw error
    }
    const rows = (data ?? []) as { barcode: string | null; option_name: string | null }[]
    for (const row of rows) {
      const candidate = { barcode: (row.barcode ?? '').trim(), optionName: (row.option_name ?? '').trim() }
      if (!picked || (!picked.barcode && candidate.barcode)) picked = candidate
    }
    if (rows.length < PAGE_SIZE) break
  }
  return picked
}

/**
 * 옵션 ID → 바코드 → 라벨 항목. 옵션 ID 로도 못 찾으면 null.
 * 조회에 실패하면 throw — 일부만 받은 결과로 '바코드 없음' 이라고 하지 않는다.
 * @param optionId isOptionIdLike 를 통과한 값 (바코드로 먼저 찾아 못 찾은 값)
 */
export async function lookupOptionIdScan(
  userId: string,
  optionId: string,
): Promise<{ match: OptionIdMatch; item: LabelPrintItem | undefined } | null> {
  if (!userId) throw new Error('로그인 정보가 없습니다. 다시 로그인해주세요.')
  const id = optionId.trim()

  // ── 1) 그 옵션 행 (상품관리 · 사입관리) ──
  const [optionRows, rgFound] = await Promise.all([
    fetchOptionRowsBy(userId, 'option_id', id, false),
    fetchRgByOptionId(userId, id),
  ])
  const option = optionRows[0]

  // ── 2) 바코드가 없으면 같은 상품의 바코드 있는 옵션 행 ──
  let candidates: OptionIdRow[] = []
  if (option && !(option.barcode ?? '').trim() && !rgFound?.barcode) {
    const itemId = idOf(option.itemId)
    const productId = productIdOf(option.productId)
    const [byItem, byProduct] = await Promise.all([
      itemId ? fetchOptionRowsBy(userId, 'item_id', itemId, true) : Promise.resolve([]),
      productId ? fetchOptionRowsBy(userId, 'product_id', productId, true) : Promise.resolve([]),
    ])
    candidates = [...byItem, ...byProduct]
  }

  const match = resolveOptionIdMatch(id, option, rgFound, candidates)
  if (!match) return null
  if (match.kind !== 'found') return { match, item: undefined }

  // ── 3) 정한 바코드로 바코드 스캔과 같은 항목 ──
  const items = await buildScanLabelItems(userId, [match.barcode])
  return { match, item: items.get(match.barcode) }
}

// ══════════════════════════════════════════════════════════════════
// 조회: 주문번호 → 바코드 (주문 DB ft_order_items)
//   · 주문번호 = product_no (예: BZ-261211-0001), 품목번호 = item_no (예: BZ-261211-0001-A01)
//   · 세트 주문은 한 주문번호에 구성품 행이 여러 개다 — 바코드가 모두 같으면 그 바코드,
//     서로 다르면 정하지 않는다(ambiguous). 그때는 품목번호로 스캔하면 한 행으로 정해진다
// ══════════════════════════════════════════════════════════════════

type OrderItemBarcodeRow = {
  product_no: string | null
  item_no: string | null
  barcode: string | null
  vendor_option_id: string | number | null
}

/** ft_order_items 에서 column 값이 keys 인 행 전부 (계정 격리, 100개씩 · 1000행 루프) */
async function fetchOrderItemsBy(
  column: 'product_no' | 'item_no',
  keys: string[],
  orderUserId: string,
): Promise<OrderItemBarcodeRow[]> {
  const out: OrderItemBarcodeRow[] = []
  for (let i = 0; i < keys.length; i += IN_CHUNK) {
    const chunk = keys.slice(i, i + IN_CHUNK)
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await (orderSupabase.from('ft_order_items') as any)
        .select('product_no, item_no, barcode, vendor_option_id')
        .eq('user_id', orderUserId)
        .in(column, chunk)
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1)
      if (error) {
        console.error(`[fetchOrderItemsBy:${column}]`, error)
        throw error
      }
      const rows = (data ?? []) as OrderItemBarcodeRow[]
      out.push(...rows)
      if (rows.length < PAGE_SIZE) break
    }
  }
  return out
}

/**
 * 주문번호(또는 품목번호) → 바코드. 주문 DB 에 없는 값은 결과에 없다.
 * @param keys orderKeyOf 를 거친 값
 */
export async function fetchOrderBarcodes(
  orderUserId: string,
  keys: readonly string[],
): Promise<Map<string, OrderBarcodeMatch>> {
  if (!isOrderSupabaseConfigured) throw new Error('주문 DB 환경변수가 설정되지 않았습니다.')
  if (!orderUserId) throw new Error('주문 계정(order_user_id)이 없습니다.')
  const unique = Array.from(new Set(keys.filter(Boolean)))
  const result = new Map<string, OrderBarcodeMatch>()
  if (unique.length === 0) return result

  const [byProductNo, byItemNo] = await Promise.all([
    fetchOrderItemsBy('product_no', unique, orderUserId),
    fetchOrderItemsBy('item_no', unique, orderUserId),
  ])

  // ── 키마다 나온 값 모음 ──
  //   · 바코드 칸이 옵션 ID 처럼 생겼으면(숫자 10~11자리) 옵션 ID 로 본다 — 주문 DB 에 바코드 대신 옵션 ID 가 적힌 행이 있다
  //   · 바코드가 비었으면 그 행의 vendor_option_id(옵션 ID)를 쓴다
  //   · 아무 값도 없는 행은 행이 있었다는 것만 남긴다 (→ noBarcode)
  const valuesByKey = new Map<string, { barcodes: Set<string>; optionIds: Set<string> }>()
  const collect = (key: string | null, row: OrderItemBarcodeRow) => {
    if (!key) return
    const entry = valuesByKey.get(key) ?? { barcodes: new Set<string>(), optionIds: new Set<string>() }
    const barcode = (row.barcode ?? '').trim()
    const vendorOptionId = String(row.vendor_option_id ?? '').trim()
    if (barcode && isOptionIdLike(barcode)) entry.optionIds.add(barcode)
    else if (barcode) entry.barcodes.add(barcode)
    else if (isOptionIdLike(vendorOptionId)) entry.optionIds.add(vendorOptionId)
    valuesByKey.set(key, entry)
  }
  for (const row of byProductNo) collect(row.product_no, row)
  for (const row of byItemNo) collect(row.item_no, row)

  // ── 키마다 하나로 정한다 — 바코드와 옵션 ID 가 섞여 둘 이상이면 정하지 않는다(세트 구성품) ──
  for (const key of unique) {
    const entry = valuesByKey.get(key)
    if (!entry) continue
    const total = entry.barcodes.size + entry.optionIds.size
    if (total === 0) result.set(key, { kind: 'noBarcode' })
    else if (total > 1) result.set(key, { kind: 'ambiguous', barcodes: [...entry.barcodes, ...entry.optionIds].sort() })
    else if (entry.barcodes.size === 1) result.set(key, { kind: 'found', barcode: Array.from(entry.barcodes)[0] })
    else result.set(key, { kind: 'optionId', optionId: Array.from(entry.optionIds)[0] })
  }
  return result
}
