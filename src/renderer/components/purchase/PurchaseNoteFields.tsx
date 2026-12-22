/* ================================================================
   상세 패널 하단 — 비고 3종 입력 (💌 주문요청 · 📌 사입요청 · 🚀 출고요청)
   - 포커스를 벗어나면 저장 (바뀐 경우만)
   - '상품 전체' = 같은 등록상품의 모든 옵션에 같은 글 (충돌 검사는 저장 흐름이 한다)
   ================================================================ */

import React, { useEffect, useState } from 'react'
import { theme } from '../../styles/theme'
import type { RgItem } from '../../types/purchase'
import {
  PURCHASE_NOTES,
  isNoteShared,
  normalizeNote,
  noteTextOf,
  type PurchaseNoteDef,
} from '../../services/purchaseNoteService'
import type { PurchaseNoteActions } from './usePurchaseNotes'

// ── 스타일 ────────────────────────────────────────────────────────
const styles = {
  section: {
    paddingTop: '16px',
    marginTop: '8px',
    borderTop: `1px solid ${theme.colors.borderLight}`,
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
  },
  head: { display: 'flex', alignItems: 'baseline', gap: '8px', marginBottom: '6px' },
  label: { fontSize: theme.fontSize.sm, fontWeight: 600, color: theme.colors.textPrimary },
  hint: { fontSize: theme.fontSize.xs, color: theme.colors.textMuted },
  share: {
    marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '4px',
    fontSize: theme.fontSize.xs, color: theme.colors.textSecondary, whiteSpace: 'nowrap',
  },
  input: {
    width: '100%',
    minHeight: '64px',
    resize: 'vertical',
    padding: '8px 10px',
    border: `1px solid ${theme.colors.border}`,
    borderRadius: theme.radius.md,
    fontSize: theme.fontSize.base,
    lineHeight: 1.5,
    color: theme.colors.textPrimary,
    outline: 'none',
    boxSizing: 'border-box',
    fontFamily: 'inherit',
  },
} satisfies Record<string, React.CSSProperties>

// ══════════════════════════════════════════════════════════════════
// 비고 하나
// ══════════════════════════════════════════════════════════════════

const NoteField: React.FC<{ item: RgItem; def: PurchaseNoteDef; actions: PurchaseNoteActions }> = ({ item, def, actions }) => {
  const saved = noteTextOf(item, def.kind) ?? ''
  const shared = isNoteShared(item, def.kind)
  const canShare = !!item.seller_product_id
  const inputId = `purchase-note-${def.kind}`

  const [draft, setDraft] = useState(saved)
  const [sharing, setSharing] = useState(false)   // 공유 처리 중 (중복 클릭 방지)
  useEffect(() => { setDraft(saved) }, [saved])

  // ── 포커스 아웃 → 바뀐 경우만 저장 ──
  const handleBlur = () => {
    if ((normalizeNote(draft) ?? '') === saved) setDraft(saved)   // 앞뒤 공백만 다르면 원래 글로
    else void actions.saveNoteText(item, def.kind, draft)
  }

  const handleShare = async (checked: boolean) => {
    setSharing(true)
    try {
      await actions.setNoteShared(item, def.kind, checked, draft)
    } finally {
      setSharing(false)
    }
  }

  return (
    <div>
      <div style={styles.head}>
        <label style={styles.label} htmlFor={inputId}>{def.emoji} {def.label}</label>
        {def.hint && <span style={styles.hint}>{def.hint}</span>}
        <label
          style={{ ...styles.share, cursor: canShare && !sharing ? 'pointer' : 'not-allowed', opacity: canShare ? 1 : 0.5 }}
          title={canShare ? '같은 등록상품의 모든 옵션에 적용' : '등록상품 ID 가 없어 적용할 수 없습니다'}
        >
          <input
            type="checkbox"
            checked={shared}
            disabled={!canShare || sharing}
            onChange={(e) => void handleShare(e.target.checked)}
          />
          상품 전체
        </label>
      </div>
      <textarea
        id={inputId}
        style={styles.input}
        value={draft}
        placeholder={`${def.label} 입력 (포커스를 벗어나면 저장)`}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={handleBlur}
      />
    </div>
  )
}

// ══════════════════════════════════════════════════════════════════
// 비고 3종
// ══════════════════════════════════════════════════════════════════

const PurchaseNoteFields: React.FC<{ item: RgItem; actions: PurchaseNoteActions }> = ({ item, actions }) => (
  <div style={styles.section}>
    {/* key 에 행 id — 다른 옵션을 열면 쓰던 글을 새로 시작한다 */}
    {PURCHASE_NOTES.map((def) => (
      <NoteField key={`${item.id}-${def.kind}`} item={item} def={def} actions={actions} />
    ))}
  </div>
)

export default PurchaseNoteFields
