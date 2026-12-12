// ═══════════════════════════════════════════════════════════════════
// 상품라벨 — 옵션 ID 로 스캔 (2026-12-12) — 순수 함수 (DB 없음)
//   조회는 services/labelScanService.ts(lookupOptionIdScan), 줄 반영은 labelScanRules.applyOptionIdLookup
//
//   ── 왜 ──
//     한 상품에 일반(MP) 옵션과 로켓그로스(RG) 옵션이 따로 있고 옵션 ID 가 다르다.
//     바코드는 RG 옵션 행에만 있다(실측: 바코드 있는 행 = 전부 RG 옵션). 사용자가 가진 옵션 ID 가
//     바코드 없는 쪽(MP)이면, 같은 상품 안에서 옵션명이 같은 바코드 옵션을 찾아 그 바코드로 찍는다.
//
//   ── 길 (바코드로 못 찾은, 옵션 ID 처럼 생긴 값만) ──
//     ① 그 옵션 행(상품관리 si_coupang_items.option_id)에 바코드가 있으면 그 바코드
//     ② 없으면 사입관리(si_rg_items.vendor_item_id — toSourceItem 의 연결 키)의 바코드
//     ③ 둘 다 없으면 같은 상품(등록상품 ID 가 같거나 노출상품 ID(숫자만)가 같은)의 바코드 있는 옵션 중
//        옵션명이 같은 것 (낱말 순서 무관) — 바코드가 하나면 그 바코드, 여럿이면 정하지 않는다
//     어느 경우든 정한 바코드로 바코드 스캔과 같은 라벨(같은 항목)을 만든다 — 어느 화면에서 찍어도 같은 라벨
// ═══════════════════════════════════════════════════════════════════

import { idOf, productIdOf } from './compositionFillRules'
import { compareIdText } from './stockImportService'

// ── 상수 ──────────────────────────────────────────────────────────
/**
 * 옵션 ID 로 보는 값 — 숫자만 10 ~ 11자리.
 *   · 쿠팡 옵션 ID(vendorItemId)는 10 ~ 11자리 숫자다 (예: 91882535398 — purchaseLabelService 의 OPTION_ID_CHUNK 주석과 같은 기준)
 *   · 겹치지 않는 값: 쿠팡 S바코드('S' + 숫자) · 이 화면의 주문번호(BZ-261211-0001 꼴, 영문 · '-' 포함)는 숫자만이 아니고,
 *     숫자만 바코드인 EAN-8(8) · UPC-A(12) · EAN-13(13)과 쿠팡 주문번호(12자리 이상)는 자릿수가 다르다
 *   · 그래도 바코드로 먼저 찾는다 — 이 판별은 바코드로 못 찾은 값에만 쓴다
 */
const OPTION_ID_LIKE = /^\d{10,11}$/

/**
 * 옵션명 낱말 나누기 — 공백 · 쉼표 · 슬래시 · 가운뎃점 · 세로줄 · 괄호.
 * 하이픈은 나누지 않는다("44-55" 같은 범위는 한 낱말). 괄호는 장식으로 보고 지운다("(화이트)" = "화이트").
 */
const OPTION_WORD_SEPARATORS = /[\s,/·|()[\]{}<>]+/
/** 글자나 숫자가 하나도 없는 조각(혼자 떨어진 '-' 등)은 낱말이 아니다 */
const HAS_WORD_CHAR = /[\p{L}\p{N}]/u

// ══════════════════════════════════════════════════════════════════
// 타입
// ══════════════════════════════════════════════════════════════════

/** 옵션 행 (상품관리 si_coupang_items — 옵션 ID 스캔에 필요한 열만) */
export interface OptionIdRow {
  optionId: string
  /** 등록상품 ID */
  itemId: string | null
  /** 노출상품 ID — 칸이 밀린 행이 있어 숫자인 값만 쓴다 */
  productId: string | null
  barcode: string | null
  optionName: string | null
}

/** 옵션 ID 로 바코드를 어떻게 정했는지 — 줄에 보여 준다 (엉뚱한 옵션의 라벨을 찍지 않게) */
export type OptionIdVia =
  /** 그 옵션 행(상품관리 또는 사입관리)의 바코드 */
  | { kind: 'self'; optionId: string; optionName: string }
  /** 같은 상품에서 옵션명이 같은 바코드 옵션의 바코드 */
  | { kind: 'sibling'; optionId: string; optionName: string; siblingOptionId: string; siblingOptionName: string }

/** 옵션 ID → 바코드 결과 */
export type OptionIdMatch =
  | { kind: 'found'; barcode: string; via: OptionIdVia }
  /** 옵션은 찾았지만 바코드가 없고, 같은 상품에 옵션명이 같은 바코드 옵션도 없다 */
  | { kind: 'noBarcode'; optionId: string; optionName: string }
  /** 같은 상품에 옵션명이 같은 바코드 옵션이 여럿인데 바코드가 서로 다르다 — 정하지 않는다 */
  | { kind: 'ambiguous'; optionId: string; optionName: string; barcodes: string[] }

/** 형제 옵션 고르기 결과 */
export type SiblingPick =
  | { kind: 'found'; barcode: string; sibling: OptionIdRow }
  | { kind: 'ambiguous'; barcodes: string[] }
  | { kind: 'none' }

// ══════════════════════════════════════════════════════════════════
// 옵션 ID 판별
// ══════════════════════════════════════════════════════════════════

export const isOptionIdLike = (value: string): boolean => OPTION_ID_LIKE.test(value.trim())

// ══════════════════════════════════════════════════════════════════
// 옵션명 맞추기 — 낱말 순서와 무관하게 낱말이 모두 같으면 같은 옵션
//   "화이트 44-55" = "44-55 화이트" = "화이트, 44-55" = "(화이트) 44-55"
//   "화이트" ≠ "화이트 44-55" (부분 포함은 같은 옵션이 아니다)
//   영문 대소문자 무시("Black L" = "black l"), 전각 글자는 NFKC 로 반각으로 맞춘다
// ══════════════════════════════════════════════════════════════════

/** 옵션명 → 비교용 낱말 목록 (정렬됨, 같은 낱말이 두 번이면 두 번) */
export function optionNameWords(name: string | null | undefined): string[] {
  return (name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .split(OPTION_WORD_SEPARATORS)
    .filter((w) => HAS_WORD_CHAR.test(w))
    .sort()
}

/** 비교 키 ('' = 낱말 없음 — 어떤 옵션과도 같지 않다) */
export const optionNameKey = (name: string | null | undefined): string => optionNameWords(name).join(' ')

export function isSameOptionName(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = optionNameKey(a)
  return ka !== '' && ka === optionNameKey(b)
}

// ══════════════════════════════════════════════════════════════════
// 형제 옵션 고르기
// ══════════════════════════════════════════════════════════════════

/** 같은 상품인지 — 등록상품 ID 가 같거나 노출상품 ID(숫자만)가 같다 */
export function isSameProduct(a: OptionIdRow, b: OptionIdRow): boolean {
  const itemA = idOf(a.itemId)
  if (itemA && itemA === idOf(b.itemId)) return true
  const productA = productIdOf(a.productId)
  return productA !== null && productA === productIdOf(b.productId)
}

/**
 * 바코드 없는 옵션(target)의 형제 중 바코드가 있고 옵션명이 같은 것.
 * - 바코드가 하나로 정해지면 found (그 바코드의 형제가 여럿이면 옵션 ID 가 가장 작은 것을 보여 준다)
 * - 서로 다른 바코드가 둘 이상이면 ambiguous, 없으면 none
 * @param candidates 같은 계정의 옵션 행 (같은 상품이 아닌 행 · target 자신이 섞여 있어도 된다)
 */
export function pickSiblingBarcode(target: OptionIdRow, candidates: readonly OptionIdRow[]): SiblingPick {
  const byBarcode = new Map<string, OptionIdRow>()
  for (const row of candidates) {
    if (row.optionId === target.optionId) continue
    const barcode = (row.barcode ?? '').trim()
    if (!barcode) continue
    if (!isSameProduct(target, row) || !isSameOptionName(target.optionName, row.optionName)) continue
    const prev = byBarcode.get(barcode)
    if (!prev || compareIdText(row.optionId, prev.optionId) < 0) byBarcode.set(barcode, row)
  }
  if (byBarcode.size === 0) return { kind: 'none' }
  if (byBarcode.size > 1) return { kind: 'ambiguous', barcodes: Array.from(byBarcode.keys()).sort() }
  const [[barcode, sibling]] = Array.from(byBarcode)
  return { kind: 'found', barcode, sibling }
}

// ══════════════════════════════════════════════════════════════════
// 옵션 ID → 바코드 (조회한 행으로 판정)
// ══════════════════════════════════════════════════════════════════

/**
 * @param optionId    스캔한 옵션 ID
 * @param option      상품관리의 그 옵션 행 (없으면 undefined)
 * @param rgFound     사입관리에서 그 옵션 ID 로 찾은 행의 바코드('' = 없음) · 옵션명 (행이 없으면 undefined)
 * @param candidates  같은 상품의 옵션 행 (option 이 있고 바코드가 없을 때만 본다)
 *
 * 사입관리 행만 있고 바코드가 없으면 형제를 찾지 않고 noBarcode — 형제 찾기는 상품관리 행(등록상품 · 노출상품 ID)으로만 한다
 * @returns null = 옵션 ID 로도 못 찾음 (호출하는 쪽이 예전 길 — 주문번호 대기 — 로 넘긴다)
 */
export function resolveOptionIdMatch(
  optionId: string,
  option: OptionIdRow | undefined,
  rgFound: { barcode: string; optionName: string } | undefined,
  candidates: readonly OptionIdRow[],
): OptionIdMatch | null {
  const optionName = (option?.optionName ?? rgFound?.optionName ?? '').trim()
  // ── ① · ② 그 옵션 자신의 바코드 ──
  const ownBarcode = (option?.barcode ?? '').trim() || (rgFound?.barcode ?? '').trim()
  if (ownBarcode) return { kind: 'found', barcode: ownBarcode, via: { kind: 'self', optionId, optionName } }
  if (!option) return rgFound ? { kind: 'noBarcode', optionId, optionName } : null

  // ── ③ 같은 상품 · 같은 옵션명의 바코드 옵션 ──
  const pick = pickSiblingBarcode(option, candidates)
  if (pick.kind === 'found') {
    return {
      kind: 'found',
      barcode: pick.barcode,
      via: {
        kind: 'sibling',
        optionId,
        optionName,
        siblingOptionId: pick.sibling.optionId,
        siblingOptionName: (pick.sibling.optionName ?? '').trim(),
      },
    }
  }
  if (pick.kind === 'ambiguous') return { kind: 'ambiguous', optionId, optionName, barcodes: pick.barcodes }
  return { kind: 'noBarcode', optionId, optionName }
}

/** 줄에 보여 줄 짧은 설명 · 풀이 */
export function describeOptionIdVia(via: OptionIdVia, barcode: string): { text: string; title: string } {
  if (via.kind === 'self') {
    return {
      text: '옵션 ID → 그 옵션의 바코드',
      title: `옵션 ID ${via.optionId}${via.optionName ? ` (${via.optionName})` : ''} 의 바코드 ${barcode}`,
    }
  }
  return {
    text: `옵션 ID → 같은 상품 '${via.siblingOptionName}' 의 바코드`,
    title:
      `옵션 ID ${via.optionId}${via.optionName ? ` (${via.optionName})` : ''} 에는 바코드가 없어, ` +
      `같은 상품에서 옵션명이 같은 옵션 '${via.siblingOptionName}'(옵션 ID ${via.siblingOptionId}) 의 바코드 ${barcode} 로 찾았습니다`,
  }
}
