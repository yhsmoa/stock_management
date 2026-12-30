/* ================================================================
   하루 판매 자료 — 폴더 · 파일 이름 (collect · import 가 같이 쓴다)
   data/coupang_sales_daily/<계정>/
     summary/*.xlsx        쿠팡 '기간별 판매' (날짜별 계정 합계) — 날짜를 정하고 검산하는 기준
     raw/<날짜>.xlsx        쿠팡 '상품별 판매' 하루치 원본
   data/ 는 git 에 올리지 않는다 (.gitignore).
   ================================================================ */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readDailySummaryFile } from './salesExcel.mjs'

export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const DATA_ROOT = path.join(PROJECT_ROOT, 'data', 'coupang_sales_daily')

/** 쿠팡이 '상품별 판매' 엑셀에 붙이는 이름 (크롬이 뒤에 ' (1)' 을 붙인다) */
export const DOWNLOAD_FILE_PATTERN = /^SELLER_INSIGHTS_VENDOR_ITEM_METRICS_.*\.xlsx$/

export function accountDirs(username) {
  if (!/^[a-z0-9_-]+$/i.test(username)) throw new Error(`계정 이름이 이상합니다: ${username}`)
  const root = path.join(DATA_ROOT, username)
  const dirs = { root, raw: path.join(root, 'raw'), summary: path.join(root, 'summary') }
  for (const dir of [dirs.raw, dirs.summary]) {
    if (!fs.existsSync(dir)) throw new Error(`폴더가 없습니다: ${dir}`)
  }
  return dirs
}

/**
 * summary 폴더의 모든 '기간별 판매' 파일을 합친다.
 * 같은 날짜가 여러 파일에 있으면 값이 같아야 한다 (다르면 어느 쪽이 맞는지 알 수 없어 멈춘다).
 */
export function listSummaryDays(dirs) {
  const files = fs.readdirSync(dirs.summary).filter((n) => n.endsWith('.xlsx')).sort()
  if (files.length === 0) throw new Error(`'기간별 판매' 엑셀이 없습니다: ${dirs.summary}`)
  const days = new Map()
  for (const name of files) {
    for (const day of readDailySummaryFile(path.join(dirs.summary, name)).values()) {
      const prev = days.get(day.date)
      if (prev && JSON.stringify(prev) !== JSON.stringify(day)) {
        throw new Error(`'기간별 판매' 파일끼리 ${day.date} 값이 다릅니다 (${name})`)
      }
      days.set(day.date, day)
    }
  }
  return days
}

export const rawFileOf = (dirs, date) => path.join(dirs.raw, `${date}.xlsx`)
