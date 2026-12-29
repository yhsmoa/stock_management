import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/label/i18n';
import UnsavedChangesGuard from '../components/common/UnsavedChangesGuard';
import {
  deleteLabelTemplate,
  saveLabelTemplate,
  LabelDefaultClearError,
} from '../services/labelTemplateService';
import { getCurrentLabelAccount } from '../services/labelService';

import TemplateBoard from '../components/label-settings/TemplateBoard';
import CanvasToolbar, { type AlignAction } from '../components/label-settings/CanvasToolbar';
import LabelCanvas from '../components/label-settings/LabelCanvas';
import ElementListPanel from '../components/label-settings/ElementListPanel';
import ElementPropsPanel from '../components/label-settings/ElementPropsPanel';

import { useLabelSettingsData } from '../components/label-settings/useLabelSettingsData';
import { useTemplateDraft, type ElementPatch } from '../components/label-settings/useTemplateDraft';
import { getLocalPrinter } from '../utils/label/localPrinterMap';

import {
  SAMPLE_LABEL_DATA,
  BOX_LABEL_PAPER,
  createBoxLabelLayout,
  createElement,
  textLinesHeightMm,
  accountFieldsToLabelData,
  defaultFieldOf,
  isBindable,
  isSharedTemplate,
  templateSpecErrors,
  unboundFieldKeys,
  type LabelData,
  type LabelElement,
  WEB_FONTS,
  printerLangOf,
  APP_LABEL_SOURCE,
  type LabelTemplate,
  type LabelType,
} from '../utils/label/labelTypes';
import {
  measureElement,
  elementWarning,
  preloadTemplateAssets,
  ensureFontsLoaded,
} from '../utils/label/labelRender';
import { useRasterVersion } from '../components/label-settings/useRasterVersion';
import { buildLabelJob } from '../utils/label/labelJob';
import {
  downloadQzCertificate,
  listPrinters,
  printRaw,
  QzCertDownloadError,
  type QzCertFailure,
} from '../utils/label/qzTray';
import './LabelSettings.css';

// ============================================================
// 라벨 설정 — 3분할 편집기
//
//   왼쪽   : 템플릿 보드(탭: 템플릿·기본정보·미리보기데이터·프린터) + 요소 목록
//   가운데 : 툴바 + 라벨 캔버스 (드래그로 배치, 다중 선택 가능)
//   오른쪽 : 선택 요소 속성
//
// 인쇄는 QZ Tray(localhost) 로 RAW 전송 — 템플릿의 printer_lang 에 따라 TSPL / ZPL
//   미리보기 래스터 = 인쇄 래스터 (utils/label/labelRender.ts 공용)
//   프린터는 "템플릿마다 이 PC 에서 쓸 프린터" 를 브라우저에 로컬로 저장한다
//   (utils/label/localPrinterMap.ts) — 상품관리 [라벨출력] 모달과 같은 저장소
//
// 템플릿은 이 앱의 stock 출처만 다룬다 (services/labelTemplateService.ts — 권한 규칙도 거기).
// 문구는 utils/label/ko.json 의 labelSettings.* (t() — utils/label/i18n.ts).
// 엔진이 돌려주는 경고(elementWarning)는 키+치환값이라 여기서 t() 로 문구로 바꾼다.
// 미저장 경고는 UnsavedChangesGuard (사이드 메뉴 이동 · 새로고침/창 닫기).
//
// 2026-12-29 정리
//   · 새 템플릿의 소유자 · "내 템플릿" 판정은 로그인 계정 id(myId) — 계정 행 조회 결과가 아니다
//   · 저장은 한 번에 하나(savingRef — 버튼 · Ctrl+S 공통), 저장 전에 규격 검사(templateSpecErrors)
//   · 공용 템플릿을 전용으로 바꿔 저장 · 공용 삭제는 확인을 받는다 (다른 계정에서 사라진다)
//   · 잠근 요소는 정렬 · 방향키 · Delete 키 · 속성 칸으로도 위치 · 크기가 바뀌지 않는다
//   · 요소가 이 템플릿 종류에서 채워지지 않는 필드를 가리키면 경고 (unboundFieldKeys)
//   · 저장 응답을 기다리는 동안 편집한 내용은 지킨다 (markSaved 에 보낸 순간의 draft 를 넘긴다)
//   · 토스트: 성공은 잠깐 보이고 닫히며, 오류는 × 를 누르거나 다음 안내가 뜰 때까지 남는다
//   · 인증서는 받아서 확인한 뒤 override.crt 로 저장 (세션이 끊기면 오류 본문이 그 이름으로 저장되던 문제)
//   · 정렬: 여러 개를 고르면 선택 전체를 감싸는 영역 기준 (잠긴 요소는 영역에는 들고 움직이지 않는다)
//   · 단축키는 글을 치는 칸(글자 · 숫자 입력, textarea, select, contenteditable)과 슬라이더에서는 받지 않는다
// ============================================================

const MIN_SCALE = 3;
const MAX_SCALE = 20;
/** 성공 토스트가 보이는 시간 — 오류 토스트는 자동으로 닫지 않는다 */
const TOAST_MS = 2600;

/** 인증서 받기 실패 사유 → 안내 문구 키 */
const CERT_FAILURE_KEY: Record<QzCertFailure, string> = {
  session: 'labelSettings.toast.certSession',
  missing: 'labelSettings.toast.certMissing',
  invalid: 'labelSettings.toast.certInvalid',
  network: 'labelSettings.toast.certNetwork',
};

/** 글자를 치는 입력 칸 — 체크박스 · 라디오 · 버튼 등은 단축키를 막지 않는다 */
const TEXT_INPUT_TYPES = new Set([
  'text', 'number', 'search', 'email', 'tel', 'url', 'password',
  'date', 'datetime-local', 'month', 'time', 'week',
]);

/**
 * 단축키를 넘겨야 하는 곳인가.
 *   글을 치는 칸: 방향키 · Delete · Ctrl+Z 가 칸 안의 동작이어야 한다.
 *   슬라이더(range): 방향키로 값을 바꾸므로 요소를 같이 움직이면 안 된다.
 */
const isTypingTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return target.type === 'range' || TEXT_INPUT_TYPES.has(target.type);
  }
  return false;
};

/** 새 템플릿 기본값 — 종류별로 실무에서 바로 쓸 만한 배치를 넣어 둔다 (name 은 현재 언어로) */
const newTemplate = (labelType: LabelType, name: string): LabelTemplate => {
  // 박스 라벨 — 50×70 스티커에 위치 + 바코드 (배치는 labelTypes.createBoxLabelLayout)
  if (labelType === 'box') {
    return {
      id: '',
      user_ids: null,
      name,
      description: null,
      audiences: ['adult'],   // 박스 라벨은 대상을 쓰지 않는다 (칼럼 기본값만 채운다)
      source: APP_LABEL_SOURCE,
      label_type: 'box',
      printer_lang: 'TSPL2',
      ...BOX_LABEL_PAPER,
      media: 'gap',
      layout: createBoxLabelLayout(),
      is_default: false,
    };
  }
  return productTemplate(labelType, name);
};

/** 상품 라벨(스티커 · 케어라벨)의 새 템플릿 */
const productTemplate = (labelType: LabelType, name: string): LabelTemplate => ({
  id: '',
  user_ids: null,
  name,
  description: null,
  // 기본은 성인(권장연령 없음). 키즈용은 기본정보 탭에서 대상을 바꿔 쓴다
  audiences: ['adult'],
  // 이 앱은 stock 출처 고정 (저장할 때도 서비스가 stock 으로 고정한다)
  source: APP_LABEL_SOURCE,
  label_type: labelType,
  printer_lang: 'TSPL2',
  width_mm: labelType === 'care' ? 30 : 40,
  height_mm: labelType === 'care' ? 40 : 30,
  gap_mm: 2,
  // 케어라벨은 보통 틈 없는 리본 → 연속 용지. 틈 설정으로 나가면 프린터가 멈춘다
  media: labelType === 'care' ? 'continuous' : 'gap',
  dpi: labelType === 'care' ? 300 : 203,
  layout:
    labelType === 'care'
      ? [
          // 케어라벨 — 긴 한글(상품명·소재)은 자동 줄바꿈으로 여러 줄 표기
          //   브랜드 칸은 넣지 않는다 — 이 앱은 인쇄 때 브랜드 값을 채우지 않는다 (필드 목록 = toLabelPrintItems)
          // 상품명·소재는 길이가 매번 달라서 "영역" 으로 잡는다 (넘치면 자동 축소)
          {
            ...createElement('text'),
            y_mm: 9,
            field: 'item_name',
            size_pt: 6,
            max_w_mm: 26,
            h_mm: textLinesHeightMm(6, 3, 300),
          },
          {
            ...createElement('text'),
            y_mm: 22,
            field: 'composition',
            size_pt: 6,
            max_w_mm: 26,
            h_mm: textLinesHeightMm(6, 2, 300),
          },
          { ...createElement('text'), y_mm: 32, field: 'recommanded_age', size_pt: 6 },
        ]
      : [
          // 브랜드 · product_no 는 이 앱이 채우지 않는 값이라 쓰지 않는다 (아래 줄은 옵션명)
          {
            ...createElement('text'),
            y_mm: 6,
            field: 'item_name',
            size_pt: 6,
            max_w_mm: 36,
            h_mm: textLinesHeightMm(6, 2, 203),
          },
          { ...createElement('barcode'), x_mm: 3, y_mm: 12, h_mm: 10 },
          { ...createElement('text'), y_mm: 25, field: 'option_name', size_pt: 6 },
        ],
  is_default: false,
});

interface Toast {
  msg: string;
  kind: 'ok' | 'err';
}

const LabelSettings: React.FC = () => {
  const { t } = useTranslation();
  const data = useLabelSettingsData();
  const draftApi = useTemplateDraft();
  const { draft, dirty } = draftApi;
  /** 로그인 계정 id — 템플릿 저장·삭제 권한 확인 (labelTemplateService) */
  const myId = getCurrentLabelAccount()?.id ?? '';

  // 목록 필터 (템플릿 보드의 "템플릿" 탭)
  const [filterUserId, setFilterUserId] = useState('');
  const [filterType, setFilterType] = useState<LabelType | ''>('');

  // 편집 상태 — 다중 선택 가능
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** 미리보기·경고·테스트 출력에 쓰는 샘플 값 (긴 데이터로 영역을 잡아 보는 용도) */
  const [sampleData, setSampleData] = useState<LabelData>(SAMPLE_LABEL_DATA);
  const [saving, setSaving] = useState(false);
  /** 저장 재진입 방지 — 버튼은 saving 으로 잠기지만 Ctrl+S · 이탈 가드 경로는 이 ref 로 막는다 */
  const savingRef = useRef(false);
  const [toast, setToast] = useState<Toast | null>(null);

  // 캔버스 보기 설정
  const [scale, setScale] = useState(8);
  const [showGrid, setShowGrid] = useState(true);
  const [snapMm, setSnapMm] = useState(0.5);
  const stageWrapRef = useRef<HTMLDivElement>(null);

  /** 선택이 정확히 1개일 때만 상세 속성을 보여준다 */
  const selectedEl = useMemo(
    () => (selectedIds.length === 1 ? draft?.layout.find((el) => el.id === selectedIds[0]) ?? null : null),
    [draft, selectedIds]
  );

  // ── 계정 정보 미리보기 값 — 템플릿에 실제 사업자가 지정돼 있으면 그 사업자의
  //    진짜 값(거래처명·아이디 등)으로 채운다. 그냥 "sample_user" 같은 임의 문구를
  //    보여주면 진짜 인쇄 결과와 다르게 보여서 혼란스럽다.
  //    지정된 사업자 배열이 실제로 바뀔 때만 갱신 — 요소를 옮기는 등 다른 편집으로
  //    draft 가 바뀔 때마다 사용자가 손으로 고친 계정 필드값을 덮어쓰지 않기 위해
  //    "내용"(userIdsKey) 을 의존성으로 쓴다 (배열 참조가 아니라).
  //    [기본값](resetSampleData) 도 같은 계정 값으로 다시 채운다.
  const assignedUserIds = draft?.user_ids;
  const userIdsKey = assignedUserIds && assignedUserIds.length > 0 ? assignedUserIds.join(',') : '';
  /** 미리보기에 채울 계정 — 공용이거나 아직 조회 전이면 null (임의 샘플 유지) */
  const sampleAccount = useMemo(() => {
    if (!userIdsKey) return null;
    const firstId = userIdsKey.split(',')[0];
    return data.users.find((u) => u.id === firstId) ?? null;
  }, [userIdsKey, data.users]);
  useEffect(() => {
    if (!sampleAccount) return;
    setSampleData((prev) => ({ ...prev, ...accountFieldsToLabelData(sampleAccount) }));
  }, [sampleAccount]);

  const resetSampleData = useCallback(() => {
    setSampleData({ ...SAMPLE_LABEL_DATA, ...accountFieldsToLabelData(sampleAccount) });
  }, [sampleAccount]);

  // ── 웹폰트 미리 받기 — 글꼴 드롭다운의 "(미설치)" 판정과 미리보기가 맞게 ──
  //    받아오면 래스터 버전이 올라가 경고·캔버스가 다시 계산된다.
  const rasterVersion = useRasterVersion();
  useEffect(() => {
    ensureFontsLoaded(WEB_FONTS);
  }, []);

  // ── 토스트 자동 닫기 — 성공만. 오류는 읽을 때까지 남긴다 (× · 다음 토스트가 바꾼다) ──
  useEffect(() => {
    if (!toast || toast.kind !== 'ok') return;
    const t = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);

  // ── 인증서(override.crt) 받기 — 머리 버튼 · 프린터 탭 공용 ──
  const handleDownloadCert = useCallback(async () => {
    try {
      await downloadQzCertificate();
      setToast({ msg: t('labelSettings.toast.certSaved'), kind: 'ok' });
    } catch (err) {
      console.error('인증서 받기 오류:', err);
      const reason: QzCertFailure = err instanceof QzCertDownloadError ? err.reason : 'network';
      setToast({ msg: t(CERT_FAILURE_KEY[reason]), kind: 'err' });
    }
  }, [t]);

  // ============================================================
  // 화면 맞춤 — 가운데 칸 크기에 맞춰 배율 계산
  // ============================================================
  //   맞출 템플릿을 인자로 받는다 — 템플릿을 새로 열 때 이 함수가 붙잡은 draft 는
  //   아직 직전 템플릿(첫 선택이면 null)이라, 연 템플릿을 직접 넘긴다 (2026-12-29)
  const fitTemplate = useCallback((tpl: Pick<LabelTemplate, 'width_mm' | 'height_mm'>) => {
    const box = stageWrapRef.current;
    if (!box || !(tpl.width_mm > 0) || !(tpl.height_mm > 0)) return;
    const availW = box.clientWidth - 60; // 눈금자 + 여백
    const availH = box.clientHeight - 60;
    if (availW <= 0 || availH <= 0) return;
    const next = Math.min(availW / tpl.width_mm, availH / tpl.height_mm);
    setScale(Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(next * 2) / 2)));
  }, []);

  /** 툴바 [화면 맞춤] — 지금 편집 중인 템플릿 */
  const fitToView = useCallback(() => {
    if (draft) fitTemplate(draft);
  }, [draft, fitTemplate]);

  // ============================================================
  // 템플릿 선택 / 새로 만들기 (미저장 확인)
  // ============================================================
  const confirmDiscard = useCallback(() => {
    if (!dirty) return true;
    return window.confirm(t('labelSettings.confirm.discard'));
  }, [dirty, t]);

  /** @returns 템플릿을 실제로 열었는지 — 취소하면 false (템플릿 보드가 탭을 그대로 둔다) */
  const pickTemplate = useCallback(
    (tpl: LabelTemplate): boolean => {
      if (tpl.id === draft?.id) return true;
      if (!confirmDiscard()) return false;
      draftApi.load(tpl);
      setSelectedIds([]);
      requestAnimationFrame(() => fitTemplate(tpl));
      return true;
    },
    [draft?.id, confirmDiscard, draftApi, fitTemplate]
  );

  /** @returns 새 템플릿을 실제로 열었는지 */
  const createTemplate = useCallback(
    (type: LabelType): boolean => {
      // 새 템플릿은 로그인 계정 전용으로 시작한다 (기본정보 탭에서 공용으로 바꿀 수 있다).
      // 로그인 id 가 없으면 만들지 않는다 — 말없이 공용으로 만들어지지 않게
      if (!myId) {
        setToast({ msg: t('labelSettings.toast.loginRequired'), kind: 'err' });
        return false;
      }
      if (!confirmDiscard()) return false;
      const tpl: LabelTemplate = {
        ...newTemplate(type, t(`labelSettings.newName.${type}`)),
        user_ids: [myId],
      };
      draftApi.load(tpl);
      setSelectedIds([]);
      requestAnimationFrame(() => fitTemplate(tpl));
      return true;
    },
    [myId, confirmDiscard, draftApi, fitTemplate, t]
  );

  // ============================================================
  // 요소 조작
  // ============================================================
  const handleElementsChange = useCallback(
    (entries: { id: string; patch: ElementPatch }[], commit: boolean) => {
      draftApi.patchElements(entries, { commit });
    },
    [draftApi]
  );

  const handleAdd = useCallback(
    (type: LabelElement['type']) => {
      if (!draft) return;
      const overrides: ElementPatch = {};
      // 텍스트는 처음부터 "영역" 으로 — 시작점에서 오른쪽 여백 2mm 까지, 높이 2줄
      if (type === 'text') {
        overrides.max_w_mm = Math.max(4, Math.round((draft.width_mm - 2 - 2) * 10) / 10);
        overrides.h_mm = textLinesHeightMm(8, 2, draft.dpi);
      }
      // 기본 필드(상품명 · 바코드)가 이 템플릿 종류에서 채워지지 않으면 그 종류의 첫 필드로 (박스 라벨 = 위치)
      const base = createElement(type);
      if (isBindable(base) && base.field) {
        const field = defaultFieldOf(draft.label_type, draft.source, base.field);
        if (field !== base.field) overrides.field = field;
      }
      const id = draftApi.addElement(type, overrides);
      if (id) setSelectedIds([id]);
    },
    [draftApi, draft]
  );

  const handleRemove = useCallback(
    (id: string) => {
      draftApi.removeElement(id);
      setSelectedIds((cur) => cur.filter((v) => v !== id));
    },
    [draftApi]
  );

  /** Delete 키 · 다중 선택 [삭제] — 잠긴 요소는 건너뛰고 선택에 남긴다 (목록의 × 는 한 줄씩 그대로 지운다) */
  const handleRemoveSelected = useCallback(() => {
    if (!draft || selectedIds.length === 0) return;
    const lockedIds = new Set(draft.layout.filter((el) => el.locked).map((el) => el.id));
    const removable = selectedIds.filter((id) => !lockedIds.has(id));
    if (removable.length === 0) return;
    draftApi.removeElements(removable);
    setSelectedIds(selectedIds.filter((id) => lockedIds.has(id)));
  }, [draft, draftApi, selectedIds]);

  const handleDuplicate = useCallback(
    (id: string) => {
      const newId = draftApi.duplicateElement(id);
      if (newId) setSelectedIds([newId]);
    },
    [draftApi]
  );

  const handleDuplicateSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    const newIds = draftApi.duplicateElements(selectedIds);
    if (newIds.length > 0) setSelectedIds(newIds);
  }, [draftApi, selectedIds]);

  /** 선택된 요소 (화면 순서) — 정렬 · 툴바 잠금 판정 */
  const selectedEls = useMemo(
    () => (draft ? draft.layout.filter((el) => selectedIds.includes(el.id)) : []),
    [draft, selectedIds]
  );
  /** 정렬로 움직일 수 있는 요소가 하나라도 있는가 (잠긴 것만 고르면 정렬 버튼이 잠긴다) */
  const canAlign = selectedEls.some((el) => !el.locked);

  /**
   * 정렬 — 하나만 고르면 라벨 기준, 여러 개면 선택 전체를 감싸는 영역 기준.
   *   잠긴 요소도 영역 계산에는 들어가지만 움직이지 않는다. 한 번의 되돌리기로 묶는다 (patchElements 1회).
   *   측정 상자(measureElement)는 회전 후 실제로 차지하는 자리라 x/y 는 그 상자와의 차이만큼 옮긴다.
   */
  const handleAlign = useCallback(
    (action: AlignAction) => {
      if (!draft || !canAlign) return;
      const boxes = selectedEls.map((el) => ({ el, box: measureElement(el, draft, sampleData) }));
      const multi = boxes.length > 1;
      const area = multi
        ? {
            left: Math.min(...boxes.map((b) => b.box.x_mm)),
            top: Math.min(...boxes.map((b) => b.box.y_mm)),
            right: Math.max(...boxes.map((b) => b.box.x_mm + b.box.w_mm)),
            bottom: Math.max(...boxes.map((b) => b.box.y_mm + b.box.h_mm)),
          }
        : { left: 0, top: 0, right: draft.width_mm, bottom: draft.height_mm };
      const round = (v: number) => Math.max(0, Math.round(v * 10) / 10);

      const entries = boxes
        .filter(({ el }) => !el.locked)
        .map(({ el, box }) => {
          let patch: ElementPatch;
          switch (action) {
            case 'left':
              patch = { x_mm: round(el.x_mm + area.left - box.x_mm) };
              break;
            case 'hcenter':
              patch = { x_mm: round(el.x_mm + (area.left + area.right - box.w_mm) / 2 - box.x_mm) };
              break;
            case 'right':
              patch = { x_mm: round(el.x_mm + area.right - box.w_mm - box.x_mm) };
              break;
            case 'top':
              patch = { y_mm: round(el.y_mm + area.top - box.y_mm) };
              break;
            case 'vcenter':
              patch = { y_mm: round(el.y_mm + (area.top + area.bottom - box.h_mm) / 2 - box.y_mm) };
              break;
            case 'bottom':
              patch = { y_mm: round(el.y_mm + area.bottom - box.h_mm - box.y_mm) };
              break;
          }
          return { id: el.id, patch };
        });
      draftApi.patchElements(entries);
    },
    [draft, canAlign, selectedEls, draftApi, sampleData]
  );

  // ============================================================
  // 저장 / 삭제 / 테스트 출력
  // ============================================================
  /** @returns 저장 성공 여부 — 이탈 가드(UnsavedChangesGuard)가 이동 여부를 판단한다 */
  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!draft) return false;
    // 저장 중 Ctrl+S · 이탈 가드가 또 부르면 새 템플릿이 두 번 insert 된다 — 진행 중이면 무시
    if (savingRef.current) return false;
    if (!draft.name.trim()) {
      setToast({ msg: t('labelSettings.toast.nameRequired'), kind: 'err' });
      return false;
    }
    if (!draft.audiences || draft.audiences.length === 0) {
      setToast({ msg: t('labelSettings.toast.audienceRequired'), kind: 'err' });
      return false;
    }
    // ── 규격 검사 (가로 · 세로 · 간격 · 농도 · 속도) — 틀린 칸을 모두 알린다 ──
    const specErrors = templateSpecErrors(draft);
    if (specErrors.length > 0) {
      setToast({
        msg: t('labelSettings.toast.invalidSpec', {
          list: specErrors.map((e) => t(e.key, e.params)).join(' / '),
        }),
        kind: 'err',
      });
      return false;
    }
    // ── 공용 → 내 계정 전용: 다른 계정에서 사라지므로 확인 (저장된 값 기준) ──
    const stored = draft.id ? data.templates.find((tpl) => tpl.id === draft.id) : null;
    if (stored && isSharedTemplate(stored) && !isSharedTemplate(draft)) {
      if (!window.confirm(t('labelSettings.confirm.unshare', { name: draft.name.trim() }))) return false;
    }

    savingRef.current = true;
    setSaving(true);
    // 보낸 순간의 draft — 응답을 기다리는 동안 편집했으면 markSaved 가 지금 내용을 지킨다
    const sent = { draft, generation: draftApi.loadGeneration() };
    try {
      const payload = {
        ...(draft.id ? { id: draft.id } : {}),
        user_ids: draft.user_ids,
        name: draft.name,
        description: draft.description ?? null,
        audiences: draft.audiences,
        label_type: draft.label_type,
        printer_lang: printerLangOf(draft),   // TSPL2 | ZPL — 빠뜨리면 편집기에서 골라도 저장이 안 된다
        width_mm: draft.width_mm,
        height_mm: draft.height_mm,
        gap_mm: draft.gap_mm,
        media: draft.media ?? 'gap',
        cutter: draft.cutter ?? 'off',
        dpi: draft.dpi,
        density: draft.density ?? null,
        speed: draft.speed ?? null,
        layout: draft.layout,
        is_default: draft.is_default,
      };
      const saved = await saveLabelTemplate(payload, myId);

      draftApi.markSaved(saved, sent);
      await data.reloadTemplates();
      setToast({ msg: t('labelSettings.toast.saved'), kind: 'ok' });
      return true;
    } catch (err) {
      console.error('템플릿 저장 오류:', err);
      // 저장은 됐고 기존 기본 해제만 실패 — 저장된 행으로 맞춰 둬야 다음 저장이 insert 를 또 하지 않는다.
      // 안내를 보이도록 false (이탈 가드는 이동하지 않는다)
      if (err instanceof LabelDefaultClearError) {
        draftApi.markSaved(err.saved, sent);
        await data.reloadTemplates();
      }
      setToast({
        msg: err instanceof Error ? err.message : t('labelSettings.toast.saveError'),
        kind: 'err',
      });
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [draft, draftApi, data, myId, t]);

  const handleDelete = useCallback(async () => {
    if (!draft?.id) return;
    // 공용 템플릿은 모든 계정이 쓴다 — 저장된 값 기준으로 공용이면 그 사실을 같이 묻는다
    const stored = data.templates.find((tpl) => tpl.id === draft.id) ?? draft;
    const confirmKey = isSharedTemplate(stored) ? 'labelSettings.confirm.deleteShared' : 'labelSettings.confirm.delete';
    if (!window.confirm(t(confirmKey, { name: draft.name }))) return;
    try {
      await deleteLabelTemplate(draft.id, myId);
      draftApi.load(null);
      setSelectedIds([]);
      await data.reloadTemplates();
      setToast({ msg: t('labelSettings.toast.deleted'), kind: 'ok' });
    } catch (err) {
      console.error('템플릿 삭제 오류:', err);
      setToast({
        msg: err instanceof Error ? err.message : t('labelSettings.toast.deleteError'),
        kind: 'err',
      });
    }
  }, [draft, draftApi, data, myId, t]);

  const handleTestPrint = useCallback(async () => {
    if (!draft) return;
    if (!draft.id) {
      setToast({ msg: t('labelSettings.toast.saveBeforePrinter'), kind: 'err' });
      return;
    }
    const printer = getLocalPrinter(draft.id);
    if (!printer) {
      setToast({
        msg: t('labelSettings.toast.printerNotSet', {
          name: draft.name,
          help: t('labelSettings.printer.help'),
        }),
        kind: 'err',
      });
      return;
    }
    // 프린터 해상도와 템플릿 해상도가 다르면 실제 크기가 달라진다 — 알고 찍게 한다
    const info = data.qzPrinters.find((p) => p.name === printer);
    if (info?.dpi && info.dpi !== draft.dpi) {
      const go = window.confirm(
        t('labelSettings.confirm.dpiMismatch', {
          printer,
          printerDpi: info.dpi,
          tplDpi: draft.dpi,
          dir: t(info.dpi > draft.dpi ? 'labelSettings.confirm.dpiSmaller' : 'labelSettings.confirm.dpiLarger'),
        })
      );
      if (!go) return;
    }
    // ── 단계마다 실패 원인을 따로 알린다 (명령 만들기 → QZ 연결 · 프린터 확인 → 전송) ──
    const fail = (key: string, err: unknown, params?: Record<string, string>) => {
      console.error('테스트 출력 오류:', err);
      const base = t(key, params);
      setToast({ msg: err instanceof Error ? `${base} (${err.message})` : base, kind: 'err' });
    };

    let bytes: Uint8Array;
    try {
      await preloadTemplateAssets(draft); // 이미지(세탁 기호)가 빠진 채 나가지 않게
      bytes = buildLabelJob(draft, sampleData, 1);   // printer_lang 에 따라 TSPL / ZPL
    } catch (err) {
      fail('labelSettings.toast.testBuildFailed', err);
      return;
    }

    // QZ 연결 + 이 PC 의 프린터 목록 (읽기 전용 — 실패해도 아무것도 찍히지 않는다)
    let names: string[];
    try {
      names = await listPrinters();
    } catch (err) {
      fail('labelSettings.printer.notRunning', err);
      return;
    }
    if (!names.includes(printer)) {
      setToast({ msg: t('labelSettings.toast.testPrinterMissing', { printer }), kind: 'err' });
      return;
    }

    try {
      await printRaw(printer, bytes);
      setToast({ msg: t('labelSettings.toast.testSent'), kind: 'ok' });
    } catch (err) {
      fail('labelSettings.toast.testSendFailed', err, { printer });
    }
  }, [draft, data, sampleData, t]);

  // ============================================================
  // 단축키
  // ============================================================
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = isTypingTarget(e.target);
      const mod = e.ctrlKey || e.metaKey;

      // 저장은 입력 중에도 받는다
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSave();
        return;
      }
      if (typing) return;
      if (!draft) return;

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) draftApi.redo();
        else draftApi.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        draftApi.redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'd' && selectedIds.length > 0) {
        e.preventDefault();
        handleDuplicateSelected();
        return;
      }
      if (e.key === 'Escape') {
        setSelectedIds([]);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length > 0) {
        e.preventDefault();
        handleRemoveSelected();
        return;
      }

      // 방향키 미세 이동 — 선택된 요소 전부 같이 움직인다
      const step = e.shiftKey ? 1 : 0.1;
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const d = delta[e.key];
      if (d && draft && selectedIds.length > 0) {
        e.preventDefault();
        const entries = selectedIds
          .map((id) => draft.layout.find((el) => el.id === id))
          .filter((el): el is LabelElement => !!el && !el.locked)
          .map((el) => ({
            id: el.id,
            patch: {
              x_mm: Math.max(0, Math.round((el.x_mm + d[0]) * 100) / 100),
              y_mm: Math.max(0, Math.round((el.y_mm + d[1]) * 100) / 100),
            } as ElementPatch,
          }));
        if (entries.length > 0) {
          draftApi.patchElements(entries, {
            key: `el:arrow:${selectedIds.slice().sort().join(',')}`,
          });
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    draft,
    draftApi,
    selectedIds,
    handleSave,
    handleDuplicateSelected,
    handleRemoveSelected,
  ]);

  // ── 요소별 경고 (규격 위반 · 글꼴 없음 · 라벨 밖) — 키를 현재 언어로 번역해 둔다 ──
  const warnings = useMemo(() => {
    const map = new Map<string, string | null>();
    if (!draft) return map;
    for (const el of draft.layout) {
      // 이 템플릿 종류에서 채워지지 않는 필드 — 인쇄하면 빈칸이라 다른 경고보다 먼저 보인다.
      // (편집기 전용 판정 — elementWarning 은 박스 라벨 인쇄 차단에도 쓰여서 거기에 넣지 않는다)
      const unbound = unboundFieldKeys(el, draft.label_type, draft.source);
      if (unbound.length > 0) {
        map.set(
          el.id,
          t('labelSettings.warn.unboundField', {
            fields: unbound.map((k) => t(`labelSettings.fields.${k}`, { defaultValue: k })).join(', '),
          })
        );
        continue;
      }
      const w = elementWarning(el, draft, sampleData);
      if (!w) {
        map.set(el.id, null);
        continue;
      }
      // clipped 는 "…pt 까지 줄였는데도" 를 먼저 번역해서 {{shrunk}} 로 끼운다
      const params = { ...(w.params ?? {}) };
      if (w.key.endsWith('.clipped')) {
        params.shrunk =
          params.shrunkPt != null ? t('labelSettings.warn.clippedShrunk', { pt: params.shrunkPt }) : '';
      }
      map.set(el.id, t(w.key, params));
    }
    return map;
    // rasterVersion: 웹폰트가 늦게 도착하면 "글꼴 없음" 경고를 다시 판정해야 한다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, sampleData, rasterVersion, t]);

  // ============================================================
  // 렌더링
  // ============================================================
  return (
    <div className="ls-layout">
      {/* 미저장 변경 — 사이드 메뉴 이동은 모달, 새로고침·창 닫기는 브라우저 경고 */}
      <UnsavedChangesGuard
        when={dirty}
        onSave={handleSave}
        message={'저장하지 않은 템플릿 변경이 있습니다.\n저장하지 않고 이동하면 편집한 내용이 사라집니다.'}
      />
      <div className="ls-main-content">
        <main className="ls-content">
          {/* ── 헤더 ── */}
          <header className="ls-header">
            <h1 className="ls-title">{t('labelSettings.title')}</h1>

            <div className="ls-header-right">
              {/* 새 인쇄 PC 설정용 — QZ Tray 에 신뢰시킬 인증서(override.crt).
                  qz-tray.exe 와 같은 폴더에 넣고 QZ Tray 를 재시작하면 허용 창이 안 뜬다 */}
              <button
                className="ls-btn-ghost ls-cert-link"
                onClick={handleDownloadCert}
                title={t('labelSettings.header.certTitle')}
              >
                {t('labelSettings.header.cert')}
              </button>
              {/* QZ 상태 — 꺼져 있으면 눌러서 다시 연결 (프린터 탭의 [프린터 다시 찾기] 와 같은 동작) */}
              {data.qzOk === false ? (
                <button
                  className="ls-qz-badge off ls-qz-retry"
                  onClick={data.refreshQz}
                  title={t('labelSettings.header.qzRetry')}
                >
                  {t('labelSettings.header.qzOff')} ↻
                </button>
              ) : (
                <span className={`ls-qz-badge ${data.qzOk ? 'ok' : ''}`}>
                  {data.qzOk ? t('labelSettings.header.qzOk') : t('labelSettings.header.qzChecking')}
                </span>
              )}

              {draft && (
                <>
                  {/* 삭제는 저장과 떨어뜨려 맨 앞에 — 구분선으로 나눈다 */}
                  {draft.id && (
                    <>
                      <span className="ls-header-sep" aria-hidden="true" />
                      <button className="ls-btn-danger" onClick={handleDelete}>
                        {t('labelSettings.header.delete')}
                      </button>
                      <span className="ls-header-sep" aria-hidden="true" />
                    </>
                  )}
                  {dirty && <span className="ls-dirty">{t('labelSettings.header.dirty')}</span>}
                  <button
                    className="ls-btn"
                    onClick={handleTestPrint}
                    disabled={!data.qzOk}
                    title={
                      data.qzOk
                        ? undefined
                        : t(data.qzOk === null ? 'labelSettings.header.testPrintChecking' : 'labelSettings.header.testPrintNeedQz')
                    }
                  >
                    {t('labelSettings.header.testPrint')}
                  </button>
                  <button className="ls-btn-primary" onClick={handleSave} disabled={saving}>
                    {saving ? t('labelSettings.header.saving') : t('labelSettings.header.save')}
                  </button>
                </>
              )}
            </div>
          </header>

          {/* ── 3분할 작업 영역 ── */}
          <div className="ls-workspace">
            {/* 왼쪽 — 템플릿 보드 + 요소 목록 */}
            <div className="ls-col ls-col-left">
              <TemplateBoard
                templates={data.templates}
                myId={myId}
                loading={data.loading}
                loadError={data.loadError}
                onRetryLoad={data.reloadTemplates}
                filterType={filterType}
                filterUserId={filterUserId}
                activeId={draft?.id || null}
                onFilterType={setFilterType}
                onFilterUser={setFilterUserId}
                onPick={pickTemplate}
                onCreate={createTemplate}
                draft={draft}
                onPatchTemplate={draftApi.patchTemplate}
                sampleData={sampleData}
                onSampleDataChange={setSampleData}
                onSampleDataReset={resetSampleData}
                qzOk={data.qzOk}
                qzPrinters={data.qzPrinters}
                onRefreshQz={data.refreshQz}
                onDownloadCert={handleDownloadCert}
              />

              {draft && (
                <ElementListPanel
                  layout={draft.layout}
                  selectedIds={selectedIds}
                  warnings={warnings}
                  onSelect={setSelectedIds}
                  onPatch={(id, patch) => draftApi.patchElement(id, patch)}
                  onRemove={handleRemove}
                  onDuplicate={handleDuplicate}
                  onReorder={draftApi.reorderElement}
                />
              )}
            </div>

            {/* 가운데 — 캔버스 */}
            <div className="ls-col ls-col-center">
              {!draft ? (
                <div className="ls-empty ls-empty-lg">{t('labelSettings.empty.pickTemplate')}</div>
              ) : (
                <>
                  <CanvasToolbar
                    onAdd={handleAdd}
                    scale={scale}
                    onScale={setScale}
                    onFit={fitToView}
                    showGrid={showGrid}
                    onShowGrid={setShowGrid}
                    snapMm={snapMm}
                    onSnapMm={setSnapMm}
                    canUndo={draftApi.canUndo}
                    canRedo={draftApi.canRedo}
                    onUndo={draftApi.undo}
                    onRedo={draftApi.redo}
                    canAlign={canAlign}
                    alignMulti={selectedEls.length > 1}
                    onAlign={handleAlign}
                  />

                  <div className="ls-stage-wrap" ref={stageWrapRef}>
                    <LabelCanvas
                      template={draft}
                      data={sampleData}
                      scale={scale}
                      showGrid={showGrid}
                      snapMm={snapMm}
                      selectedIds={selectedIds}
                      onSelect={setSelectedIds}
                      onElementsChange={handleElementsChange}
                    />
                  </div>

                  <div className="ls-canvas-foot">
                    {t('labelSettings.canvasFoot', { dpi: draft.dpi })}
                  </div>
                </>
              )}
            </div>

            {/* 오른쪽 — 선택 요소 속성 */}
            <div className="ls-col ls-col-right">
              {!draft ? (
                <div className="ls-panel ls-empty">{t('labelSettings.empty.pickTemplateFirst')}</div>
              ) : selectedIds.length > 1 ? (
                <div className="ls-panel">
                  <div className="ls-panel-title">
                    {t('labelSettings.multi.selected', { n: selectedIds.length })}
                  </div>
                  <div className="ls-hint">{t('labelSettings.multi.hint')}</div>
                  <div className="ls-multi-actions">
                    <button className="ls-btn-sm" onClick={handleDuplicateSelected}>
                      {t('labelSettings.multi.duplicate')}
                    </button>
                    <button className="ls-btn-sm ls-btn-danger-sm" onClick={handleRemoveSelected}>
                      {t('labelSettings.multi.delete')}
                    </button>
                  </div>
                </div>
              ) : selectedEl ? (
                <ElementPropsPanel
                  el={selectedEl}
                  template={draft}
                  data={sampleData}
                  warning={warnings.get(selectedEl.id) ?? null}
                  onPatch={(id, patch, opts) =>
                    draftApi.patchElement(id, patch, { key: opts?.key })
                  }
                />
              ) : (
                <div className="ls-panel ls-empty">{t('labelSettings.empty.selectElement')}</div>
              )}
            </div>
          </div>
        </main>
      </div>

      {/* ── 토스트 ── */}
      {toast && (
        <div className={`ls-toast ${toast.kind}`} role={toast.kind === 'err' ? 'alert' : 'status'}>
          <span className="ls-toast-msg">{toast.msg}</span>
          <button
            className="ls-toast-close"
            onClick={() => setToast(null)}
            aria-label={t('labelSettings.toast.close')}
            title={t('labelSettings.toast.close')}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
};

export default LabelSettings;
