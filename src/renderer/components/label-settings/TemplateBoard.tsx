
import React, { useState } from 'react';
import { useTranslation } from '../../utils/label/i18n';
import type { LabelData, LabelTemplate, LabelType } from '../../utils/label/labelTypes';
import type { PrinterInfo } from '../../utils/label/qzTray';
import TemplateListPanel from './TemplateListPanel';
import TemplateInfoPanel from './TemplateInfoPanel';
import SampleDataPanel from './SampleDataPanel';
import LocalPrinterPanel from './LocalPrinterPanel';

// ============================================================
// 템플릿 보드 — 템플릿 목록 · 기본정보 · 미리보기 데이터 · 프린터를
// 탭 하나짜리 카드로 묶는다 (왼쪽 컬럼 상단, 그 아래에 요소 목록이 온다).
//
// 템플릿을 고르거나 새로 만들면 "기본정보" 탭으로 자동 전환한다 —
// 방금 고른/만든 템플릿을 바로 편집할 수 있게. "버리고 이동할까요?" 에서 취소하는 등
// 실제로 열리지 않았으면(onPick/onCreate 가 false) 탭도 그대로 둔다.
// ============================================================

type TabKey = 'list' | 'info' | 'sample' | 'printer';

const TABS: TabKey[] = ['list', 'info', 'sample', 'printer'];

interface Props {
  // 템플릿 탭
  templates: LabelTemplate[];
  /** 로그인 계정 id (si_users.id) — 내 템플릿 판정 · 공개 범위 */
  myId: string;
  loading: boolean;
  loadError: boolean;
  onRetryLoad: () => void;
  filterType: LabelType | '';
  filterUserId: string;
  activeId: string | null;
  onFilterType: (v: LabelType | '') => void;
  onFilterUser: (v: string) => void;
  /** 실제로 열었으면 true */
  onPick: (tpl: LabelTemplate) => boolean;
  /** 실제로 만들었으면 true */
  onCreate: (type: LabelType) => boolean;

  // 기본정보 탭
  draft: LabelTemplate | null;
  onPatchTemplate: (patch: Partial<LabelTemplate>, key?: string) => void;

  // 미리보기 데이터 탭
  sampleData: LabelData;
  onSampleDataChange: (next: LabelData) => void;
  /** [기본값] — 샘플 값 + 계정 정보 다시 채우기 (페이지가 정한다) */
  onSampleDataReset: () => void;

  // 프린터 탭
  qzOk: boolean | null;
  qzPrinters: PrinterInfo[];
  onRefreshQz: () => void;
  /** 인증서(override.crt) 내려받기 — 머리 버튼과 같은 동작 */
  onDownloadCert: () => void;
}

const TemplateBoard: React.FC<Props> = ({
  templates,
  myId,
  loading,
  loadError,
  onRetryLoad,
  filterType,
  filterUserId,
  activeId,
  onFilterType,
  onFilterUser,
  onPick,
  onCreate,
  draft,
  onPatchTemplate,
  sampleData,
  onSampleDataChange,
  onSampleDataReset,
  qzOk,
  qzPrinters,
  onRefreshQz,
  onDownloadCert,
}) => {
  const { t } = useTranslation();
  const [tab, setTab] = useState<TabKey>('list');

  const handlePick = (tpl: LabelTemplate) => {
    if (onPick(tpl)) setTab('info');
  };

  const handleCreate = (type: LabelType) => {
    if (onCreate(type)) setTab('info');
  };

  return (
    <section className="ls-panel ls-board">
      <div className="ls-tabs">
        {TABS.map((key) => (
          <button
            key={key}
            className={`ls-tab ${tab === key ? 'active' : ''}`}
            onClick={() => setTab(key)}
          >
            {t(`labelSettings.tabs.${key}`)}
          </button>
        ))}
      </div>

      <div className="ls-tab-body">
        {tab === 'list' && (
          <TemplateListPanel
            templates={templates}
            myId={myId}
            loading={loading}
            loadError={loadError}
            onRetry={onRetryLoad}
            filterType={filterType}
            filterUserId={filterUserId}
            activeId={activeId}
            onFilterType={onFilterType}
            onFilterUser={onFilterUser}
            onPick={handlePick}
            onCreate={handleCreate}
          />
        )}

        {tab === 'info' &&
          (draft ? (
            <TemplateInfoPanel draft={draft} myId={myId} onPatch={onPatchTemplate} />
          ) : (
            <div className="ls-empty">{t('labelSettings.board.needPick')}</div>
          ))}

        {tab === 'sample' &&
          (draft ? (
            <SampleDataPanel
              labelType={draft.label_type}
              source={draft.source}
              data={sampleData}
              onChange={onSampleDataChange}
              onReset={onSampleDataReset}
            />
          ) : (
            <div className="ls-empty">{t('labelSettings.board.needPickSample')}</div>
          ))}

        {tab === 'printer' && (
          <LocalPrinterPanel
            templates={templates}
            qzOk={qzOk}
            qzPrinters={qzPrinters}
            onRefreshQz={onRefreshQz}
            onDownloadCert={onDownloadCert}
          />
        )}
      </div>
    </section>
  );
};

export default TemplateBoard;
