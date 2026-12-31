// ══════════════════════════════════════════════════════════════════
// pagination — 페이지 번호 줄 (1 … 4 5 6 … 20)
//   전체재고 · 판매데이터가 같이 쓴다 (purchase-pagination 모양).
// ══════════════════════════════════════════════════════════════════

export type PageNumber = number | 'ellipsis'

/** 처음 · 끝 · 지금 페이지의 앞뒤 한 칸만 보이고 나머지는 … 로 줄인다 */
export function buildPageNumbers(current: number, total: number): PageNumber[] {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1)
  const pages: PageNumber[] = [1]
  if (current > 3) pages.push('ellipsis')
  for (let i = Math.max(2, current - 1); i <= Math.min(total - 1, current + 1); i++) pages.push(i)
  if (current < total - 2) pages.push('ellipsis')
  pages.push(total)
  return pages
}
