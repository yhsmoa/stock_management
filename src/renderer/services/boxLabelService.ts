// ═══════════════════════════════════════════════════════════════════
// 박스라벨 (/label-box — 물류 › 라벨 출력 › 박스라벨) — 조회 · 인쇄
//   위치 글자 + 그 값 그대로의 바코드를 [라벨 설정] 의 '박스 라벨' 템플릿으로 바로 인쇄한다.
//     템플릿(label_type = 'box') → 값(location) → 명령(TSPL/ZPL) → QZ Tray
//   - 위치 목록은 재고(si_stocks)에 적힌 위치다 — 따로 등록하는 표가 없다
//   - 템플릿의 바코드 · QR 이 찍지 못하는 위치(한글 · 라벨 밖으로 넘침)가 하나라도 있으면
//     한 장도 찍지 않는다 — 읽히지 않는 라벨이 박스에 붙는 일을 막는다
//   - 인쇄 기록(label_print_logs)은 남기지 않는다 — 상품 라벨의 기록 표라 위치를 담을 칸이 없다
//   바인딩 필드는 utils/label/labelTypes.ts 의 BOX_FIELDS 와 같아야 한다 (location).
//   위치 값 규칙(입력 풀기 · 묶기)은 services/boxLabelCodes.ts.
// ═══════════════════════════════════════════════════════════════════

import { supabase } from './supabase'
import { fetchLabelTemplates, fetchLabelUser, type LabelUser } from './labelTemplateService'
import { pickTemplate } from './labelPrintService'
import { buildLabelBatch } from '../utils/label/labelJob'
import { elementWarning, preloadTemplateAssets } from '../utils/label/labelRender'
import { getLocalPrinter } from '../utils/label/localPrinterMap'
import { printRaw, QZ_NOT_RUNNING } from '../utils/label/qzTray'
import {
  accountFieldsToLabelData,
  type LabelData,
  type LabelTemplate,
  type LabelType,
} from '../utils/label/labelTypes'

// ── 상수 ──────────────────────────────────────────────────────────
export const BOX_LABEL_TYPE: LabelType = 'box'

const PAGE_SIZE = 1000   // PostgREST 기본 반환 상한 — 조회 루프 단위

/** 못 찍는 위치를 안내에 몇 개까지 적을지 */
const UNPRINTABLE_SHOWN = 5

// ── 타입 ──────────────────────────────────────────────────────────

/** 재고에 있는 위치 하나 — 그 위치의 재고 줄 수 · 수량 합 */
export interface BoxLocationSummary {
  location: string
  rows: number
  qty: number
}

/** 박스라벨 화면이 처음에 읽는 것 */
export interface BoxLabelContext {
  locations: BoxLocationSummary[]
  /** 이 계정이 쓸 수 있는 박스 라벨 템플릿 (내 것 + 공용, 만든 순) */
  templates: LabelTemplate[]
  /** 처음 고를 템플릿 — 내 기본 → 공용 기본 → 내 첫째 → 공용 첫째 (없으면 null) */
  defaultTemplateId: string | null
  /** 계정 정보 필드(acc_*) 바인딩용 */
  account: LabelUser | null
}

// ══════════════════════════════════════════════════════════════════
// 조회
// ══════════════════════════════════════════════════════════════════

/** 이 계정 재고에 적힌 위치 전체 (빈 위치 제외 · 실패 시 throw) */
export async function fetchStockLocations(userId: string): Promise<BoxLocationSummary[]> {
  const byLocation = new Map<string, BoxLocationSummary>()
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('si_stocks')
      .select('location, qty')
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    const rows = (data ?? []) as { location: string | null; qty: number | null }[]
    for (const row of rows) {
      const location = (row.location ?? '').trim()
      if (!location) continue
      const found = byLocation.get(location)
      if (found) {
        found.rows += 1
        found.qty += row.qty ?? 0
      } else {
        byLocation.set(location, { location, rows: 1, qty: row.qty ?? 0 })
      }
    }
    if (rows.length < PAGE_SIZE) break
  }
  return Array.from(byLocation.values())
}

/** 화면 진입 · [새로고침] — 위치 · 템플릿 · 계정을 함께 읽는다 (하나라도 실패하면 throw) */
export async function loadBoxLabelContext(userId: string): Promise<BoxLabelContext> {
  const [locations, allTemplates, account] = await Promise.all([
    fetchStockLocations(userId),
    fetchLabelTemplates(userId),
    fetchLabelUser(userId),
  ])
  const templates = allTemplates.filter(tpl => tpl.label_type === BOX_LABEL_TYPE)
  return {
    locations,
    templates,
    // 박스 라벨은 성인/키즈가 없다 → 대상으로 거르지 않는다
    defaultTemplateId: pickTemplate(templates, userId, BOX_LABEL_TYPE)?.id ?? null,
    account,
  }
}

// ══════════════════════════════════════════════════════════════════
// 인쇄
// ══════════════════════════════════════════════════════════════════

const toBoxLabelData = (location: string, account: LabelUser | null): LabelData => ({
  location,
  ...accountFieldsToLabelData(account),
})

/** 템플릿의 바코드 · QR 이 찍지 못하는 위치 (글자 규격 · 라벨 밖으로 넘침) */
export function unprintableLocations(template: LabelTemplate, codes: readonly string[]): string[] {
  const scanElements = template.layout.filter(el => !el.hidden && (el.type === 'barcode' || el.type === 'qr'))
  if (scanElements.length === 0) return []
  return codes.filter(code => {
    const data = toBoxLabelData(code, null)
    return scanElements.some(el => elementWarning(el, template, data) !== null)
  })
}

/**
 * 박스라벨을 인쇄한다 — 위치마다 copies 장, 넘겨받은 순서대로. 인쇄한 장수를 돌려준다.
 *   인쇄하지 못하면 화면에 그대로 보여 줄 문구로 throw 한다
 *   (못 찍는 위치 · 프린터 미지정 · QZ Tray 미실행 — 어느 경우든 한 장도 찍지 않는다).
 */
export async function printBoxLabels(params: {
  template: LabelTemplate
  codes: readonly string[]
  copies: number
  account: LabelUser | null
}): Promise<number> {
  const { template, codes, copies, account } = params
  if (codes.length === 0) return 0

  // ── 1) 프린터 — 이 PC 에서 이 템플릿을 어떤 프린터로 ──
  const printer = getLocalPrinter(template.id)
  if (!printer) {
    throw new Error(`"${template.name}" 템플릿에 이 PC 의 프린터가 지정되지 않았습니다.\n오른쪽 [이 PC 프린터] 에서 프린터를 골라주세요.`)
  }

  // ── 2) 위치 검사 — 글꼴 · 이미지를 먼저 읽어야 크기를 잴 수 있다 ──
  await preloadTemplateAssets(template)
  const bad = unprintableLocations(template, codes)
  if (bad.length > 0) {
    const shown = bad.slice(0, UNPRINTABLE_SHOWN).join(', ')
    const more = bad.length > UNPRINTABLE_SHOWN ? ` 외 ${bad.length - UNPRINTABLE_SHOWN}개` : ''
    throw new Error(
      `"${template.name}" 템플릿으로 바코드를 찍을 수 없는 위치가 있습니다: ${shown}${more}\n` +
      '바코드는 한글을 찍지 못합니다. 위치가 너무 길면 [라벨 설정] 에서 바코드의 좁은 바 두께를 줄여 주세요.',
    )
  }

  // ── 3) 명령 생성 + QZ 인쇄 ──
  const bytes = buildLabelBatch(template, codes.map(code => ({ data: toBoxLabelData(code, account), copies })))
  try {
    await printRaw(printer, bytes)
  } catch (error) {
    console.error('박스라벨 인쇄 오류:', error)
    throw new Error(error instanceof Error && error.message ? `${QZ_NOT_RUNNING}\n\n(${error.message})` : QZ_NOT_RUNNING)
  }
  return codes.length * copies
}
