/* ================================================================
   쿠팡 윙 › 판매분석 엑셀 읽기 (순수 함수 — 파일 · DB 를 만지지 않는다)
   - '상품별 판매' 엑셀: 하루 × 옵션 1행. **엑셀 안에 날짜가 없다** — 날짜는
     '기간별 판매' 엑셀(날짜별 계정 합계)과 합계를 맞춰서 정한다 (fingerprintOf).
   - 쿠팡은 모든 칸을 글자로 준다. 숫자가 아닌 칸이 하나라도 있으면 그 파일은
     쓰지 않는다 (틀린 값을 저장하지 않는다).
   - 화면의 '판매량' · '매출' · '주문' 은 취소를 뺀 값이다. 실제로 팔린 수량은
     '총 판매수', 취소는 '총 취소된 상품수'(엑셀에는 음수) — 둘 다 담는다.
   ================================================================ */

import XLSX from 'xlsx'

// ── 머리글 (쿠팡 양식 그대로 — 하나라도 다르면 읽지 않는다) ─────────
export const OPTION_HEADERS = [
  '옵션 ID', '옵션명', '상품명', '등록상품ID', '카테고리', '판매방식',
  '매출(원)', '주문', '판매량', '방문자', '조회', '장바구니', '구매전환율',
  '아이템위너 비율(%)', '총 매출(원)', '총 판매수', '총 취소 금액(원)',
  '총 취소된 상품수', '즉시 취소된 상품수',
]
export const SUMMARY_HEADERS = [
  '날짜', '방문자', '조회', '장바구니', '주문', '구매전환율', '판매량', '매출(원)',
]

/** 엑셀 '판매방식' → DB channel (si_coupang_items.channel 과 같은 값) */
const CHANNEL_BY_LABEL = { 로켓그로스: 'RG', 판매자배송: 'MP' }

// ── 셀 읽기 ───────────────────────────────────────────────────────
const text = (v) => (v == null ? '' : String(v).trim())

/** 정수 칸 — 쉼표만 허용. 빈칸 · 소수 · 글자는 오류 */
function intCell(v, label, rowNo) {
  const s = text(v).replace(/,/g, '')
  if (!/^-?\d+$/.test(s)) throw new Error(`${rowNo}행 '${label}' 이 정수가 아닙니다: "${text(v)}"`)
  const n = Number(s)
  if (!Number.isSafeInteger(n)) throw new Error(`${rowNo}행 '${label}' 값이 너무 큽니다: "${s}"`)
  return n
}

/** 아이템위너 비율 — 0~100, 소수 첫째 자리까지 (쿠팡이 60.2999999… 꼴로 준다) */
function rateCell(v, label, rowNo) {
  const n = Number(text(v))
  if (text(v) === '' || !Number.isFinite(n)) throw new Error(`${rowNo}행 '${label}' 이 숫자가 아닙니다: "${text(v)}"`)
  const rounded = Math.round(n * 10) / 10
  if (Math.abs(rounded - n) > 1e-6) throw new Error(`${rowNo}행 '${label}' 이 소수 첫째 자리를 넘습니다: "${text(v)}"`)
  if (rounded < 0 || rounded > 100) throw new Error(`${rowNo}행 '${label}' 이 0~100 을 벗어납니다: ${rounded}`)
  return rounded
}

function idCell(v, label, rowNo) {
  const s = text(v)
  if (!/^\d+$/.test(s)) throw new Error(`${rowNo}행 '${label}' 이 숫자 ID 가 아닙니다: "${s}"`)
  return s
}

function readSheetRows(filePath, headers, what) {
  const wb = XLSX.readFile(filePath, { raw: true })
  if (wb.SheetNames.length !== 1) throw new Error(`${what}: 시트가 ${wb.SheetNames.length}개입니다 (1개여야 함)`)
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null })
  const head = (rows[0] ?? []).map(text)
  if (head.length !== headers.length || headers.some((h, i) => head[i] !== h)) {
    throw new Error(`${what}: 머리글이 쿠팡 양식과 다릅니다 → ${JSON.stringify(head)}`)
  }
  return rows.slice(1)
}

// ── '상품별 판매' (하루 × 옵션) ────────────────────────────────────
/**
 * @returns {{ rows: OptionRow[], totals: DayTotals }}
 *   rows   = 엑셀의 모든 옵션 행 (값이 전부 0 인 행 포함)
 *   totals = 모든 행의 합 — '기간별 판매' 의 그날 줄과 같아야 한다
 */
export function readOptionSalesFile(filePath) {
  const data = readSheetRows(filePath, OPTION_HEADERS, '상품별 판매')
  const rows = []
  const seen = new Set()
  data.forEach((r, i) => {
    const rowNo = i + 2
    if (r.every((c) => text(c) === '')) return // 완전히 빈 줄
    const optionId = idCell(r[0], '옵션 ID', rowNo)
    if (seen.has(optionId)) throw new Error(`${rowNo}행 옵션 ID 가 파일 안에서 겹칩니다: ${optionId}`)
    seen.add(optionId)
    const channel = CHANNEL_BY_LABEL[text(r[5])]
    if (!channel) throw new Error(`${rowNo}행 '판매방식' 을 모릅니다: "${text(r[5])}"`)

    const row = {
      optionId,
      optionName: text(r[1]),
      itemName: text(r[2]),
      sellerProductId: idCell(r[3], '등록상품ID', rowNo),
      category: text(r[4]),
      channel,
      netRevenue: intCell(r[6], '매출(원)', rowNo),
      orderCount: intCell(r[7], '주문', rowNo),
      netQty: intCell(r[8], '판매량', rowNo),
      visitors: intCell(r[9], '방문자', rowNo),
      viewCount: intCell(r[10], '조회', rowNo),
      cartCount: intCell(r[11], '장바구니', rowNo),
      itemWinnerRate: rateCell(r[13], '아이템위너 비율(%)', rowNo),
      grossRevenue: intCell(r[14], '총 매출(원)', rowNo),
      grossQty: intCell(r[15], '총 판매수', rowNo),
      // 쿠팡은 취소를 음수로 준다 → 양수(크기)로 바꿔 담는다
      cancelAmount: -intCell(r[16], '총 취소 금액(원)', rowNo),
      cancelQty: -intCell(r[17], '총 취소된 상품수', rowNo),
      instantCancelQty: -intCell(r[18], '즉시 취소된 상품수', rowNo),
    }
    checkOptionRow(row, rowNo)
    rows.push(row)
  })
  if (rows.length === 0) throw new Error('상품별 판매: 옵션 행이 없습니다')
  return { rows, totals: totalsOf(rows) }
}

/** 한 행 안에서 지켜져야 하는 관계 — 어긋나면 그 파일을 쓰지 않는다 */
function checkOptionRow(row, rowNo) {
  const fail = (msg) => { throw new Error(`${rowNo}행(옵션 ${row.optionId}) ${msg}`) }
  for (const k of ['visitors', 'viewCount', 'cartCount', 'grossQty', 'grossRevenue', 'cancelQty', 'cancelAmount', 'instantCancelQty']) {
    if (row[k] < 0) fail(`${k} 가 음수입니다 (${row[k]})`)
  }
  if (row.instantCancelQty > row.cancelQty) fail(`즉시 취소(${row.instantCancelQty})가 총 취소(${row.cancelQty})보다 많습니다`)
  if (row.netQty !== row.grossQty - row.cancelQty) fail(`판매량 ≠ 총 판매수 − 취소 (${row.netQty} · ${row.grossQty} · ${row.cancelQty})`)
  if (row.netRevenue !== row.grossRevenue - row.cancelAmount) fail(`매출 ≠ 총 매출 − 취소 금액 (${row.netRevenue} · ${row.grossRevenue} · ${row.cancelAmount})`)
}

/** 판매 · 취소가 있는 행 — DB 에 담는 행 */
export const hasSalesActivity = (row) => row.grossQty !== 0 || row.cancelQty !== 0

/**
 * 담지 않는 행(판매 · 취소 없음)에 판매 값이 남아 있으면 안 된다.
 * 있으면 '판매 · 취소가 있는 행만 담는다' 는 규칙이 값을 잃는 것이므로 멈춘다.
 */
export function assertInactiveRowsAreEmpty(rows) {
  for (const r of rows) {
    if (hasSalesActivity(r)) continue
    if (r.netQty !== 0 || r.netRevenue !== 0 || r.orderCount !== 0 || r.grossRevenue !== 0 || r.cancelAmount !== 0 || r.instantCancelQty !== 0) {
      throw new Error(`옵션 ${r.optionId}: 판매 · 취소 수량이 0 인데 다른 판매 값이 있습니다 ${JSON.stringify(r)}`)
    }
  }
}

export function totalsOf(rows) {
  const t = {
    visitors: 0, viewCount: 0, cartCount: 0, orderCount: 0, netQty: 0, netRevenue: 0,
    grossQty: 0, cancelQty: 0, instantCancelQty: 0, grossRevenue: 0, cancelAmount: 0,
  }
  for (const r of rows) for (const k of Object.keys(t)) t[k] += r[k]
  return t
}

// ── '기간별 판매' (날짜별 계정 합계) ────────────────────────────────
/** @returns {Map<string, SummaryDay>} 날짜(YYYY-MM-DD) → 합계 */
export function readDailySummaryFile(filePath) {
  const data = readSheetRows(filePath, SUMMARY_HEADERS, '기간별 판매')
  const byDate = new Map()
  data.forEach((r, i) => {
    const rowNo = i + 2
    const date = text(r[0])
    if (date === '') return // 맨 아래 합계 줄
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`기간별 판매 ${rowNo}행 날짜 모양이 다릅니다: "${date}"`)
    if (byDate.has(date)) throw new Error(`기간별 판매: 날짜가 겹칩니다 ${date}`)
    byDate.set(date, {
      date,
      visitors: intCell(r[1], '방문자', rowNo),
      viewCount: intCell(r[2], '조회', rowNo),
      cartCount: intCell(r[3], '장바구니', rowNo),
      orderCount: intCell(r[4], '주문', rowNo),
      netQty: intCell(r[6], '판매량', rowNo),
      netRevenue: intCell(r[7], '매출(원)', rowNo),
    })
  })
  return byDate
}

// ── 합계 지문 — 파일이 어느 날짜 것인지 정하는 열쇠 ─────────────────
const FINGERPRINT_KEYS = ['visitors', 'viewCount', 'cartCount', 'orderCount', 'netQty', 'netRevenue']
export const fingerprintOf = (t) => FINGERPRINT_KEYS.map((k) => t[k]).join('|')

/** 두 합계가 지문 6칸 모두 같은가 — 다르면 다른 칸 이름을 돌려준다 */
export function diffTotals(a, b) {
  return FINGERPRINT_KEYS.filter((k) => a[k] !== b[k]).map((k) => `${k} ${a[k]} ≠ ${b[k]}`)
}
