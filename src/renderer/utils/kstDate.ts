// ══════════════════════════════════════════════════════════════════
// kstDate — 한국 날짜(yyyy-MM-dd) 계산
//   UTC 로 날짜를 자르면 한국 시각 00~09시에 '오늘'이 하루 전으로 밀린다 → UTC+9 로 보정한 뒤 자른다.
//   (csService · ccInquiryService 의 daysAgo 와 같은 계산)
// ══════════════════════════════════════════════════════════════════

const KST_OFFSET_MS = 9 * 60 * 60 * 1000

/** n 일 전 한국 날짜 'yyyy-MM-dd' (0 = 오늘) */
export function kstDaysAgo(n: number, now: number = Date.now()): string {
  const kst = new Date(now + KST_OFFSET_MS)
  kst.setUTCDate(kst.getUTCDate() - n)
  return kst.toISOString().slice(0, 10)
}
