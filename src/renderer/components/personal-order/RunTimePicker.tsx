/* ================================================================
   실행 시각 선택 — [자동 설정] 창의 '시각' 칸
   - 브라우저 기본 시간 입력(<input type="time">)은 브라우저 · OS 마다 모양이 달라 쓰지 않는다.
     시각을 누르면 아래에 오전 · 오후 · 분 세 줄의 칩이 뜨고, 시 → 분 순서로 누르면 닫힌다.
   - 값은 'HH:MM' (한국 시간). 읽기 · 만들기는 src/shared/autoOrderRules (parseRunTime · formatRunTime).
   - 분은 5분 간격으로 보여 준다. 저장된 값이 그 사이(예: 09:07)면 그 분도 칩으로 같이 보여 준다.
   - 바깥을 누르거나 Esc 를 누르면 닫힌다 (Esc 가 창 전체를 닫지 않게 여기서 멈춘다).
   - 스타일: PersonalOrder.css 의 .po-auto-time-*
   ================================================================ */

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { formatRunTime, parseRunTime } from '../../../shared/autoOrderRules'

// ── 화면 상수 ─────────────────────────────────────────────────────
/** 분 칩 간격 */
const MINUTE_STEP = 5
const HOURS_AM: readonly number[] = Array.from({ length: 12 }, (_, i) => i)        // 0 ~ 11
const HOURS_PM: readonly number[] = Array.from({ length: 12 }, (_, i) => i + 12)   // 12 ~ 23
const STEP_MINUTES: readonly number[] = Array.from({ length: 60 / MINUTE_STEP }, (_, i) => i * MINUTE_STEP)

const pad2 = (n: number): string => String(n).padStart(2, '0')

interface RunTimePickerProps {
  /** label 의 htmlFor 와 맞출 id */
  id?: string
  /** 'HH:MM' */
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}

const RunTimePicker: React.FC<RunTimePickerProps> = ({ id, value, disabled, onChange }) => {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)

  // 읽을 수 없는 값이면 00:00 으로 보여 준다 (저장은 훅이 막는다)
  const totalMinutes = parseRunTime(value) ?? 0
  const hour = Math.floor(totalMinutes / 60)
  const minute = totalMinutes % 60

  // 5분 간격 + 지금 값의 분 (간격 사이 값이면 끼워 넣는다)
  const minutes = useMemo(
    () => (STEP_MINUTES.includes(minute) ? STEP_MINUTES : [...STEP_MINUTES, minute].sort((a, b) => a - b)),
    [minute],
  )

  // ── 바깥을 누르면 닫기 ──
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  // 잠기면(저장 중 등) 열려 있던 선택 창도 닫는다
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  const pickHour = (nextHour: number) => onChange(formatRunTime(nextHour * 60 + minute))

  const pickMinute = (nextMinute: number) => {
    onChange(formatRunTime(hour * 60 + nextMinute))
    setOpen(false)   // 시 → 분 순서로 고르면 끝
  }

  /** 한 줄 = 왼쪽 이름 + 칩 12칸 (오전 · 오후 · 분) */
  const chipRow = (label: string, values: readonly number[], selected: number, onPick: (value: number) => void) => (
    <div className="po-auto-time-row">
      <div className="po-auto-time-row-label">{label}</div>
      <div className="po-auto-time-grid">
        {values.map((v) => (
          <button
            key={v}
            type="button"
            className={`po-auto-time-chip${v === selected ? ' active' : ''}`}
            aria-pressed={v === selected}
            onClick={() => onPick(v)}
          >
            {pad2(v)}
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <div
      className="po-auto-time-wrap"
      ref={wrapRef}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        id={id}
        type="button"
        className={`po-auto-time-btn${open ? ' open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="po-auto-time-meridiem">{hour < 12 ? '오전' : '오후'}</span>
        <span className="po-auto-time-value">{pad2(hour)}:{pad2(minute)}</span>
        <span className="po-auto-time-caret" aria-hidden="true">▾</span>
      </button>

      {open && (
        <div className="po-auto-time-pop" role="dialog" aria-label="실행 시각 선택">
          {chipRow('오전', HOURS_AM, hour, pickHour)}
          {chipRow('오후', HOURS_PM, hour, pickHour)}
          <div className="po-auto-time-divider" />
          {chipRow('분', minutes, minute, pickMinute)}
        </div>
      )}
    </div>
  )
}

export default RunTimePicker
