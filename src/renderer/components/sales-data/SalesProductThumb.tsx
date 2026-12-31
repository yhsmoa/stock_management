// ═══════════════════════════════════════════════════════════════════
// SalesProductThumb — 상품 미니 사진 + 마우스를 올리면 크게 보기
//   - 작은 사진(64px)에 마우스를 올리면 400 × 400 으로 마우스 **왼쪽**에 띄운다
//     (상세 창이 화면 오른쪽에 있어 왼쪽이 비어 있다). 왼쪽에 자리가 없으면 오른쪽으로 넘기고,
//     위아래는 화면 밖으로 나가지 않게 맞춘다.
//   - 저장된 주소는 230px 짜리라 그대로 키우면 흐리다 → 크게 볼 때는 쿠팡 이미지 주소의 크기 부분만
//     바꿔 큰 것을 받는다. 큰 것을 못 받으면 작은 것을 그대로 키워 보여 준다.
//   - 이미지가 없거나 불러오지 못하면 빈 칸만 남긴다 (자리는 그대로 — 글자가 밀리지 않게).
// ═══════════════════════════════════════════════════════════════════

import React, { useEffect, useState } from 'react'

// ── 크게 보기 배치 ────────────────────────────────────────────────
/** 크게 보는 사진의 한 변 */
const PREVIEW_SIZE = 400
/** 마우스와 사진 사이 간격 */
const PREVIEW_GAP = 16
/** 화면 가장자리와 사진 사이 최소 여백 */
const SCREEN_MARGIN = 8

// ── 큰 이미지 주소 ────────────────────────────────────────────────
//   저장된 값은 purchaseService.COUPANG_THUMBNAIL_BASE 로 만든 '…/thumbnails/remote/230x230ex/image/…' 꼴이다.
//   쿠팡 이미지 서버는 그 자리의 크기를 바꾼 주소도 준다 (2026-12-31 확인: 492x492ex → 200).
const STORED_SIZE_SEGMENT = '/230x230ex/'
const LARGE_SIZE_SEGMENT = '/492x492ex/'

const largeImageUrlOf = (url: string): string => url.replace(STORED_SIZE_SEGMENT, LARGE_SIZE_SEGMENT)

interface PreviewPosition {
  left: number
  top: number
}

/** 마우스 위치 → 크게 보는 사진의 왼쪽 위 좌표 */
function previewPositionOf(mouseX: number, mouseY: number): PreviewPosition {
  const leftSide = mouseX - PREVIEW_GAP - PREVIEW_SIZE
  const rightSide = mouseX + PREVIEW_GAP
  // 기본은 왼쪽. 왼쪽이 화면 밖이고 오른쪽에는 들어가면 오른쪽, 둘 다 안 되면 화면 안으로 민다
  const fitsLeft = leftSide >= SCREEN_MARGIN
  const fitsRight = rightSide + PREVIEW_SIZE <= window.innerWidth - SCREEN_MARGIN
  const left = fitsLeft || !fitsRight ? Math.max(SCREEN_MARGIN, leftSide) : rightSide

  const maxTop = Math.max(SCREEN_MARGIN, window.innerHeight - PREVIEW_SIZE - SCREEN_MARGIN)
  const top = Math.min(Math.max(SCREEN_MARGIN, mouseY - PREVIEW_SIZE / 2), maxTop)
  return { left, top }
}

interface SalesProductThumbProps {
  imageUrl: string | null
  alt: string
}

const SalesProductThumb: React.FC<SalesProductThumbProps> = ({ imageUrl, alt }) => {
  const [isBroken, setIsBroken] = useState(false)
  const [position, setPosition] = useState<PreviewPosition | null>(null)
  /** 큰 이미지를 못 받았다 → 작은 이미지를 키워서 보여 준다 */
  const [isLargeBroken, setIsLargeBroken] = useState(false)

  // 다른 이미지로 바뀌면 처음 상태로
  useEffect(() => {
    setIsBroken(false)
    setIsLargeBroken(false)
    setPosition(null)
  }, [imageUrl])

  const trackMouse = (e: React.MouseEvent) => setPosition(previewPositionOf(e.clientX, e.clientY))

  if (!imageUrl || isBroken) return <div className="sd-thumb sd-thumb-empty" aria-hidden="true" />

  return (
    <>
      <div
        className="sd-thumb"
        onMouseEnter={trackMouse}
        onMouseMove={trackMouse}
        onMouseLeave={() => setPosition(null)}
      >
        <img src={imageUrl} alt={alt} onError={() => setIsBroken(true)} />
      </div>
      {position && (
        <div
          className="sd-thumb-preview"
          style={{ left: position.left, top: position.top, width: PREVIEW_SIZE, height: PREVIEW_SIZE }}
        >
          <img
            src={isLargeBroken ? imageUrl : largeImageUrlOf(imageUrl)}
            alt=""
            onError={() => setIsLargeBroken(true)}
          />
        </div>
      )}
    </>
  )
}

export default SalesProductThumb
