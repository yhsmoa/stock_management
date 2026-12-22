/* ================================================================
   모바일 — 수량 숫자 패드 (값 표시 + 키). max 를 넘는 자리는 받지 않고 흔들어 알린다
   화면 숫자 패드를 쓴다 — 폰 키보드가 시트를 가리지 않게
   ================================================================ */

import React, { useState } from 'react'
import { PAD_KEYS, pressPadKey, type PadKey } from '../../services/mobileOutboundRules'

interface Props {
  value: string
  max: number
  placeholder: string
  onChange: (value: string) => void
  onReject: () => void
}

const FN_LABEL: Partial<Record<PadKey, string>> = { clear: '지우기', back: '⌫' }

const QtyPad: React.FC<Props> = ({ value, max, placeholder, onChange, onReject }) => {
  /** 넘는 자리를 누른 횟수 — key 로 써서 흔들림을 다시 재생한다 */
  const [rejectCount, setRejectCount] = useState(0)

  const press = (key: PadKey) => {
    const result = pressPadKey(value, key, max)
    onChange(result.value)
    if (!result.rejected) return
    setRejectCount((n) => n + 1)
    onReject()
  }

  return (
    <>
      <div
        key={rejectCount}
        className={`mob-pad-value${value === '' ? ' empty' : ''}${rejectCount > 0 ? ' shake' : ''}`}
      >
        <span>{value === '' ? placeholder : `${value}개`}</span><small>/ {max}개</small>
      </div>
      <div className="mob-pad">
        {PAD_KEYS.map((key) => (
          <button
            type="button" key={key} className={FN_LABEL[key] ? 'fn' : ''}
            aria-label={key === 'back' ? '한 자리 지우기' : undefined} onClick={() => press(key)}
          >
            {FN_LABEL[key] ?? key}
          </button>
        ))}
      </div>
    </>
  )
}

export default QtyPad
