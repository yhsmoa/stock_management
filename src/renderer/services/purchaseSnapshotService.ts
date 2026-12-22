/* ================================================================
   사입 학습용 스냅샷 (si_purchase_training_snapshots)
   - [처리] › 주문 › 장바구니 전송 직전에 사입 화면 값을 그대로 남긴다
   - 순서: ① 저장(cart_sent=false) → ② 장바구니 전송 → ③ 성공이면 cart_sent=true / 실패면 삭제
     (usePurchaseManagement.handleConfirmOrderSend)
   - 칼럼 · 규칙의 단일 기준: docs/sql/2026-12-22_si_purchase_training_snapshots.sql
   ================================================================ */

import { supabase } from './supabase'
import type { PeriodSalesAgg } from './periodSalesService'
import { NOT_ITEM_WINNER, type RgItem, type RgItemData } from '../types/purchase'

// ── 상수 ──────────────────────────────────────────────────────────
const TABLE = 'si_purchase_training_snapshots'
const INSERT_BATCH = 500

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 저장하는 행 (id · created_at 은 DB 기본값, cart_id · cart_sent 는 전송 성공 후 기록) */
export interface PurchaseSnapshotRow {
  snapshot_id: string
  user_id: string
  username: string | null
  cart_name: string | null
  cart_sent: boolean
  is_ordered: boolean
  rg_item_id: string | null
  seller_product_id: string | null
  seller_product_item_id: string | null
  vendor_item_id: string | null
  barcode: string | null
  item_status: string | null
  seller_product_name: string | null
  option_name: string | null
  is_item_winner: boolean | null
  sale_price: number | null
  input_qty: number | null
  cart_qty: number | null
  order_qty: number | null
  c_in: number | null
  c_stock: number | null
  warehouse_qty: number | null
  personal_qty: number | null
  period_qty: number | null
  period_seller_qty: number | null
  period_rocket_qty: number | null
  d7: number | null
  d30: number | null
  recommend_qty: number | null
  v1: number | null
  v2: number | null
  v3: number | null
  v4: number | null
  v5: number | null
  v1_date: string | null
  v2_date: string | null
  v3_date: string | null
  v4_date: string | null
  v5_date: string | null
  storage_fee: number | null
  return_qty: number | null
  ship_qty: number | null
  out_qty: number | null
  /** 📌 사입요청 */
  note: string | null
  /** 💌 주문요청 */
  order_note: string | null
  /** 🚀 출고요청 */
  ship_note: string | null
}

/** 이번 전송 정보 */
export interface PurchaseSnapshotMeta {
  snapshotId: string
  userId: string
  username: string | null
  cartName: string | null
}

/** 화면이 셀을 그릴 때 쓰는 자료 (renderCell 과 같은 출처) */
export interface PurchaseSnapshotSources {
  /** 옵션 ID → 재고 SKU 자료 */
  itemDataMap: ReadonlyMap<string, RgItemData>
  /** 바코드 → 창고 재고 */
  warehouseQtyMap: ReadonlyMap<string, number>
  /** 바코드 → 개인주문 출고 예정 */
  personalOrderQtyMap: ReadonlyMap<string, number>
  /** 옵션 ID → 기간판매량 */
  periodSalesMap: ReadonlyMap<string, PeriodSalesAgg>
  /** 등록상품 ID → 날짜 → 조회수 */
  viewsDataMap: ReadonlyMap<string, ReadonlyMap<string, number>>
  /** V1(가장 오래된) ~ V5(가장 최근) 날짜 */
  recentViewDates: readonly string[]
  /** '반품' 열 값 (상품명 + 옵션명 집계). 자료 없음 = undefined */
  returnQtyOf: (item: RgItem) => number | undefined
}

// ══════════════════════════════════════════════════════════════════
// 값 변환 — 자료 없음 = null, 0 = 0
// ══════════════════════════════════════════════════════════════════

/** 유한한 수가 아니면 null */
function toNumberOrNull(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** integer 칼럼용 — 소수는 반올림, 유한한 수가 아니면 null */
function toIntOrNull(v: unknown): number | null {
  const n = toNumberOrNull(v)
  return n === null ? null : Math.round(n)
}

/** 화면의 빨간 점과 같은 판정 — '아이템위너 아님' 이면 false, 자료가 없으면 null */
function itemWinnerOf(data: RgItemData | undefined): boolean | null {
  return data?.item_winner ? data.item_winner !== NOT_ITEM_WINNER : null
}

// ══════════════════════════════════════════════════════════════════
// 행 만들기 (순수 함수)
// ══════════════════════════════════════════════════════════════════

/**
 * 전송 대상 + 그 상품들의 모든 옵션 → 스냅샷 행.
 *   allItems : 화면 필터와 무관한 계정 전체 행
 *   targets  : 이번에 장바구니로 보내는 행 (전송에 쓰는 배열 그대로)
 *   등록상품 ID 가 빈 대상은 상품으로 묶을 수 없으므로 그 행만 남긴다.
 */
export function buildPurchaseSnapshotRows(
  allItems: readonly RgItem[],
  targets: readonly RgItem[],
  sources: PurchaseSnapshotSources,
  meta: PurchaseSnapshotMeta,
): PurchaseSnapshotRow[] {
  const orderedIds = new Set(targets.map((t) => t.id).filter((id): id is string => !!id))
  const productIds = new Set(targets.map((t) => t.seller_product_id).filter(Boolean))
  const isOrdered = (item: RgItem) => !!item.id && orderedIds.has(item.id)

  const [d1, d2, d3, d4, d5] = sources.recentViewDates

  return allItems
    .filter((item) => isOrdered(item) || (!!item.seller_product_id && productIds.has(item.seller_product_id)))
    .map((item): PurchaseSnapshotRow => {
      const data = item.vendor_item_id ? sources.itemDataMap.get(item.vendor_item_id) : undefined
      const period = item.vendor_item_id ? sources.periodSalesMap.get(item.vendor_item_id) : undefined
      const views = sources.viewsDataMap.get(item.seller_product_id)
      const viewOn = (date: string | undefined) => toIntOrNull(date ? views?.get(date) : null)

      return {
        // ── 묶음 · 계정 · 장바구니 ──
        snapshot_id: meta.snapshotId,
        user_id: meta.userId,
        username: meta.username,
        cart_name: meta.cartName,
        cart_sent: false,
        is_ordered: isOrdered(item),

        // ── 행 식별 ──
        rg_item_id: item.id ?? null,
        seller_product_id: item.seller_product_id || null,
        seller_product_item_id: item.seller_product_item_id,
        vendor_item_id: item.vendor_item_id,
        barcode: item.barcode,
        item_status: item.item_status,

        // ── 화면의 열 ──
        seller_product_name: item.seller_product_name,
        option_name: item.option_name,
        is_item_winner: itemWinnerOf(data),
        sale_price: toNumberOrNull(item.sale_price),
        input_qty: toIntOrNull(item.input),
        cart_qty: toIntOrNull(item.cart_qty),
        order_qty: toIntOrNull(item.order_qty),
        c_in: toIntOrNull(data?.pending_inbounds),
        c_stock: toIntOrNull(data?.orderable_qty),
        warehouse_qty: toIntOrNull(item.barcode ? sources.warehouseQtyMap.get(item.barcode) : null),
        personal_qty: toIntOrNull(item.barcode ? sources.personalOrderQtyMap.get(item.barcode) : null),
        period_qty: toIntOrNull(period ? period.seller + period.rocket : null),
        period_seller_qty: toIntOrNull(period?.seller),
        period_rocket_qty: toIntOrNull(period?.rocket),
        d7: toIntOrNull(data?.recent_sales_qty_7d),
        d30: toIntOrNull(data?.recent_sales_qty_30d),
        recommend_qty: toIntOrNull(data?.recommended_inbound_qty),
        v1: viewOn(d1),
        v2: viewOn(d2),
        v3: viewOn(d3),
        v4: viewOn(d4),
        v5: viewOn(d5),
        v1_date: d1 ?? null,
        v2_date: d2 ?? null,
        v3_date: d3 ?? null,
        v4_date: d4 ?? null,
        v5_date: d5 ?? null,
        storage_fee: toNumberOrNull(data?.monthly_storage_fee),
        return_qty: toIntOrNull(sources.returnQtyOf(item)),
        ship_qty: toIntOrNull(item.in_qty),
        out_qty: toIntOrNull(item.out_qty),
        note: item.note,
        order_note: item.order_note ?? null,
        ship_note: item.ship_note ?? null,
      }
    })
}

// ══════════════════════════════════════════════════════════════════
// DB
// ══════════════════════════════════════════════════════════════════

/** 스냅샷 묶음 삭제 — 실패 시 throw */
export async function deletePurchaseSnapshot(snapshotId: string, userId: string): Promise<void> {
  const { error } = await supabase
    .from(TABLE)
    .delete()
    .eq('snapshot_id', snapshotId)
    .eq('user_id', userId)
  if (error) throw new Error(error.message)
}

/** 저장 (500건씩). 중간에 실패하면 이미 넣은 행을 지우고 throw — 반쪽 스냅샷을 남기지 않는다 */
export async function savePurchaseSnapshot(rows: readonly PurchaseSnapshotRow[]): Promise<void> {
  if (rows.length === 0) throw new Error('저장할 행이 없습니다.')

  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    const { error } = await (supabase.from(TABLE) as any).insert(rows.slice(i, i + INSERT_BATCH))
    if (!error) continue

    console.error('[purchaseSnapshotService:insert]', error)
    // 첫 배치도 응답만 못 받고 들어갔을 수 있어 항상 지운다
    try {
      await deletePurchaseSnapshot(rows[0].snapshot_id, rows[0].user_id)
    } catch (cleanupError) {
      // 남아도 cart_sent = false 라 학습에 쓰이지 않는다
      console.error('[purchaseSnapshotService:cleanup]', cleanupError)
    }
    throw new Error(error.message || '스냅샷 저장 오류')
  }
}

/** 장바구니 전송 성공 기록 — 고친 행이 없으면 throw */
export async function markPurchaseSnapshotSent(
  snapshotId: string,
  userId: string,
  cartId: string,
  cartName: string,
): Promise<void> {
  const { error, count } = await (supabase.from(TABLE) as any)
    .update({ cart_sent: true, cart_id: cartId, cart_name: cartName }, { count: 'exact' })
    .eq('snapshot_id', snapshotId)
    .eq('user_id', userId)
  if (error) throw new Error(error.message)
  if (!count) throw new Error('전송 기록을 남길 스냅샷 행을 찾지 못했습니다.')
}
