/* ================================================================
   받은 '상품별 판매' 엑셀을 날짜별로 정리한다
   - 쿠팡 엑셀에는 날짜가 없고 파일 이름도 매번 같다. 그래서 파일의 합계를
     '기간별 판매' 엑셀(날짜별 계정 합계)과 맞춰 날짜를 정한다 — 합계 6칸이
     모두 같은 날짜가 **딱 하나**일 때만 그 날짜로 옮긴다.
   - 옮기는 곳: data/coupang_sales_daily/<계정>/raw/<날짜>.xlsx
     (쿠팡은 지난 자료를 지우므로 원본 엑셀을 그대로 보관한다)
   - 맞는 날짜가 없거나 여러 개면 옮기지 않고 알린다. 이미 받은 날짜의 파일이
     또 들어오면 내용이 같을 때만 버리고, 다르면 멈춘다.

   쓰는 법:
     node scripts/coupang-daily-sales/collect.mjs <계정> [받은 폴더]
     node scripts/coupang-daily-sales/collect.mjs immong
   ================================================================ */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { accountDirs, listSummaryDays, DOWNLOAD_FILE_PATTERN } from './paths.mjs'
import { readOptionSalesFile, fingerprintOf } from './salesExcel.mjs'

const [username, downloadsArg] = process.argv.slice(2)
if (!username) {
  console.error('쓰는 법: node scripts/coupang-daily-sales/collect.mjs <계정> [받은 폴더]')
  process.exit(1)
}
const downloadsDir = downloadsArg ?? path.join(os.homedir(), 'Downloads')
const dirs = accountDirs(username)

// ── 날짜별 합계 (기간별 판매) ──────────────────────────────────────
const summary = listSummaryDays(dirs)
const datesByFingerprint = new Map()
for (const day of summary.values()) {
  const key = fingerprintOf(day)
  datesByFingerprint.set(key, [...(datesByFingerprint.get(key) ?? []), day.date])
}

// ── 받은 폴더의 파일을 하나씩 ──────────────────────────────────────
const files = fs.readdirSync(downloadsDir)
  .filter((name) => DOWNLOAD_FILE_PATTERN.test(name))
  .map((name) => path.join(downloadsDir, name))
  .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)

const moved = []
const problems = []
for (const file of files) {
  const name = path.basename(file)
  try {
    const { totals } = readOptionSalesFile(file)
    const dates = datesByFingerprint.get(fingerprintOf(totals)) ?? []
    if (dates.length !== 1) {
      problems.push(`${name}: 합계가 맞는 날짜가 ${dates.length}개 (${dates.join(', ') || '없음'}) — 합계 ${fingerprintOf(totals)}`)
      continue
    }
    const target = path.join(dirs.raw, `${dates[0]}.xlsx`)
    if (fs.existsSync(target)) {
      if (Buffer.compare(fs.readFileSync(target), fs.readFileSync(file)) !== 0) {
        const kept = readOptionSalesFile(target)
        if (JSON.stringify(kept.rows) !== JSON.stringify(readOptionSalesFile(file).rows)) {
          problems.push(`${name}: ${dates[0]} 은 이미 받았는데 내용이 다릅니다 — 옮기지 않음`)
          continue
        }
      }
      fs.rmSync(file) // 같은 내용을 두 번 받은 것
      continue
    }
    // 받은 시각(= 그 시각의 쿠팡 값)을 파일 시각으로 남긴다
    const { mtime } = fs.statSync(file)
    fs.copyFileSync(file, target)
    fs.utimesSync(target, mtime, mtime)
    fs.rmSync(file)
    moved.push(dates[0])
  } catch (err) {
    problems.push(`${name}: ${err.message}`)
  }
}

// ── 결과 ──────────────────────────────────────────────────────────
const have = new Set(fs.readdirSync(dirs.raw).filter((n) => /^\d{4}-\d{2}-\d{2}\.xlsx$/.test(n)).map((n) => n.slice(0, 10)))
const missing = [...summary.keys()].filter((d) => !have.has(d)).sort()
console.log(`옮김 ${moved.length}: ${moved.sort().join(' ')}`)
console.log(`받은 날짜 ${have.size} / ${summary.size} · 남은 날짜 ${missing.length}${missing.length ? ` (${missing[0]} ~ ${missing[missing.length - 1]})` : ''}`)
if (missing.length) console.log(`다음: ${missing.slice(0, 12).join(' ')}`)
if (problems.length) {
  console.log(`문제 ${problems.length}:`)
  for (const p of problems) console.log(`  - ${p}`)
  process.exitCode = 2
}
