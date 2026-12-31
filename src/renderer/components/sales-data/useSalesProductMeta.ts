// ═══════════════════════════════════════════════════════════════════
// useSalesProductMeta — 상세 창의 상품 정보 (이미지 · 노출상품 ID · 별점)
//   등록상품 ID 가 바뀔 때만 읽는다 (상품 안에서 옵션을 골라도 다시 읽지 않는다).
//   실패하면 null — 판매 숫자와 무관한 꾸밈이라 오류로 알리지 않고 그 부분만 비운다.
// ═══════════════════════════════════════════════════════════════════

import { useEffect, useState } from 'react'
import { getCurrentUserId } from '../../services/coupangProductService'
import { fetchSalesProductMeta, type SalesProductMeta } from '../../services/salesProductMetaService'

export function useSalesProductMeta(sellerProductId: string): SalesProductMeta | null {
  const [meta, setMeta] = useState<SalesProductMeta | null>(null)

  useEffect(() => {
    const userId = getCurrentUserId()
    setMeta(null)
    if (!userId || !sellerProductId) return

    // 다른 상품으로 바뀐 뒤에 도착한 응답은 버린다
    let isCurrent = true
    fetchSalesProductMeta(userId, sellerProductId)
      .then(found => { if (isCurrent) setMeta(found) })
      .catch(err => console.error('[판매데이터] 상품 정보 조회 실패:', err))
    return () => { isCurrent = false }
  }, [sellerProductId])

  return meta
}
