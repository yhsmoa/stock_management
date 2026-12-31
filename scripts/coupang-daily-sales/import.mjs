/* ================================================================
   날짜별로 정리된 '상품별 판매' 엑셀을 DB 에 넣는다
   - 표 · 함수: docs/sql/2026-12-30_si_coupang_sales_daily.sql
   - 하루 = DB 함수 한 번(si_coupang_sales_day_import). 전부 들어가거나 하나도 안 들어간다.
   - 넣기 전에 날짜마다 확인한다 (하나라도 어긋나면 그 날짜는 넣지 않는다):
       ① 엑셀 모든 행의 합 = '기간별 판매' 의 그날 값 (6칸)
       ② 행마다 판매량 = 총 판매수 − 취소, 매출 = 총 매출 − 취소 금액 (salesExcel.mjs)
       ③ 담지 않는 행(판매 · 취소 없음)에는 판매 값이 없다
   - **한 달이 지난 날짜만 넣는다** (2026-12-30 운영자 결정). 최근 날짜는 방문자 · 조회가
     늦게 확정되고 값이 더 바뀔 수 있어서다. 기준일 = 오늘(한국 날짜)에서 한 달 전.
   - 이미 넣은 날짜는 건너뛴다. 다시 받은 값으로 바꾸려면 --force.
   - 끝나면 등록상품명을 채운다 (si_coupang_sales_fill_seller_names — 엑셀의 '상품명' 은 노출상품명이라
     상품관리 · 사입관리의 등록상품명을 등록상품 ID 로 가져와 옵션 표에 적어 둔다. 판매데이터 화면이 읽는다).
     넣은 날짜가 없어도 돈다 — 그사이 상품관리에서 바뀐 이름을 반영하려고 다시 돌릴 수 있다.

   쓰는 법:
     node scripts/coupang-daily-sales/import.mjs <계정> [--from 2025-12-01] [--to 2026-11-30] [--force] [--dry-run]

   DB 연결: 프로젝트 .env 의 SUPABASE_URL(없으면 VITE_SUPABASE_URL) · SUPABASE_SECRET_KEY
   (서버가 쓰는 값과 같다 — 표는 비밀 키로만 닿는다).
   ================================================================ */

import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { PROJECT_ROOT, accountDirs, listSummaryDays, rawFileOf } from './paths.mjs'
import {
  readOptionSalesFile, hasSalesActivity, assertInactiveRowsAreEmpty, diffTotals,
} from './salesExcel.mjs'

const PAGE_SIZE = 1000 // PostgREST 한 번에 1000행

// ── 인자 ──────────────────────────────────────────────────────────
const args = process.argv.slice(2)
const username = args.find((a) => !a.startsWith('--'))
const optionOf = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const from = optionOf('--from')
const to = optionOf('--to')
const force = args.includes('--force')
const dryRun = args.includes('--dry-run')
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s)
if (!username || (from && !isDate(from)) || (to && !isDate(to))) {
  console.error('쓰는 법: node scripts/coupang-daily-sales/import.mjs <계정> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--force] [--dry-run]')
  process.exit(1)
}

// ── 한 달 전 (한국 날짜) ───────────────────────────────────────────
/** 오늘(한국)에서 달력으로 한 달 전. 그 달에 같은 날이 없으면 말일 (3/31 → 2/28) */
function oneMonthAgoKst(now = new Date()) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(now).split('-').map(Number)
  const py = m === 1 ? y - 1 : y
  const pm = m === 1 ? 12 : m - 1
  const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate()
  return `${py}-${String(pm).padStart(2, '0')}-${String(Math.min(d, lastDay)).padStart(2, '0')}`
}
const cutoff = oneMonthAgoKst()

// ── DB ────────────────────────────────────────────────────────────
process.loadEnvFile(path.join(PROJECT_ROOT, '.env'))
const dbUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
const dbKey = process.env.SUPABASE_SECRET_KEY
if (!dbUrl || !dbKey) {
  console.error('.env 에 SUPABASE_URL · SUPABASE_SECRET_KEY 가 없습니다')
  process.exit(1)
}
const db = createClient(dbUrl, dbKey, { auth: { persistSession: false, autoRefreshToken: false } })

async function findUserId() {
  const { data, error } = await db.from('si_users').select('id').eq('username', username)
  if (error) throw new Error(`계정 조회 실패: ${error.message}`)
  if (data.length !== 1) throw new Error(`계정 '${username}' 이 ${data.length}개입니다`)
  return data[0].id
}

async function fetchImportedDates(userId) {
  const dates = new Set()
  for (let fromRow = 0; ; fromRow += PAGE_SIZE) {
    const { data, error } = await db.from('si_coupang_sales_days')
      .select('sale_date').eq('user_id', userId)
      .order('sale_date').range(fromRow, fromRow + PAGE_SIZE - 1)
    if (error) throw new Error(`받은 날짜 조회 실패: ${error.message}`)
    data.forEach((r) => dates.add(r.sale_date))
    if (data.length < PAGE_SIZE) return dates
  }
}

// ── 하루치 만들기 ──────────────────────────────────────────────────
function buildDayPayload(file, summaryDay) {
  const { rows, totals } = readOptionSalesFile(file)
  const diff = diffTotals(totals, summaryDay)
  if (diff.length) throw new Error(`'기간별 판매' 합계와 다릅니다 — ${diff.join(', ')}`)
  assertInactiveRowsAreEmpty(rows)

  const stored = rows.filter(hasSalesActivity)
  return {
    day: {
      visitors: totals.visitors,
      view_count: totals.viewCount,
      cart_count: totals.cartCount,
      order_count: totals.orderCount,
      net_qty: totals.netQty,
      net_revenue: totals.netRevenue,
      gross_qty: totals.grossQty,
      cancel_qty: totals.cancelQty,
      instant_cancel_qty: totals.instantCancelQty,
      gross_revenue: totals.grossRevenue,
      cancel_amount: totals.cancelAmount,
      file_rows: rows.length,
      stored_rows: stored.length,
      downloaded_at: fs.statSync(file).mtime.toISOString(),
    },
    rows: stored.map((r) => ({
      option_id: r.optionId,
      seller_product_id: r.sellerProductId,
      channel: r.channel,
      item_name: r.itemName,
      option_name: r.optionName,
      category: r.category,
      gross_qty: r.grossQty,
      cancel_qty: r.cancelQty,
      instant_cancel_qty: r.instantCancelQty,
      net_qty: r.netQty,
      gross_revenue: r.grossRevenue,
      cancel_amount: r.cancelAmount,
      net_revenue: r.netRevenue,
      order_count: r.orderCount,
      visitors: r.visitors,
      view_count: r.viewCount,
      cart_count: r.cartCount,
      item_winner_rate: r.itemWinnerRate,
    })),
  }
}

// ── 실행 ──────────────────────────────────────────────────────────
const dirs = accountDirs(username)
const summary = listSummaryDays(dirs)
const userId = await findUserId()
const imported = await fetchImportedDates(userId)

const rawDates = fs.readdirSync(dirs.raw)
  .filter((n) => /^\d{4}-\d{2}-\d{2}\.xlsx$/.test(n)).map((n) => n.slice(0, 10)).sort()
  .filter((d) => (!from || d >= from) && (!to || d <= to))

const result = { done: 0, rows: 0, skippedImported: 0, tooRecent: [], problems: [] }
for (const date of rawDates) {
  if (date > cutoff) { result.tooRecent.push(date); continue }
  if (imported.has(date) && !force) { result.skippedImported += 1; continue }
  try {
    const summaryDay = summary.get(date)
    if (!summaryDay) throw new Error(`'기간별 판매' 에 이 날짜가 없습니다`)
    const payload = buildDayPayload(rawFileOf(dirs, date), summaryDay)
    if (!dryRun) {
      const { data, error } = await db.rpc('si_coupang_sales_day_import', {
        p_user_id: userId, p_sale_date: date, p_day: payload.day, p_rows: payload.rows,
      })
      if (error) throw new Error(`DB: ${error.message}`)
      if (data !== payload.rows.length) throw new Error(`DB 가 담았다는 행 수가 다릅니다 (${data} · ${payload.rows.length})`)
    }
    result.done += 1
    result.rows += payload.rows.length
  } catch (err) {
    result.problems.push(`${date}: ${err.message}`)
  }
}

// ── 등록상품명 채우기 (docs/sql/2026-12-31_si_coupang_sales_search.sql ⓪) ──
//   실패해도 넣은 판매 값은 그대로다 — 화면이 노출상품명으로 대신 보여 줄 뿐이라 문제로만 알린다
if (!dryRun) {
  const { data, error } = await db.rpc('si_coupang_sales_fill_seller_names', { p_user_id: userId })
  if (error) result.problems.push(`등록상품명 채우기 실패: ${error.message}`)
  else console.log(`등록상품명 채움 ${data}개 옵션`)
}

console.log(`${dryRun ? '[확인만] ' : ''}넣음 ${result.done}일 · ${result.rows}행 / 이미 있음 ${result.skippedImported}일 / 기준일(${cutoff}) 뒤라 미룸 ${result.tooRecent.length}일`)
if (result.problems.length) {
  console.log(`문제 ${result.problems.length}:`)
  for (const p of result.problems) console.log(`  - ${p}`)
  process.exitCode = 2
}
