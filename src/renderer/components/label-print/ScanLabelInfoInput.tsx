// ═══════════════════════════════════════════════════════════════════
// 상품라벨(/label-print) — 스캔 줄의 빠진 라벨 정보 입력 (2026-12-12)
//   혼용률(· 키즈면 권장연령)이 없어 출력할 수 없는 바코드에 한 번 보여 준다 (표에서 그 줄 바로 아래).
//   입력 + [저장] 또는 Enter → 상품정보(si_item_info)에 빈칸만 저장 → 같은 바코드의 줄이 출력 가능으로 바뀐다.
//
//   ── 바코드 스캐너 ──
//     이 칸에 포커스가 있을 때 스캔하면 스캐너 글자가 이 칸으로 들어온다. Enter 직전에 스캐너처럼
//     빠르게 들어온 글자(scannerBurstLength)는 입력값에서 떼어 스캔으로 넘기고(onScannerInput),
//     원래 입력하던 글자는 그대로 둔다. 붙여넣기 등으로 바코드처럼 생긴 값이 남으면 저장하지 않는다
//     (validateLabelInfoInput).
// ═══════════════════════════════════════════════════════════════════

import React, { useRef, useState } from 'react'
import {
  LABEL_INFO_FIELD,
  scannerBurstLength,
  validateLabelInfoInput,
  type LabelInfoSaveOutcome,
  type SavedLabelInfo,
} from '../../services/labelScanRules'

type DraftKey = keyof SavedLabelInfo

interface Props {
  barcode: string
  /** 빠진 값 이름 (labelInfoRules.missingLabelFields) */
  missing: string[]
  disabled?: boolean
  onSave: (barcode: string, values: Partial<SavedLabelInfo>) => Promise<LabelInfoSaveOutcome>
  /** 이 칸으로 들어온 스캐너 입력 */
  onScannerInput: (scan: string) => void
}

const PLACEHOLDER: Record<DraftKey, string> = {
  composition: '혼용률 (예: 면 95%, 폴리우레탄 5%)',
  recommendedAge: '권장연령 (예: 7-9세)',
}

const ScanLabelInfoInput: React.FC<Props> = ({ barcode, missing, disabled = false, onSave, onScannerInput }) => {
  const [draft, setDraft] = useState<SavedLabelInfo>({ composition: '', recommendedAge: '' })
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<LabelInfoSaveOutcome | null>(null)
  /** 칸마다 글자 키를 누른 시각 (스캐너 입력 알아보기) */
  const keyTimesRef = useRef<Record<DraftKey, number[]>>({ composition: [], recommendedAge: [] })

  const fields: DraftKey[] = (['composition', 'recommendedAge'] as const).filter((k) => missing.includes(LABEL_INFO_FIELD[k]))

  // ── 저장 ──
  const save = async () => {
    if (saving || disabled) return
    const checked = validateLabelInfoInput(missing, draft)
    if (!checked.ok) { setMessage({ ok: false, message: checked.message }); return }
    setSaving(true)
    setMessage(null)
    const outcome = await onSave(barcode, checked.values)
    setSaving(false)
    // 성공하면 이 바코드가 출력 가능해져 칸이 사라진다 (한 칸만 채운 키즈 상품은 남은 칸과 함께 남는다)
    setMessage(outcome)
    if (outcome.ok) setDraft((prev) => ({ ...prev, ...checked.values }))
  }

  // ── 키 입력: 글자 시각 기록 · Enter = 스캐너 입력이면 스캔으로, 아니면 저장 ──
  const onKeyDown = (key: DraftKey) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    const times = keyTimesRef.current[key]
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing) return
      e.preventDefault()
      const burst = scannerBurstLength(times)
      keyTimesRef.current[key] = []
      if (burst > 0) {
        const input = e.currentTarget
        const value = input.value
        const end = input.selectionStart ?? value.length
        const start = Math.max(0, end - burst)
        setDraft((prev) => ({ ...prev, [key]: value.slice(0, start) + value.slice(end) }))
        onScannerInput(value.slice(start, end))
        return
      }
      void save()
      return
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) times.push(e.timeStamp)
    else keyTimesRef.current[key] = []   // 글자가 아닌 키(지우기 · 이동 · 한글 조합) — 연속 입력이 끊긴다
  }

  return (
    <div className="lpr-info">
      <span className="lpr-info-label">
        {missing.join(' · ')} 없음 — 입력하면 상품정보에 저장됩니다
      </span>
      {fields.map((key) => (
        <input
          key={key}
          type="text"
          className={`lpr-info-input lpr-info-input-${key}`}
          value={draft[key]}
          placeholder={PLACEHOLDER[key]}
          aria-label={`${barcode} ${LABEL_INFO_FIELD[key]}`}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => { setMessage(null); setDraft((prev) => ({ ...prev, [key]: e.target.value })) }}
          onKeyDown={onKeyDown(key)}
        />
      ))}
      <button type="button" className="lpr-info-save" disabled={disabled || saving} onClick={() => void save()}>
        {saving ? '저장 중…' : '저장'}
      </button>
      {message && (
        <span className={`lpr-info-msg ${message.ok ? 'is-ok' : 'is-err'}`} role="status">{message.message}</span>
      )}
    </div>
  )
}

export default ScanLabelInfoInput
