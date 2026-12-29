
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../../utils/label/i18n';
import {
  LABEL_MEDIA,
  LABEL_CUTTER,
  LABEL_AUDIENCES,
  PRINTER_LANGS,
  TEMPLATE_SPEC_LIMITS,
  isSharedTemplate,
  isValueLabelType,
  printerLangOf,
  templateAudiences,
  type LabelAudience,
  type LabelCutter,
  type LabelMedia,
  type LabelTemplate,
  type LabelType,
  type PrinterLang,
} from '../../utils/label/labelTypes';
import { LABEL_TYPE_KEYS } from './TemplateListPanel';

// ============================================================
// 기본 정보 — 템플릿 보드(TemplateBoard)의 "기본정보" 탭 내용.
//
// DPI 는 "프린터가 실제로 찍는 해상도" 라서 바꾸면 모든 요소의 실제 크기가 달라진다.
// 어떤 프린터를 쓸지는 여기가 아니라 "프린터" 탭(템플릿별 · 이 PC 로컬)에서 정한다.
// 선택지 이름(용지·절단·대상)은 lib 상수의 key 로 i18n 에서 찾는다.
//
// 공개 범위: 로그인한 계정 전용(기본) 또는 공용. 다른 계정에 배정하는 UI 는 없다 —
// 전용 = [로그인 계정 id(myId)], 서비스도 user_ids 를 [내 id] 또는 null 로만 저장한다.
// (계정 행 조회 결과가 아니라 로그인 id 로 정한다 — 조회가 실패해도 공용으로 바뀌지 않게, 2026-12-29)
//
// 종류: 바코드 ↔ 케어라벨은 바꿀 수 있고, 상품 라벨 ↔ 박스 라벨은 막는다 —
// 쓰는 필드가 달라(dataFieldsOf) 요소가 빈칸으로 찍힌다. 박스 라벨은 새로 만든다.
// 숫자 칸의 범위는 TEMPLATE_SPEC_LIMITS (저장 전 검사 templateSpecErrors 와 같은 값).
// ============================================================

const DPI_OPTIONS = [203, 300, 600];

interface Props {
  draft: LabelTemplate;
  /** 로그인 계정 id (si_users.id) */
  myId: string;
  onPatch: (patch: Partial<LabelTemplate>, key?: string) => void;
}

const TemplateInfoPanel: React.FC<Props> = ({ draft, myId, onPatch }) => {
  const { t } = useTranslation();
  const shared = isSharedTemplate(draft);
  const media = draft.media ?? 'gap';
  const isBox = isValueLabelType(draft.label_type);
  const L = TEMPLATE_SPEC_LIMITS;

  // 로그인 id 가 없으면 전용으로 바꿀 수 없다 (체크 칸도 잠근다)
  const setShared = (on: boolean) => {
    if (!on && !myId) return;
    onPatch({ user_ids: on ? null : [myId] });
  };

  // 대상은 최소 1개 — 마지막 하나는 해제되지 않는다 (인쇄 시 어디에도 안 잡히는 템플릿 방지).
  // 끄려고 하면 그 이유를 대상 칸 아래에 보여 준다 (다른 대상을 바꾸면 사라진다)
  const audiences = templateAudiences(draft);
  const [lastAudienceBlocked, setLastAudienceBlocked] = useState(false);
  useEffect(() => setLastAudienceBlocked(false), [draft.id]);
  const toggleAudience = (key: LabelAudience) => {
    const has = audiences.includes(key);
    if (has && audiences.length === 1) {
      setLastAudienceBlocked(true);
      return;
    }
    setLastAudienceBlocked(false);
    const next = has ? audiences.filter((a) => a !== key) : [...audiences, key];
    onPatch({ audiences: next });
  };

  return (
    <>
      <div className="ls-grid-2">
        <label className="ls-field ls-col-2">
          <span>{t('labelSettings.info.name')}</span>
          <input
            value={draft.name}
            onChange={(e) => onPatch({ name: e.target.value }, 'tpl:name')}
            placeholder={t('labelSettings.info.namePh')}
          />
        </label>

        <label className="ls-field ls-col-2">
          <span>{t('labelSettings.info.description')}</span>
          <textarea
            rows={2}
            value={draft.description ?? ''}
            onChange={(e) => onPatch({ description: e.target.value || null }, 'tpl:desc')}
            placeholder={t('labelSettings.info.descriptionPh')}
          />
        </label>
        <div className="ls-hint ls-col-2">{t('labelSettings.info.descriptionHint')}</div>

        <label className="ls-field">
          <span>{t('labelSettings.info.type')}</span>
          <select
            value={draft.label_type}
            onChange={(e) => onPatch({ label_type: e.target.value as LabelType })}
          >
            {LABEL_TYPE_KEYS.map((key) => (
              <option key={key} value={key} disabled={isValueLabelType(key) !== isBox}>
                {t(`labelSettings.types.${key}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="ls-hint ls-col-2">{t('labelSettings.info.typeLocked')}</div>

        {/* 출처(stock/rocket) 선택은 없다 — 이 앱의 템플릿은 항상 stock (labelTemplateService 가 고정) */}

        <label className="ls-field">
          <span>{t('labelSettings.info.width')}</span>
          <input
            type="number"
            step="0.5"
            min={L.minSizeMm}
            value={draft.width_mm}
            onChange={(e) => onPatch({ width_mm: Number(e.target.value) }, 'tpl:w')}
          />
        </label>

        <label className="ls-field">
          <span>{t('labelSettings.info.height')}</span>
          <input
            type="number"
            step="0.5"
            min={L.minSizeMm}
            value={draft.height_mm}
            onChange={(e) => onPatch({ height_mm: Number(e.target.value) }, 'tpl:h')}
          />
        </label>

        <label className="ls-field">
          <span>{t('labelSettings.info.dpi')}</span>
          <select value={draft.dpi} onChange={(e) => onPatch({ dpi: Number(e.target.value) })}>
            {DPI_OPTIONS.map((d) => (
              <option key={d} value={d}>
                {d} dpi
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* ── 공개 범위 — 내 계정 전용 / 공용 ── */}
      <div className="ls-sub-title">{t('labelSettings.info.shareTitle')}</div>
      <div className="ls-hint ls-mb8">{t('labelSettings.info.shareHint')}</div>
      <label className="ls-check ls-user-shared">
        <input
          type="checkbox"
          checked={shared}
          disabled={shared && !myId}
          onChange={(e) => setShared(e.target.checked)}
        />
        <span>{t('labelSettings.info.sharedAll')}</span>
      </label>

      {/* ── 대상 — 권장연령 유무로 자동 선택된다 (박스 라벨은 상품이 아니라 대상이 없다) ── */}
      {!isBox && (
        <>
          <div className="ls-sub-title">{t('labelSettings.info.audienceTitle')}</div>
          <div className="ls-hint ls-mb8">{t('labelSettings.info.audienceHint')}</div>
          <div className="ls-audience-checks">
            {LABEL_AUDIENCES.map((a) => (
              <label className="ls-check" key={a.key}>
                <input
                  type="checkbox"
                  checked={audiences.includes(a.key)}
                  onChange={() => toggleAudience(a.key)}
                />
                <span>
                  {t(`labelSettings.audience.${a.key}`)}{' '}
                  <em>({t(`labelSettings.audienceHint.${a.key}`)})</em>
                </span>
              </label>
            ))}
          </div>
          {lastAudienceBlocked && audiences.length === 1 && (
            <div className="ls-hint ls-hint-warn ls-mt8">{t('labelSettings.info.audienceLast')}</div>
          )}
        </>
      )}

      {/* ── 기본 템플릿 — 공개 범위 · 대상 다음 (박스 라벨은 대상이 없어 문구에서 뺀다) ── */}
      <div className="ls-sub-title">{t('labelSettings.info.defaultTitle')}</div>
      <label className="ls-field ls-check">
        <input
          type="checkbox"
          checked={draft.is_default}
          onChange={(e) => onPatch({ is_default: e.target.checked })}
        />
        <span>{t(isBox ? 'labelSettings.info.isDefaultBox' : 'labelSettings.info.isDefault')}</span>
      </label>
      {!isBox && <div className="ls-hint">{t('labelSettings.info.isDefaultHint')}</div>}

      {/* ── 용지 · 절단 ── */}
      <div className="ls-sub-title">{t('labelSettings.info.mediaTitle')}</div>
      <div className="ls-grid-2">
        <label className="ls-field ls-col-2">
          <span>{t('labelSettings.info.media')}</span>
          <select value={media} onChange={(e) => onPatch({ media: e.target.value as LabelMedia })}>
            {LABEL_MEDIA.map((m) => (
              <option key={m.key} value={m.key}>
                {t(`labelSettings.media.${m.key}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="ls-hint ls-col-2">{t(`labelSettings.mediaHint.${media}`)}</div>

        {media !== 'continuous' && (
          <label className="ls-field">
            <span>
              {media === 'blackmark'
                ? t('labelSettings.info.blackmarkHeight')
                : t('labelSettings.info.gap')}
            </span>
            <input
              type="number"
              step="0.5"
              min={L.minGapMm}
              value={draft.gap_mm}
              onChange={(e) => onPatch({ gap_mm: Number(e.target.value) }, 'tpl:gap')}
            />
          </label>
        )}
      </div>

      {/* ── 프린터 설정 (명령 언어·농도·속도) ── */}
      <div className="ls-sub-title">{t('labelSettings.info.printerTitle')}</div>
      <div className="ls-hint ls-mb8">{t('labelSettings.info.printerHint')}</div>
      <div className="ls-grid-2">
        {/* 명령 언어 — 프린터 기종에 맞춰야 한다. 틀리면 라벨 대신 프린터 정보 문구가 찍힌다 */}
        <label className="ls-field ls-col-2">
          <span>{t('labelSettings.info.printerLang')}</span>
          <select
            value={printerLangOf(draft)}
            onChange={(e) => onPatch({ printer_lang: e.target.value as PrinterLang })}
          >
            {PRINTER_LANGS.map((l) => (
              <option key={l.key} value={l.key}>
                {t(`labelSettings.printerLang.${l.key}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="ls-hint ls-col-2">{t(`labelSettings.printerLangHint.${printerLangOf(draft)}`)}</div>
        <label className="ls-field">
          <span>{t('labelSettings.info.density')}</span>
          <input
            type="number"
            min={L.densityMin}
            max={L.densityMax}
            step={1}
            placeholder={t('labelSettings.info.defaultPh')}
            value={draft.density ?? ''}
            onChange={(e) =>
              onPatch({ density: e.target.value === '' ? null : Number(e.target.value) }, 'tpl:density')
            }
          />
        </label>
        <label className="ls-field">
          <span>{t('labelSettings.info.speed')}</span>
          <input
            type="number"
            min={1}
            max={L.speedMax}
            step={1}
            placeholder={t('labelSettings.info.defaultPh')}
            value={draft.speed ?? ''}
            onChange={(e) =>
              onPatch({ speed: e.target.value === '' ? null : Number(e.target.value) }, 'tpl:speed')
            }
          />
        </label>
        <div className="ls-hint ls-col-2">{t('labelSettings.info.densityHint')}</div>
        <label className="ls-field ls-col-2">
          <span>{t('labelSettings.info.cutter')}</span>
          <select
            value={draft.cutter ?? 'off'}
            onChange={(e) => onPatch({ cutter: e.target.value as LabelCutter })}
          >
            {LABEL_CUTTER.map((c) => (
              <option key={c.key} value={c.key}>
                {t(`labelSettings.cutter.${c.key}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </>
  );
};

export default TemplateInfoPanel;
