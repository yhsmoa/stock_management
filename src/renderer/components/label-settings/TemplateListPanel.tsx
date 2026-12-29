
import React from 'react';
import { useTranslation } from '../../utils/label/i18n';
import {
  LABEL_AUDIENCES,
  isSharedTemplate,
  isValueLabelType,
  templateAudiences,
  type LabelTemplate,
  type LabelType,
} from '../../utils/label/labelTypes';

// ============================================================
// 템플릿 목록 — 템플릿 보드(TemplateBoard)의 "템플릿" 탭 내용.
//   종류/범위(전체·내 것·공용)로 걸러서 고르고, 여기서 새 템플릿을 만든다.
//   목록은 서버가 이미 "내 것 + 공용" 으로 걸러서 준다 — 다른 계정 템플릿은 오지 않는다.
//   "내 것" 판정은 로그인 계정 id(myId) 기준 — 계정 행 조회(si_users)가 실패해도 맞게 (2026-12-29).
//   조회 실패는 "템플릿이 없습니다" 와 따로 알리고 [다시 시도] 를 둔다.
//   카드 테두리·탭 전환은 TemplateBoard 가 담당하므로 여기는 내용만 그린다.
// ============================================================

/** 라벨 종류 키 — 이름은 t(`labelSettings.types.${key}`) */
export const LABEL_TYPE_KEYS: LabelType[] = ['barcode', 'care', 'box'];

/** 범위 필터 값 */
export const SCOPE_MINE = '__mine__';
export const SCOPE_SHARED = '__common__';

/** 대상 표기 "성인·키즈" 를 현재 언어로 — 박스 라벨처럼 대상이 없는 종류는 빈 글자 */
export function useAudiencesLabel() {
  const { t } = useTranslation();
  return (tpl: Pick<LabelTemplate, 'audiences' | 'label_type'>) => {
    if (isValueLabelType(tpl.label_type)) return '';
    const set = templateAudiences(tpl);
    return LABEL_AUDIENCES.filter((a) => set.includes(a.key))
      .map((a) => t(`labelSettings.audience.${a.key}`))
      .join('·');
  };
}

interface Props {
  templates: LabelTemplate[];
  /** 로그인 계정 id (si_users.id) */
  myId: string;
  loading: boolean;
  /** 마지막 목록 조회 실패 */
  loadError: boolean;
  onRetry: () => void;
  filterType: LabelType | '';
  /** '' 전체 · SCOPE_MINE 내 것 · SCOPE_SHARED 공용 */
  filterUserId: string;
  activeId: string | null;
  onFilterType: (v: LabelType | '') => void;
  onFilterUser: (v: string) => void;
  onPick: (tpl: LabelTemplate) => void;
  onCreate: (type: LabelType) => void;
}

const TemplateListPanel: React.FC<Props> = ({
  templates,
  myId,
  loading,
  loadError,
  onRetry,
  filterType,
  filterUserId,
  activeId,
  onFilterType,
  onFilterUser,
  onPick,
  onCreate,
}) => {
  const { t } = useTranslation();
  const audiencesLabel = useAudiencesLabel();
  const isMine = (tpl: LabelTemplate) => !!myId && !!tpl.user_ids?.includes(myId);

  const visible = templates.filter((tpl) => {
    if (filterType && tpl.label_type !== filterType) return false;
    if (filterUserId === SCOPE_SHARED) return isSharedTemplate(tpl);
    if (filterUserId === SCOPE_MINE) return isMine(tpl);
    return true;
  });

  /** 메타 줄의 범위 표기: 공용 / 내 템플릿 */
  const ownerLabel = (tpl: LabelTemplate) => {
    if (isSharedTemplate(tpl)) return t('labelSettings.list.shared');
    return isMine(tpl) ? t('labelSettings.list.mine') : t('labelSettings.list.assignedUser');
  };

  return (
    <>
      <div className="ls-row-2">
        <select value={filterType} onChange={(e) => onFilterType(e.target.value as LabelType | '')}>
          <option value="">{t('labelSettings.list.allTypes')}</option>
          {LABEL_TYPE_KEYS.map((key) => (
            <option key={key} value={key}>
              {t(`labelSettings.types.${key}`)}
            </option>
          ))}
        </select>
        <select value={filterUserId} onChange={(e) => onFilterUser(e.target.value)}>
          <option value="">{t('labelSettings.list.filterAll')}</option>
          <option value={SCOPE_MINE}>{t('labelSettings.list.mine')}</option>
          <option value={SCOPE_SHARED}>{t('labelSettings.list.shared')}</option>
        </select>
      </div>

      <div className="ls-row-2 ls-mt8">
        <button className="ls-btn-sm" onClick={() => onCreate('barcode')}>
          {t('labelSettings.list.newBarcode')}
        </button>
        <button className="ls-btn-sm" onClick={() => onCreate('care')}>
          {t('labelSettings.list.newCare')}
        </button>
        <button className="ls-btn-sm" onClick={() => onCreate('box')}>
          {t('labelSettings.list.newBox')}
        </button>
      </div>

      <div className="ls-list-items">
        {/* 조회 실패 — 이전에 받은 목록이 있으면 그 아래에 그대로 보인다 */}
        {!loading && loadError && (
          <div className="ls-empty">
            {t('labelSettings.list.loadFailed')}{' '}
            <button className="ls-btn-sm" onClick={onRetry}>
              {t('labelSettings.list.retry')}
            </button>
          </div>
        )}
        {loading ? (
          <div className="ls-empty">{t('labelSettings.list.loading')}</div>
        ) : visible.length === 0 ? (
          !loadError && <div className="ls-empty">{t('labelSettings.list.empty')}</div>
        ) : (
          visible.map((tpl) => (
            <button
              key={tpl.id}
              className={`ls-list-item ${activeId === tpl.id ? 'active' : ''}`}
              onClick={() => onPick(tpl)}
            >
              <span className="ls-item-name">
                {tpl.name}
                {tpl.is_default && (
                  <span className="ls-default-badge">{t('labelSettings.list.default')}</span>
                )}
              </span>
              {/* 두 번째 줄 — 작업자용 설명. 없으면 비워 둔다 */}
              <span className={`ls-item-desc ${tpl.description ? '' : 'is-empty'}`}>
                {tpl.description || t('labelSettings.list.noDescription')}
              </span>
              <span className="ls-item-meta">
                {[
                  t(`labelSettings.types.${tpl.label_type}`),
                  audiencesLabel(tpl),
                  `${tpl.width_mm}×${tpl.height_mm}mm`,
                  `${tpl.dpi}dpi`,
                  ownerLabel(tpl),
                ].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))
        )}
      </div>
    </>
  );
};

export default TemplateListPanel;
