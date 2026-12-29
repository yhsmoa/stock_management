/* ================================================================
   바코드 매칭 서비스 — 화면 쪽
   - 개인주문(일반상품) → 로켓그로스(si_rg_items) 바코드 자동 매칭
   - 6단계 규칙 · 조회 · 저장의 본체는 src/shared/barcodeMatchingCore.ts (서버 자동 주문과 같이 쓴다).
     이 파일은 그 본체에 화면의 DB 연결을 넘긴다.
   ================================================================ */

import { supabase } from './supabase'
import type { RgItem } from '../types/purchase'
import { fetchRgItemsWithBarcodeWith, saveBarcodesWith } from '../../shared/barcodeMatchingCore'

// ── 본체의 규칙 · 타입을 그대로 내보낸다 ──────────────────────────────
export {
  barcodeLinkTargets,
  buildRgMatchIndex,
  findRgItem,
  matchBarcodes,
} from '../../shared/barcodeMatchingCore'
export type {
  BarcodeMatchResult,
  RgMatchIndex,
  RgMatchTarget,
} from '../../shared/barcodeMatchingCore'

// ══════════════════════════════════════════════════════════════════
// 데이터 조회 · 저장 — 본체에 화면의 DB 연결을 넘긴다
// ══════════════════════════════════════════════════════════════════

/** si_rg_items 조회 (barcode NOT NULL, 해당 사용자, 페이지네이션) */
export async function fetchRgItemsWithBarcode(userId: string): Promise<RgItem[]> {
  return fetchRgItemsWithBarcodeWith(supabase, userId)
}

/** 매칭 결과를 DB에 저장 (50건 병렬 배치) */
export async function saveBarcodes(
  matches: Map<string, string>,
  userId: string,
): Promise<{ updated: number; errors: string[] }> {
  return saveBarcodesWith(supabase, matches, userId)
}
