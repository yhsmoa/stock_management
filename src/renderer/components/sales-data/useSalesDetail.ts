// ═══════════════════════════════════════════════════════════════════
// useSalesDetail — 판매데이터 상세 창의 조회
//   - 대상(상품 · 옵션 하나)의 날짜별 값을 받는다
//   - 대상이 상품이면 그 상품의 옵션별 기간 합계도 같이 받는다 ('옵션별 판매' 표)
//   목록과 같은 기간 · 판매방식으로 읽으므로 목록의 한 줄과 합이 같다.
// ═══════════════════════════════════════════════════════════════════

import { useEffect, useRef, useState } from 'react'
import { getCurrentUserId } from '../../services/coupangProductService'
import {
  fetchProductOptionSales, fetchSalesSeries, type ProductOptionSales,
} from '../../services/salesDataService'
import type { SalesChannelFilter, SalesDayPoint, SalesGroup } from '../../types/salesData'

export interface SalesDetailTarget {
  group: SalesGroup
  /** 등록상품 ID 또는 옵션 ID */
  id: string
  from: string
  to: string
  channel: SalesChannelFilter
}

interface SalesDetailData {
  series: SalesDayPoint[]
  /** 대상이 상품일 때만 */
  options: ProductOptionSales | null
}

export function useSalesDetail(target: SalesDetailTarget) {
  const [data, setData] = useState<SalesDetailData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  /** 대상을 연달아 바꾸면 마지막 요청의 결과만 반영한다 */
  const requestSeq = useRef(0)

  const { group, id, from, to, channel } = target

  useEffect(() => {
    const userId = getCurrentUserId()
    if (!userId) {
      setError('사용자 정보를 찾을 수 없습니다. 다시 로그인해주세요.')
      setIsLoading(false)
      return
    }
    const seq = ++requestSeq.current
    setIsLoading(true)
    setError(null)

    const load = async () => {
      try {
        const [series, options] = await Promise.all([
          fetchSalesSeries(userId, { from, to, group, id, channel }),
          group === 'product'
            ? fetchProductOptionSales(userId, { from, to, channel, productId: id })
            : Promise.resolve(null),
        ])
        if (seq !== requestSeq.current) return
        setData({ series, options })
      } catch (err) {
        if (seq !== requestSeq.current) return
        console.error('날짜별 판매 조회 실패:', err)
        setData(null)
        setError(err instanceof Error && err.message ? err.message : '날짜별 판매를 불러오지 못했습니다.')
      } finally {
        if (seq === requestSeq.current) setIsLoading(false)
      }
    }
    void load()
  }, [group, id, from, to, channel])

  return { data, isLoading, error }
}
