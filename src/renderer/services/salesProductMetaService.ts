// ═══════════════════════════════════════════════════════════════════
// salesProductMetaService — 판매데이터 상세 창에 붙이는 상품 정보
//   판매 자료(si_coupang_sales_*)에는 이미지 · 노출상품 ID · 별점이 없다 → 등록상품 ID 로
//   상품관리 · 사입관리에서 찾아 온다. 상품 하나만 읽는다 (상세 창을 열 때 한 번).
//     ① 상품관리 si_coupang_items — (계정, 등록상품 ID) 인덱스로 그 상품의 옵션 행
//     ② 거기 없으면 사입관리 si_rg_items (상품관리를 받지 않은 계정)
//     ③ 별점은 rk_coupang_info — 상품 랭킹과 같은 길 (노출상품 ID 가 겹치는 상품만 있다)
//   못 찾은 값은 null 이다 — 화면은 그 부분만 비운다.
// ═══════════════════════════════════════════════════════════════════

import { supabase } from './supabase'
import { productIdOf } from './compositionFillRules'
import { fetchRatingsByExposedProduct, type ProductRating } from './productRankingService'

// ── 상수 ──────────────────────────────────────────────────────────
/** PostgREST 한 번에 1000행 */
const BATCH_SIZE = 1000

export interface SalesProductMeta {
  /** 상품 대표 이미지 (옵션 ID 순으로 첫 이미지) */
  imageUrl: string | null
  /** 옵션 ID → 그 옵션의 이미지 */
  imageByOption: Map<string, string>
  /** 노출상품 ID — 쿠팡 상품 페이지 주소에 쓴다. 옵션마다 다르면 가장 많은 값 */
  exposedProductId: string | null
  /** 옵션 ID → 그 옵션의 노출상품 ID */
  exposedByOption: Map<string, string>
  rating: ProductRating | null
}

/** 옵션 행 하나에서 쓰는 값 (두 표의 칸 이름을 맞춘 것) */
interface OptionMetaRow {
  optionId: string | null
  exposedProductId: string | null
  imageUrl: string | null
}

// ══════════════════════════════════════════════════════════════════
// 옵션 행 읽기
// ══════════════════════════════════════════════════════════════════

/** 상품관리 — 그 등록상품의 옵션 행 (옵션 ID 순) */
async function fetchFromCoupangItems(userId: string, sellerProductId: string): Promise<OptionMetaRow[]> {
  const rows: OptionMetaRow[] = []
  for (let from = 0; ; from += BATCH_SIZE) {
    const { data, error } = await supabase
      .from('si_coupang_items')
      .select('option_id, product_id, img_url')
      .eq('user_id', userId)
      .eq('item_id', sellerProductId)
      .order('option_id')
      .range(from, from + BATCH_SIZE - 1)
    if (error) throw error
    for (const row of data ?? []) {
      rows.push({
        optionId: row.option_id ? String(row.option_id) : null,
        exposedProductId: productIdOf(row.product_id),   // 칸이 밀린 행은 숫자가 아니다 → 버린다
        imageUrl: row.img_url || null,
      })
    }
    if (!data || data.length < BATCH_SIZE) break
  }
  return rows
}

/** 사입관리 — 그 등록상품의 옵션 행 (id 순) */
async function fetchFromRgItems(userId: string, sellerProductId: string): Promise<OptionMetaRow[]> {
  const rows: OptionMetaRow[] = []
  for (let from = 0; ; from += BATCH_SIZE) {
    const { data, error } = await supabase
      .from('si_rg_items')
      .select('id, vendor_item_id, product_id, img_url')
      .eq('user_id', userId)
      .eq('seller_product_id', sellerProductId)
      .order('id')
      .range(from, from + BATCH_SIZE - 1)
    if (error) throw error
    for (const row of data ?? []) {
      rows.push({
        optionId: productIdOf(row.vendor_item_id),   // 승인 전 옵션은 ID 가 없다
        exposedProductId: productIdOf(row.product_id),
        imageUrl: row.img_url || null,
      })
    }
    if (!data || data.length < BATCH_SIZE) break
  }
  return rows
}

/** 가장 많이 나온 값 (같으면 먼저 나온 값) */
function mostCommon(values: string[]): string | null {
  const counts = new Map<string, number>()
  let best: string | null = null
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1
    counts.set(value, count)
    if (best == null || count > (counts.get(best) ?? 0)) best = value
  }
  return best
}

// ══════════════════════════════════════════════════════════════════
// 상품 하나의 이미지 · 노출상품 ID · 별점
// ══════════════════════════════════════════════════════════════════

export async function fetchSalesProductMeta(userId: string, sellerProductId: string): Promise<SalesProductMeta> {
  let rows = await fetchFromCoupangItems(userId, sellerProductId)
  if (rows.length === 0) rows = await fetchFromRgItems(userId, sellerProductId)

  const imageByOption = new Map<string, string>()
  const exposedByOption = new Map<string, string>()
  const exposedIds: string[] = []
  let imageUrl: string | null = null
  for (const row of rows) {
    if (row.imageUrl) {
      imageUrl ??= row.imageUrl
      if (row.optionId) imageByOption.set(row.optionId, row.imageUrl)
    }
    if (row.exposedProductId) {
      exposedIds.push(row.exposedProductId)
      if (row.optionId) exposedByOption.set(row.optionId, row.exposedProductId)
    }
  }

  // 별점을 못 읽어도 이미지 · 링크는 보여 준다
  let rating: ProductRating | null = null
  const uniqueExposedIds = [...new Set(exposedIds)]
  if (uniqueExposedIds.length > 0) {
    try {
      const ratings = await fetchRatingsByExposedProduct(uniqueExposedIds)
      for (const found of ratings.values()) {
        if (!rating || found.reviewCount > rating.reviewCount) rating = found
      }
    } catch (err) {
      console.error('[판매데이터] 별점 조회 실패:', err)
    }
  }

  return { imageUrl, imageByOption, exposedProductId: mostCommon(exposedIds), exposedByOption, rating }
}
