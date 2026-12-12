/* ================================================================
   혼용률 채우기(주문내역) — 조회 · 저장 (2026-12-12)
   - 상품관리(/coupang) [혼용률 채우기] — 라벨 혼용률이 없는 바코드를 중국 주문 내역과 같은 상품의 다른 옵션 값으로 채운다
   - 규칙(값 고르기 · 묶음 · 퍼뜨리기)은 services/compositionFillRules.ts (순수 함수)
   - 저장은 si_item_info.composition (바코드 기준) — **빈칸만** 채운다. 실제 값이 있는 행은 덮지 않고, 행이 없으면 만든다
     (recommendedAgeService.fillRecommendedAges 와 같은 방식 — 저장 순간에도 빈칸일 때만 고친다)
   - 쿠팡 API 는 부르지 않는다. 쿠팡 값(si_coupang_items.composition)은 [상세 받기] 가 이미 저장해 둔 것을 읽기만 한다
   ================================================================ */

import { supabase, getOrderUserId } from './supabase'
import { orderSupabase, isOrderSupabaseConfigured } from './orderSupabase'
import { fetchItemInfosByBarcodes } from './itemInfoService'
import { fetchAllItemIds } from './recommendedAgeService'
import { isRealComposition } from './coupangNotices'
import {
  idOf,
  planCompositionFill,
  productIdOf,
  type CompositionFill,
  type CompositionFillPlan,
  type FillOptionRow,
  type ManualComposition,
  type OrderCompositionRow,
} from './compositionFillRules'

// ── 상수 ──────────────────────────────────────────────────────────
const PAGE_ROWS = 1000        // Supabase 한 요청 최대 행
const IN_CHUNK = 100          // in() 한 번에 보낼 값 수 (URL 길이 보호)
const INSERT_BATCH = 500

/** 상품관리 옵션 — 고시정보 JSON 은 읽지 않는다 (행이 굵어진다) */
const OPTION_COLUMNS = 'option_id, item_id, product_id, barcode, composition, detail_synced_at'
/** 주문 DB 주문 행 — 혼용률 매칭에 필요한 칸만 */
const ORDER_COLUMNS = 'id, barcode, vendor_option_id, composition, created_at'

interface OptionDbRow {
  option_id: string
  item_id: string | null
  product_id: string | null
  barcode: string | null
  composition: string | null
  detail_synced_at: string | null
}

interface OrderDbRow {
  id: string | number
  barcode: string | null
  vendor_option_id: string | number | null
  composition: string | null
  created_at: string | null
}

export interface CompositionFillSaveResult {
  /** 기존 상품정보 행의 빈칸을 채운 수 */
  filled: number
  /** 행이 없어 새로 만든 수 */
  created: number
  /** 그사이 값이 생겨(직접 입력 등) 건너뛴 수 */
  skipped: number
}

/** 진행 문구 콜백 */
export type FillProgress = (message: string) => void

function chunk<T>(arr: readonly T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

// ══════════════════════════════════════════════════════════════════
// 조회 — 상품관리 옵션 (등록상품 ID 묶음으로)
//   계정 전체를 조건으로 한 번에 훑으면 행이 굵어(고시정보 JSON) statement timeout 이 난다 —
//   권장연령 자동 입력과 같이 (user_id, item_id) 인덱스로 상품 묶음씩 읽는다.
//   item_id 가 없는 행은 읽지 않는다 (목록 · 상세 동기화는 항상 item_id 를 채운다)
// ══════════════════════════════════════════════════════════════════

async function fetchFillOptions(userId: string, onProgress?: FillProgress): Promise<FillOptionRow[]> {
  const itemIds = await fetchAllItemIds(userId)
  const rows: FillOptionRow[] = []
  const scopes = chunk(itemIds, IN_CHUNK)
  for (let s = 0; s < scopes.length; s++) {
    onProgress?.(`상품 옵션 읽는 중… ${(s * IN_CHUNK).toLocaleString('ko-KR')} / ${itemIds.length.toLocaleString('ko-KR')} 상품`)
    for (let from = 0; ; from += PAGE_ROWS) {
      const { data, error } = await supabase
        .from('si_coupang_items')
        .select(OPTION_COLUMNS)
        .eq('user_id', userId)
        .in('item_id', scopes[s])
        .order('option_id')
        .range(from, from + PAGE_ROWS - 1)
      if (error) {
        console.error('[compositionFill] 옵션 조회 오류:', error)
        throw error
      }
      for (const r of (data ?? []) as OptionDbRow[]) {
        rows.push({
          optionId: String(r.option_id),
          itemId: r.item_id,
          productId: r.product_id,
          barcode: r.barcode,
          coupangComposition: r.composition,
          detailSyncedAt: r.detail_synced_at,
        })
      }
      if (!data || data.length < PAGE_ROWS) break
    }
  }
  return rows
}

// ══════════════════════════════════════════════════════════════════
// 조회 — 주문 DB 주문 행 (혼용률이 비지 않은 것, 계정 전체)
//   바코드별 in() 조회보다 계정 전체를 한 번 훑는 편이 요청 수가 적다 (hilili 4천 · sulon 2.8만 행)
// ══════════════════════════════════════════════════════════════════

async function fetchOrderCompositions(orderUserId: string, onProgress?: FillProgress): Promise<OrderCompositionRow[]> {
  const rows: OrderCompositionRow[] = []
  for (let from = 0; ; from += PAGE_ROWS) {
    onProgress?.(`주문 내역 읽는 중… ${rows.length.toLocaleString('ko-KR')}행`)
    const { data, error } = await (orderSupabase.from('ft_order_items') as any)
      .select(ORDER_COLUMNS)
      .eq('user_id', orderUserId)
      .not('composition', 'is', null)
      .neq('composition', '')
      .order('id', { ascending: true })
      .range(from, from + PAGE_ROWS - 1)
    if (error) {
      console.error('[compositionFill] 주문 내역 조회 오류:', error)
      throw error
    }
    const page = (data ?? []) as OrderDbRow[]
    for (const r of page) {
      rows.push({
        barcode: r.barcode,
        vendorOptionId: r.vendor_option_id == null ? null : String(r.vendor_option_id),
        composition: r.composition,
        createdAt: r.created_at,
      })
    }
    if (page.length < PAGE_ROWS) break
  }
  return rows
}

// ══════════════════════════════════════════════════════════════════
// 미리 보기 — 계산만 한다 (DB 에 쓰지 않는다)
// ══════════════════════════════════════════════════════════════════

/**
 * 채울 계획을 만든다. 주문 DB 를 쓸 수 없으면 사유를 담은 Error 를 던진다.
 */
export async function loadCompositionFillPlan(userId: string, onProgress?: FillProgress): Promise<CompositionFillPlan> {
  if (!userId) throw new Error('로그인 정보가 없습니다. 다시 로그인해 주세요.')
  // ── 주문 DB 를 먼저 확인 — 쓸 수 없으면 상품을 읽기 전에 멈춘다 ──
  if (!isOrderSupabaseConfigured) throw new Error('주문 DB 가 설정되지 않아 주문 내역을 읽을 수 없습니다. (VITE_ORDER_SUPABASE_URL · VITE_ORDER_SUPABASE_ANON_KEY)')
  const orderUserId = await getOrderUserId()
  if (!orderUserId) throw new Error('이 계정에 연결된 주문 계정(order_user_id)이 없어 주문 내역을 읽을 수 없습니다.')

  const orders = await fetchOrderCompositions(orderUserId, onProgress)
  const options = await fetchFillOptions(userId, onProgress)

  onProgress?.('직접 입력한 혼용률 읽는 중…')
  const barcodes = Array.from(new Set(options.map((o) => (o.barcode ?? '').trim()).filter(Boolean)))
  const infos = await fetchItemInfosByBarcodes(userId, barcodes)
  const manual = new Map<string, ManualComposition>()
  for (const [barcode, info] of infos) {
    manual.set(barcode.trim(), { composition: info.composition, updatedAt: info.updated_at ?? info.created_at ?? null })
  }

  onProgress?.('계산 중…')
  return planCompositionFill(options, manual, orders)
}

// ══════════════════════════════════════════════════════════════════
// 저장 — 빈칸만 (미리 보기와 저장 사이에 생긴 값은 덮지 않는다)
// ══════════════════════════════════════════════════════════════════

export async function saveCompositionFills(
  userId: string,
  fills: readonly CompositionFill[],
  onProgress?: FillProgress,
): Promise<CompositionFillSaveResult> {
  const result: CompositionFillSaveResult = { filled: 0, created: 0, skipped: 0 }
  if (!userId || fills.length === 0) return result

  // ── ① 상품정보의 지금 값을 다시 읽는다 ──
  onProgress?.('상품정보 확인 중…')
  const infos = await fetchItemInfosByBarcodes(userId, fills.map((f) => f.barcode))

  // ── ② 나누기: 빈 행(값별로 묶어 한 번에) · 안내 문구가 든 행(한 행씩, 읽은 글자 그대로일 때만) · 새 행 ──
  const emptyIdsByValue = new Map<string, string[]>()
  const placeholderRows: { id: string; old: string; value: string }[] = []
  const toCreate: { user_id: string; barcode: string; composition: string }[] = []
  for (const f of fills) {
    const info = infos.get(f.barcode)
    if (!info) { toCreate.push({ user_id: userId, barcode: f.barcode, composition: f.composition }); continue }
    if (isRealComposition(info.composition)) { result.skipped++; continue }
    if (info.composition == null || info.composition === '') {
      const ids = emptyIdsByValue.get(f.composition) ?? []
      ids.push(info.id)
      emptyIdsByValue.set(f.composition, ids)
    } else {
      placeholderRows.push({ id: info.id, old: info.composition, value: f.composition })
    }
  }

  const total = fills.length - result.skipped
  let done = 0
  const report = () => onProgress?.(`저장 중… ${done.toLocaleString('ko-KR')} / ${total.toLocaleString('ko-KR')}`)

  // ── ③ 기존 빈 행 — 저장 순간에도 비어 있을 때만 ──
  for (const [value, ids] of emptyIdsByValue) {
    for (const part of chunk(ids, IN_CHUNK)) {
      report()
      const { data, error } = await supabase
        .from('si_item_info')
        .update({ composition: value })
        .eq('user_id', userId)
        .in('id', part)
        .or('composition.is.null,composition.eq.')
        .select('id')
      if (error) {
        console.error('[compositionFill] 저장 오류:', error)
        throw error
      }
      result.filled += data?.length ?? 0
      result.skipped += part.length - (data?.length ?? 0)
      done += part.length
    }
  }

  // ── ④ 안내 문구("상세페이지 참조" 등)가 든 행 — 읽은 글자 그대로일 때만 바꾼다 ──
  for (const row of placeholderRows) {
    report()
    const { data, error } = await supabase
      .from('si_item_info')
      .update({ composition: row.value })
      .eq('user_id', userId)
      .eq('id', row.id)
      .eq('composition', row.old)
      .select('id')
    if (error) {
      console.error('[compositionFill] 저장 오류:', error)
      throw error
    }
    if (data?.length) result.filled++
    else result.skipped++
    done++
  }

  // ── ⑤ 행이 없는 바코드 — 새로 만든다 (그사이 생긴 행은 건드리지 않는다) ──
  for (const batch of chunk(toCreate, INSERT_BATCH)) {
    report()
    const { data, error } = await supabase
      .from('si_item_info')
      .upsert(batch, { onConflict: 'user_id,barcode', ignoreDuplicates: true, defaultToNull: false })
      .select('id')
    if (error) {
      console.error('[compositionFill] 새 행 저장 오류:', error)
      throw error
    }
    result.created += data?.length ?? 0
    result.skipped += batch.length - (data?.length ?? 0)
    done += batch.length
  }

  return result
}

// ══════════════════════════════════════════════════════════════════
// 같은 상품의 다른 옵션에도 — 상품라벨(/label-print) 에서 혼용률 하나를 저장했을 때 (2026-12-12)
//   · 같은 상품 = 등록상품 ID 가 같거나 노출상품 ID(숫자만 — 칸 밀린 행, productIdOf)가 같은 옵션
//     (같은 상품은 같은 혼용률 — [혼용률 채우기(주문내역)] 의 묶음과 같은 판단)
//   · 대상 = 그 옵션들의 바코드 중 혼용률이 없는 것 (쿠팡 값도 직접 입력값도 실제 값이 아님)
//   · 저장은 saveCompositionFills — 저장 순간에도 빈칸일 때만, 행이 없으면 새 행
//   · 돌려주는 값 = 저장 뒤 직접 입력 혼용률이 value 와 같은 바코드 (화면 줄에 싣는 데 쓴다)
// ══════════════════════════════════════════════════════════════════

/** 바코드 1개 → 같은 상품의 바코드 있는 옵션 행 (자기 바코드 포함) */
async function fetchSiblingOptions(userId: string, barcode: string): Promise<{ barcode: string; composition: string | null }[]> {
  const { data: own, error } = await supabase
    .from('si_coupang_items')
    .select('item_id, product_id')
    .eq('user_id', userId)
    .eq('barcode', barcode)
  if (error) throw error

  const itemIds = Array.from(new Set((own ?? []).flatMap((r) => idOf(r.item_id) ?? [])))
  const productIds = Array.from(new Set((own ?? []).flatMap((r) => productIdOf(r.product_id) ?? [])))

  const out: { barcode: string; composition: string | null }[] = []
  const readBy = async (column: 'item_id' | 'product_id', ids: string[]) => {
    for (const part of chunk(ids, IN_CHUNK)) {
      for (let from = 0; ; from += PAGE_ROWS) {
        const { data, error: e } = await supabase
          .from('si_coupang_items')
          .select('option_id, barcode, composition')
          .eq('user_id', userId)
          .in(column, part)
          .not('barcode', 'is', null)
          .order('option_id')
          .range(from, from + PAGE_ROWS - 1)
        if (e) throw e
        for (const r of data ?? []) {
          const code = (r.barcode ?? '').trim()
          if (code) out.push({ barcode: code, composition: r.composition })
        }
        if (!data || data.length < PAGE_ROWS) break
      }
    }
  }
  if (itemIds.length > 0) await readBy('item_id', itemIds)
  if (productIds.length > 0) await readBy('product_id', productIds)
  return out
}

export async function fillSiblingCompositions(userId: string, barcode: string, value: string): Promise<string[]> {
  const code = barcode.trim()
  const composition = value.trim()
  if (!userId || !code || !isRealComposition(composition)) return []

  // ── ① 같은 상품의 바코드 — 쿠팡 값이 실제 값인 바코드는 이미 찍히므로 뺀다 ──
  const options = await fetchSiblingOptions(userId, code)
  const hasCoupang = new Set(options.filter((o) => isRealComposition(o.composition)).map((o) => o.barcode))
  const targets = Array.from(new Set(options.map((o) => o.barcode))).filter((b) => b !== code && !hasCoupang.has(b))
  if (targets.length === 0) return []

  // ── ② 빈칸만 저장 (직접 입력값이 있는 바코드는 saveCompositionFills 가 건너뛴다) ──
  await saveCompositionFills(
    userId,
    targets.map((b) => ({ barcode: b, composition, source: 'group' as const, conflicted: false })),
  )

  // ── ③ 지금 그 값이 들어 있는 바코드만 돌려준다 ──
  const after = await fetchItemInfosByBarcodes(userId, targets)
  return targets.filter((b) => (after.get(b)?.composition ?? '').trim() === composition)
}
