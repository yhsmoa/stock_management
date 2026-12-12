# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 작업 규칙 (필수 준수)

이 프로젝트는 **현재 운영 중인 사이트**이므로 아래 네 가지 기준을 모든 코드 작성·수정 작업에 적용한다.

1. **시니어 개발자 기준으로 정확히 검증한다.** 요청받은 스크립트를 끝까지 읽고, 엣지 케이스·예외 경로를 빠짐없이 짚는다. "일반적인 경우는 동작함" 수준에서 작업을 마치지 않는다. 파일을 수정했다면 해당 변경이 불러올 수 있는 영향 범위(호출하는 쪽, 호출당하는 쪽, 데이터 흐름)를 반드시 확인한다.
2. **구조화가 필요한 부분은 구조화한다.** 한 파일·한 함수에 기능을 계속 쌓아 올리지 않는다. 페이지(`pages/`)가 비대해지면 `use*.ts` 훅이나 `components/<feature>/`로 분리하고, Supabase 호출은 `services/`로 끌어낸다. 기존 분리 패턴(예: `usePurchaseManagement.ts`, `purchaseService.ts`)을 따른다.
3. **섹션 단위 주석을 유지한다.** 이 코드베이스는 `// ═════…`, `// ── 소제목 ──` 스타일로 파일을 시각적 블록으로 나눈다. 새 코드를 추가할 때도 동일한 섹션 구분 주석을 달아 가독성을 유지한다. (주석 스타일 예: `src/server/prodServer.js`, `src/renderer/services/supabase.ts`.)
4. **임시방편·하드코딩 금지.** 매직 넘버·테스트용 고정 ID·"일단 동작하게 만드는" 우회는 운영 환경에서 그대로 문제가 된다. 사용자 키는 요청 헤더로, 설정값은 `theme.ts`/env로, 페이지네이션은 1000-row 루프 같은 기존 정석 패턴으로 처리한다. 지름길이 필요한 상황이면 코드로 몰래 넣지 말고 먼저 사용자에게 근거와 함께 확인받는다.
5. **Supabase 등 데이터 조회·수정·작업 시 1000건 limit 반드시 대응.** Supabase PostgREST는 한 번의 요청에 기본 1000행만 반환한다. 조회·수정·일괄 작업 스크립트를 작성할 때는 예외 없이 `.range(from, from+999)` 페이지네이션 루프(또는 그에 준하는 방식)로 전체 데이터를 처리해 단일 요청이 잘려 누락되는 일이 없도록 한다. 작업 착수 전에 요청자에게 **해당 테이블에 저장된 데이터가 몇 건인지** 먼저 확인한다 — 규모에 따라 배치 크기, 타임아웃, 중간 저장 전략이 달라지므로 건수를 모른 채로 구현하지 않는다. 기준 구현: `fetchCoupangItems`, `fetchCoupangReturns`, `fetchQBarcodesByUser` ([src/renderer/services/supabase.ts](src/renderer/services/supabase.ts)).

## Development commands

```bash
npm install                 # install deps (Windows: respects .npmrc which skips Electron download for CI)
npm run dev                 # Vite only, web-mode (http://localhost:5173) — uses Coupang proxy plugin
npm run dev:electron        # full Electron app: scripts/dev.js finds a free port from 5173, boots Vite, then launches Electron with VITE_DEV_SERVER_URL
npm run build               # Vite web build → dist/ (used by Railway)
npm run build:electron      # web build + electron-builder → release/ (Windows NSIS installer)
npm start                   # Node/Express prod server (src/server/prodServer.js) serving dist/ + Coupang proxy — this is what Railway runs
```

There is no lint or test script. `npm run typecheck` (`tsc --noEmit`, covers `src/` except `prodServer.js`) is the only static check — run it before committing. If you add checks, wire them into `package.json` scripts rather than inventing ad-hoc commands.

## Big picture

This app runs in **two deployment shapes from one codebase**: (1) a desktop Electron app for in-house use and (2) a Railway-hosted web app. The renderer (`src/renderer/`) is identical in both; only the host and the Coupang API proxy differ.

### The dual Coupang proxy (important gotcha)
Coupang Open API requires HMAC-SHA256 signatures and exposes the `SECRET_KEY`, so signing is done server-side. The exact same signing + endpoint logic exists **twice**:

- `src/server/coupangProxy.ts` — Vite plugin (`configureServer` middleware) used by `npm run dev` and `npm run dev:electron`.
- `src/server/prodServer.js` — Express app used by `npm start` on Railway.

When adding or changing a Coupang endpoint, update **both** files. Per-user keys (`x-coupang-access-key`, `x-coupang-secret-key`, `x-vendor-code`) are passed as request headers from the renderer — no env-var fallback. Base URL is `https://api-gateway.coupang.com`.

### Renderer architecture
- **Routing** (`src/renderer/App.tsx`) — React Router v6. `/login`, `/register` are public; everything else is wrapped in `<ProtectedRoute><Layout/></ProtectedRoute>`. `ProtectedRoute` reads the session from `localStorage['user']`; there is **no** Supabase Auth session integration — auth is bespoke against the `si_users` table.
- **Pages** (`src/renderer/pages/`) — one file per route, typically 300–800 lines. Some pages ship a companion `use*.ts` hook (`usePersonalOrder.ts`, `usePurchaseManagement.ts`) and a colocated `.css` file when inline styles aren't enough.
- **Services** (`src/renderer/services/`) — all Supabase reads/writes and Excel/PDF/barcode helpers live here. Pages should not call `supabase` directly; they call a service function. `supabase.ts` is the exception (it owns auth + shared lookup helpers like `getOrderUserId`, `fetchCoupangItems`).
- **Components** (`src/renderer/components/`) — `common/`, `inventory/`, `purchase/`, `shipment/`, `export/` folders group feature-specific pieces. `Layout.tsx` + `Sidebar.tsx` + `ProtectedRoute.tsx` are the app shell.
- **Styling** — design tokens in `src/renderer/styles/theme.ts` (import as `import { theme } from '.../styles/theme'`). Shared list-page chrome (title · search bar · toolbar · table · pagination) is the `purchase-*` classes in `pages/PurchaseManagement.css` — 사입관리 · 반출관리 · 재고관리 import it. Most component styling is inline `style={{}}` using `theme.*` tokens — follow that pattern rather than introducing a CSS framework.

### Supabase data model
All tables share the `si_` prefix and are queried via `@supabase/supabase-js` with anon key from `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`. Tables actually used by the code:

`si_users`, `si_stocks`, `si_coupang_items`, `si_coupang_returns`, `si_q_barcode`, `si_rg_items`, `si_rg_item_data`, `si_rg_views`, `si_shipment_list`, `si_shipment_scan`.

Most tables are keyed by `user_id` (= `si_users.id` UUID) so data is partitioned per logged-in user. Large reads page through in 1000-row batches (`.range(from, from+999)` in a loop) — see `fetchCoupangItems` for the canonical pattern.

`si_users.coupang_user_name` is the account's Coupang WING login ID, sent as `replyBy` when answering 고객문의 (`/cs/customer-inquiry`). Read it with `fetchCoupangUserName()` (always from DB — older login sessions in localStorage don't have the column).

`si_users` has a separate `order_user_id` column that maps to an external `purchase_agent.ft_users.id`. `getOrderUserId()` in `supabase.ts` handles localStorage caching of this lookup — reuse it rather than re-querying.

### Electron main/preload
`src/main/main.ts` is minimal: create a `BrowserWindow`, load `VITE_DEV_SERVER_URL` in dev or `dist/index.html` in prod. `preload.ts` exists but exposes no bridge — the renderer talks to Supabase and the Coupang proxy directly via HTTP. If you need IPC, you're adding it from scratch.

Electron is built separately via `scripts/build-electron.mjs` (called manually; the `build` script only produces the web bundle). `electron.vite.config.mjs` defines the CJS output for `dist-electron/`.

## Conventions in this codebase

- **Language**: UI copy, code comments, and commit messages are Korean. Follow suit — don't translate existing Korean comments to English when editing nearby code.
- **Commit style**: Conventional Commits in Korean (`feat:`, `fix:`, `refactor:`, `style:` + Korean summary). See `git log` for examples.
- **Path alias**: `@/*` → `src/*` (configured in `tsconfig.json` and `vite.config.ts`).
- **TypeScript**: `strict: true`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch` are all on. Don't silence them with `// @ts-ignore`; fix the underlying issue.
- **Env vars**: The renderer reads `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. The prod server uses `PORT`, plus `QZ_CERTIFICATE` / `QZ_PRIVATE_KEY` (라벨 인쇄 서명 — 아래 절) and `OPENAI_API_KEY` / `OPENAI_MODEL`(선택, 기본값은 `ai/inquiryReplyAi.js` 의 `DEFAULT_MODEL`) (고객문의 AI 답변 — 아래 절). The Vite dev server reads the same vars from `.env` (no `VITE_` prefix, so they never reach the browser). No other env vars — if you think you need one, check if a header-based per-user key (Coupang pattern) fits better.

### 고객문의 AI 답변 (2026-10-06)
`/cs/customer-inquiry` 표 우측 위 [AI 답변] → 미답변 행에 예상 답변 초안 → 담당자가 고쳐서 [확정] → 기존 답변 전송 경로로 쿠팡에 보낸다.
- **규칙서가 단일 기준**: `src/server/ai/customerInquiryGuide.md` — "이런 문의에는 이렇게" 템플릿 20묶음 + 톤 규칙 + 주문상태 분기 + 출력 JSON. 그대로 system prompt 에 들어간다. 답변 방식을 바꾸려면 이 파일만 고친다(서버 재시작 시 다시 읽음). 그룹 키는 `services/inquiryAiService.ts` 의 `INQUIRY_CATEGORY_LABELS` · 서버 `CATEGORY_KEYS` 와 셋이 같아야 한다.
- **서버**: 코어 `src/server/ai/inquiryReplyAi.js`(CJS, 검증·프롬프트·OpenAI 호출)를 개발 `src/server/aiProxy.ts` 와 운영 `prodServer.js` 가 공용으로 쓴다. 라우트 `POST /api/ai/inquiry-replies` 는 쿠팡 프록시처럼 **양쪽에** 있다. 10건씩 나눠 병렬 호출, 한 요청 최대 50건.
- **OpenAI 호출 규약 (2026-10 기준)**: Responses API `POST /v1/responses` (`instructions` + `input` + `text.format` json_schema strict + `reasoning.effort` + `store:false`). Chat Completions 는 구형이라 쓰지 않는다. 기본 모델 `gpt-6.1-sol`(현역: gpt-6-astra › gpt-6.1-sol › gpt-6-luna). 모델명은 자주 바뀌니 바꿀 때 https://developers.openai.com/api/docs/models 에서 현역 ID 를 확인한다.
- **화면 (디자인 v2, 2026-10-07)**: 문의 1건 = 카드 1장 — 왼쪽 168px 레일(날짜·주문·고객·보조 작업) | 본문(상품줄·질문 17px 볼드·답변·AI 초안). 색은 파랑 1개 + 앰버(담당자 확인) 1개, 칩은 테두리형. 전역 액션(새로고침·초안 모두 지우기·AI 답변 생성)은 헤더. 파일: 목록 `components/cs/CustomerInquiryList.tsx`, 초안 상태 `useInquiryAiDrafts.ts`, 박스 `InquiryAiDraftBox.tsx`(textarea 높이는 내용 줄 수에 맞춤), 스타일 `pages/CustomerInquiry.css`(.ci-, 토큰은 `.ci-page` 의 CSS 변수). 페이지 전체가 스크롤(Layout main 이 overflow hidden). 근거 문장 표시는 localStorage `cs_ai_show_reasoning`.
- 초안의 "처리 도와드렸습니다"는 담당자가 [확정] 전에 실제 취소/반품 접수를 해야 한다 → `requiredAction` 칩. `[담당자: …]` 자리표시가 남아 있으면 확정 버튼이 막힌다.
- 엔드포인트에 사용자 인증이 없다(앱 전체가 그렇다). 키 비용 보호가 필요하면 그때 헤더 검증을 넣는다.

### 라벨 출력 (내장 — QZ Tray)
라벨 양식 편집기(`/label-settings`, 사이드 메뉴 물류 › 라벨 설정)와 상품관리 [라벨출력] 모달이 이 앱 안에 있다. 원래 별도 서비스 label-service(Next.js, iframe)였는데 iframe 제약(저장소 분리·localhost 권한) 때문에 2026-09 에 옮겨 왔다 — label-service 는 아이엠몽 로켓용으로 남아 있고 **코드를 공유하지 않는 복사본**이다.
- **구조**: 엔진 `utils/label/` (labelTypes·labelRender·tspl·zpl·labelJob·qzTray·careSymbols·localPrinterMap), 문구 `utils/label/ko.json` + `i18n.ts`(`t()` — i18next 호출 모양만 흉내, 한국어만), 서비스 `services/labelTemplateService.ts`(템플릿·기록·계정) · `labelPrintService.ts`(인쇄) · `labelService.ts`(상품 행 → 인쇄 항목), 화면 `pages/LabelSettings.tsx` + `components/label-settings/*`, `components/label/*`(모달).
- **데이터**: 같은 Supabase 의 `label_templates`·`label_print_logs`. 이 앱은 `source='stock'` 만 읽고 쓴다(`APP_LABEL_SOURCE`) — 같은 표의 `rocket` 행은 label-service 것이니 건드리지 않는다. 권한 규칙(내 것+공용, `user_ids` 는 null 또는 [내 id], 기본 템플릿 그룹당 1개)은 서비스가 브라우저에서 강제한다(RLS 없음).
- **QZ 서명**: `/api/qz/cert`·`/api/qz/sign` 이 개발(`src/server/qzSignProxy.ts`)과 운영(`prodServer.js`) 두 곳에 있다 — 쿠팡 프록시처럼 **양쪽을 같이 고친다**. 인증서·키는 label-service 와 같은 값이라 인쇄 PC 의 `override.crt` 를 바꿀 필요가 없다.
- **프린터 지정**: 템플릿별로 이 PC 의 localStorage(`ls_local_printer_map_v1`). 라벨 설정 프린터 탭과 모달이 같은 값을 공유한다.
- **필드 규약**: `labelService.ts` 의 `toLabelPrintItems()` 가 만드는 data 키는 `SOURCE_PRODUCT_FIELDS.stock` 과 같아야 한다 — 바꾸면 양쪽을 같이 고친다.
- **사입관리 [라벨]**: 체크한 `si_rg_items` 행 → `services/purchaseLabelService.ts` 가 `vendor_item_id = si_coupang_items.option_id`(숫자 ID 만)로 상품관리 행을 찾아 같은 `toLabelPrintItems()` 로 변환 → `LabelPrintModal editableQty`(행별 장수 입력, 0장은 제외). 상품관리에 없는 행은 사입관리 값으로 채우고 출고코드는 비운다(모달 안내). 화면 상태는 `components/purchase/usePurchaseLabel.ts` — `usePurchaseManagement` 는 건드리지 않는다.
- **라벨 출력 › 상품라벨 (2026-12-12)**: `/label-print`(물류 › 라벨 출력 › 상품라벨 — '라벨 출력' 은 라벨 설정 바로 위의 묶음이고 아래에 상품라벨 · 박스라벨이 있다) — 스캔 칸(바코드 스캔 또는 입력 + Enter) → 스캔 목록(최신이 맨 위) → [라벨출력] 이 같은 `LabelPrintModal editableQty` 를 연다. 목록 규칙(순수 함수) `services/labelScanRules.ts` · 조회 `services/labelScanService.ts` · 훅 `pages/useLabelPrint.ts` · 화면 `pages/LabelPrint.tsx` + `LabelPrint.css`(.lpr-) + `components/label-print/ScanLabelInfoInput.tsx`. 목록은 화면 상태(라벨 정보 저장 말고는 DB 에 안 쓴다).
  - **스캔 값의 길**: ① 이 계정 상품에서 바코드로 찾는다 — 상품관리(`si_coupang_items.barcode`, 여러 행이면 옵션 ID 가 가장 작은 행) → 없으면 사입관리(`si_rg_items.barcode`) → 옵션 ID 로 상품관리 행(`purchaseLabelService.toSourceItem` — 사입관리 [라벨] 과 같은 값). 쿠팡 S바코드(`S` + 숫자)는 대부분 여기서 끝난다. ② 못 찾은 값: S바코드면 '상품 없음', 아니면 주문번호로 보고 표 오른쪽 위 **[주문번호 변환]** 을 기다린다. ③ 변환 = 주문 DB `ft_order_items` 에서 `product_no`(주문번호, `BZ-261211-0001` 꼴) 또는 `item_no`(품목번호, `…-A01`)로 바코드를 찾고 ①을 다시 한다. 조회 키는 대문자로 맞춘다.
  - **세트 주문**은 한 주문번호에 구성품 행이 여러 개다 — 바코드가 모두 같으면 그 바코드, 서로 다르면 정하지 않는다('바코드 여러 개' — 품목번호나 바코드로 스캔). 주문 없음 · 주문에 바코드 없음도 줄 상태로 남는다(다시 누르면 그 줄들만 다시 변환).
  - 상품이 이 계정에 없으면 이름을 모르는 채로 찍지 않는다(주문 DB 의 이름으로 채우지 않는다 — 어느 화면에서 찍어도 같은 라벨). 출력 조건은 다른 라벨 화면과 같고, [라벨출력] 을 누를 때 상품 · 라벨 정보를 새로 읽는다.
  - 조회가 끝나기 전에 줄이 지워질 수 있어 결과는 줄 번호(`id`)로만 반영한다(+ 같은 값으로 '찾는 중' 인 줄 — `patchLookupResult`). 조회 실패 줄은 [다시] 또는 같은 값을 다시 스캔.
  - **스캔 방식 (2026-12-12)**: 제목 옆 [모으기 | 순서대로], 이 브라우저에 기억(localStorage `label_print_scan_mode`, 기본 모으기). **모으기** = 같은 스캔 값은 수량 +1 하고 맨 위로, 인쇄는 표 순서(위 → 아래 = 최근에 스캔한 값부터)이고 같은 바코드의 줄은 한 항목으로 합친다(`mergeLabelItemsByBarcode`). **순서대로** = 스캔마다 새 줄(수량 1), 맨 앞 '순번' 열, 인쇄는 스캔 순서(순번 1 = 맨 아래부터)이고 합치지 않는다(줄 하나 = 모달 항목 하나). 같은 값을 또 스캔하면 끝난 줄의 결과를 복사하고 찾는 중이면 그 결과를 같이 받는다(조회는 한 번). 순서대로 → 모으기 로 바꾸면 있는 줄을 모으기 규칙으로 합치고(`collectScanRows`), 반대는 있는 줄을 그대로 둔다. 성인 · 키즈는 양식(템플릿)이 달라 `planJobs` 가 작업을 나누므로 섞이면 양식 안에서만 순서가 지켜진다(모달에 안내).
  - **빠진 라벨 정보 바로 저장 (2026-12-12)**: 상품을 찾았는데 혼용률(키즈면 + 권장연령)이 없는 바코드는 그 바코드의 첫 줄 아래에 입력 칸 + [저장](Enter). 값은 스캔 조회(`buildScanLabelItems` → `applyLabelInfo`)가 이미 읽은 것이라 따로 조회하지 않는다. 저장 = `productLabelInfoService.saveMissingLabelInfo` — 그 바코드의 `si_item_info` 를 다시 읽어 **빈칸만** 쓴다(그사이 생긴 값은 덮지 않음, 행이 없으면 새 행, 보내는 칸만 바뀐다). 안내 문구(`isRealComposition` 아님) · 빈 값 · 바코드처럼 생긴 값은 저장하지 않는다. 저장하면 같은 바코드의 모든 줄에 싣는다(`applySavedLabelInfo`). 같은 상품의 다른 옵션으로 퍼뜨리지 않는다. 입력 칸에 포커스가 있을 때 스캐너로 찍으면 빠르게 이어 들어온 글자(6자 이상 · 30ms 안 간격 — `scannerBurstLength`)를 떼어 스캔으로 넘기고 스캔 칸으로 돌아간다.
- **라벨 출력 › 박스라벨 (2026-12-12)**: `/label-box` — 위치 글자 + 그 값 그대로의 바코드 라벨. 주문 관리(1688-invoice) [재고] › [위치라벨] 을 이 앱에 맞춰 옮겼다(코드는 공유하지 않는 복사본). 위치 규칙 `services/boxLabelCodes.ts`(순수 함수) · 조회 · 인쇄 `services/boxLabelService.ts` · 훅 `pages/useBoxLabel.ts` · 화면 `pages/BoxLabel.tsx` + `BoxLabel.css`(.bxl-) + `components/box-label/BoxLocationGroupCard.tsx`.
  - **라벨 종류 `box`**(`LabelType` — 'care' · 'barcode' · 'box'): 상품이 아니라 값 하나를 찍는 종류(`isValueLabelType`). 고를 수 있는 필드는 `BOX_FIELDS`(`location`) + 계정 정보 — 편집기는 `dataFieldsOf(종류, 출처)` 로 필드 목록을 정하고, 대상(성인/키즈) 칸을 숨긴다. `pickTemplate` 은 대상을 안 주면 대상으로 거르지 않는다. 상품 라벨 창(`LabelPrintModal`)은 'barcode' · 'care' 만 찾으므로 박스 라벨이 섞이지 않는다. DB `label_templates.label_type` 에는 CHECK 제약이 없다.
  - **템플릿**: 라벨 설정 [+ 박스 라벨] = 50×67.5 가로 배치(`createBoxLabelLayout` — 두 요소 270° 회전, 위 = 위치 글자 · 아래 = Code128 바코드). hilili 전용 기본 템플릿 1개를 넣어 두었다(`docs/sql/2026-12-12_label_templates_hilili_box_label.sql`). 다른 계정은 템플릿이 없으면 화면이 [라벨 설정] 으로 안내하고 [인쇄] 가 잠긴다.
  - **'있는 위치' = 이 계정 `si_stocks.location` 고유값** — 위치를 따로 등록하는 표가 없다(1688 의 위치 등록 · 삭제는 옮기지 않았다). 앞부분이 같고 끝이 숫자인 위치 2개 이상은 한 묶음(H01 ~ H60), 나머지는 '그 밖의 위치'. 묶음마다 [모두 선택] · 다음 번호 n개 [새로 담기](가장 큰 번호 다음부터, 자릿수 유지).
  - **번호 넣기**: 쉼표 · 줄바꿈으로 여러 개(띄어쓰기는 위치 안에 들어갈 수 있어 나누지 않는다 — `BO 3-7`), `~` 로 이어진 번호(`H61~H70` · `H61~70`). 글자는 적힌 그대로 두되 재고에 대소문자만 다른 위치가 있으면 재고의 글자로 맞춘다. 하나라도 읽지 못하면 아무것도 담지 않는다. 한 번에 200개(`BOX_LABEL_LIMIT`), 위치마다 1 ~ 10장.
  - **인쇄**: 프린터(이 PC · 템플릿별 — 화면 오른쪽 `PrinterAssignPanel`) 확인 → 템플릿의 바코드가 못 찍는 위치(한글 · 라벨 밖으로 넘침 — `elementWarning`)가 하나라도 있으면 한 장도 안 찍음 → `buildLabelBatch` → QZ. 번호순으로 찍고 `label_print_logs` 에는 남기지 않는다(상품 기록 표). 성공하면 담긴 목록을 비운다.
- **혼용률 (라벨 `composition`, 2026-10-20 연결)**: 출처 우선순위 ① 아이템관리 › 상품정보(`/item-info`, `si_item_info.composition`, 바코드 기준) 직접 입력값 ② 쿠팡 고시정보 "제품 소재"/"소재"(`si_coupang_items.composition`, [상세 받기] 때 저장). `toLabelPrintItems` 가 ②를 싣고 `applyLabelInfo`(예전 이름 `applyManualComposition`)가 ①과 권장연령을 싣는다 — 두 라벨 화면(상품관리 [라벨출력] · 사입관리 [라벨])이 같이 부른다. 어린이제품 고시정보에는 "제품 소재" 항목이 없어(항목 이름이 "재질") 키즈 혼용률은 사실상 ①뿐이다. "상세페이지 참조" 같은 안내 문구는 혼용률로 쓰지 않는다(`coupangNotices.isRealComposition`).
  - ①은 2026-10-20 에 작업 엑셀(`NEW_업로드_완성본` — 시트 작업리스트BZ = immong, BO = sulon, D열 상품명 → I열 제품소재)로 일괄 채웠다(immong 5,805 · sulon 10,971 바코드). 상품명 매칭: DB 이름의 `_숫자`/`-숫자` 뒤 이름이 엑셀 상품명과 같으면 일치, 아니면 낱말 단위 포함("오리아나" ⊂ "PT-오리아나SB_30", "프리미" ⊄ "프리미엄"). `model_name` 에 엑셀 상품명이 들어 있다. 같은 이름에 소재가 둘 이상 동률이면 넣지 않았다.
- **성인/키즈 · 출력 조건 (2026-11-26)** — 규칙은 `services/labelInfoRules.ts` 한 곳(`resolveLabelInfo`). 목록의 🖨 잠금 · [라벨] 탭 · 인쇄 직전 확인이 같은 함수를 쓴다.
  - **키즈** = 쿠팡 고시정보 분류가 `어린이제품` 이거나 권장연령이 입력된 상품. 분류는 `si_coupang_items.notices` 첫 항목의 `category` — DB 칼럼이 아니라 조회할 때 `notice_category:notices->0->>category` 로 꺼낸다(JSON 전체를 받지 않는다). 상품명(아동·여아…)으로는 가르지 않는다("공용"·"가족" 으로 시작하는 키즈, "부츠컷" 같은 오판).
  - **출력 조건**: 성인 = 혼용률 / 키즈 = 혼용률 + 권장연령. 빠지면 찍지 않는다 — 🖨 는 흑백으로 잠기고, 선택 › [라벨출력] · 사입관리 [라벨] 은 그 항목을 빼고 안내한다(`splitPrintableLabelItems` · `blockedLabelSummary`). 순서는 `toLabelPrintItems → applyLabelInfo → splitPrintableLabelItems`.
  - **권장연령** = `si_item_info.recommended_age`(바코드 기준, 라벨 data 키는 `recommanded_age`). 키즈 상품은 옵션명의 숫자 사이즈로 자동 입력한다 — 120 5-7세 · 130 7-9세 · 140 9-11세 · 150 11-12세 · 160 12-14세(아이엠몽 로켓 `compAge.js` 와 같은 표), 범위는 큰 숫자, cm 허용, mm(신발) · 표에 없는 숫자는 넣지 않는다. `recommendedAgeService.fillRecommendedAges` — **빈칸만**, 상품 상세를 받을 때마다(`syncProductDetails` 끝) 그 상품들에 대해 돈다. 계정 전체를 한 번에 훑는 조건 조회는 timeout 이 나서 항상 등록상품 ID 묶음으로 읽는다.
  - **직접 고치기**: 일반판매자 상품 상세 패널 **[라벨] 탭**(`CoupangProductLabelTab` · `productLabelInfoService`) — 바코드 있는 옵션마다 혼용률(직접 입력, 비우면 쿠팡 값) · 권장연령. 아이템관리 › 상품정보(`/item-info`)와 같은 표다.
  - sulon 은 2026-11-26 에 8,028 바코드를 채웠다(기존 행 7,820 + 새 행 208 — 새 행은 혼용률이 비어 있다). 그날 sulon 바코드 13,334 개 기준: 출력 가능 9,988 · 성인 혼용률 없음 2,730 · 키즈 권장연령 없음 408(표에 없는 사이즈 · FREE · 신발) · 키즈 혼용률 없음 214. immong · hilili 는 채우지 않았다 — hilili 는 성인 구두가 어린이제품으로 등록돼 있다(쿠팡 등록 오류, 사이즈가 표에 없어 자동 입력은 안 된다).
- **혼용률 채우기(주문내역) (2026-12-12)**: 상품관리 상세 카드의 [상세 받기] 옆 버튼. 로그인 계정의 바코드 중 혼용률이 없는(직접 입력값 · 쿠팡 값 모두 `isRealComposition` 아님) 것을 주문 DB `ft_order_items.composition` 으로 채워 `si_item_info.composition` 에 **빈칸만** 쓴다(행이 없으면 새 행, 저장 순간에도 빈칸일 때만). 규칙 `services/compositionFillRules.ts`(순수 함수) · 조회 · 저장 `services/compositionFillService.ts` · 화면 `components/coupang/useCompositionFill.ts` + `CoupangCompositionFillModal.tsx`.
  - ① 자기 바코드의 주문 값 — 주문 행 `barcode` = 바코드 또는 `vendor_option_id` = 옵션 ID, 여럿이면 가장 최근(`created_at`), trim 만. ② 없으면 같은 상품 묶음(등록상품 ID · 노출상품 ID(숫자만 — 칸 밀린 행 때문) · 바코드 중 하나라도 같으면 연결)의 값 — 출처는 다른 옵션의 실제 혼용률(직접 → 쿠팡)과 ①의 주문 값. 갈리면 바코드 수가 많은 값, 동률이면 최근 값(대소문자 · 공백만 다른 값은 한 표로 센다).
  - 누르면 계산만 해서 건수(없는 바코드 · 주문에서 찾음 · 같은 상품에서 퍼뜨림 · 못 찾음)를 보여 주고 [저장] 을 눌러야 쓴다. 주문 DB 미설정 · `order_user_id` 없음이면 사유를 알리고 멈춘다. 주문 행은 계정 전체(혼용률 있는 것)를 1000행씩, 상품 옵션은 권장연령처럼 등록상품 ID 묶음으로 읽는다(item_id 없는 행은 빠진다).
- **스티커 양식 (2026-11-26)**: stock 스티커 라벨은 설온 50×70(TSPL) · 아이엠몽 60×80(ZPL) 각각 성인 · 키즈가 있다. 아이엠몽 2종은 로켓(source='rocket') 양식을 복사했다 — 기록 `docs/sql/2026-11-26_label_templates_immong_stock_sticker.sql`. 로켓과 다른 점은 상품명 요소뿐(로켓 `item_name` 은 옵션 포함, 여기는 `{item_name}, {option_name}`). 상품명 요소의 **모델명 배지**(`model_badge` — 첫 콤마 앞 마지막 단어가 영문+숫자면 검정 상자 + 흰 글씨, `labelRender.findModelBadge`)는 label-service 에서 그 부분만 옮겼다(아이콘 · skipErrors 등 나머지 차이는 안 옮김).
- **명령 언어**: 템플릿의 `printer_lang`(TSPL2/ZPL)이 프린터 기종과 맞아야 한다. BIXOLON(BPL-Z)에 TSPL 을 보내면 라벨 대신 프린터 정보 문구가 찍힌다.
- **진단**: 상품관리 URL 에 `?labelDebug=1` 을 붙이면 모달에 "인쇄 명령 저장" 버튼이 생긴다 (인쇄하지 않고 바이트를 파일로).

### 상품관리 — 쿠팡 일반상품 (2026-10-20)
`/coupang`(채널 › 쿠팡관리 › **일반판매자 상품** — 메뉴·제목 이름, 코드·문서에서는 여전히 '상품관리')는 쿠팡 상품을 **한 목록**에 보여 주고 상품마다 전체(로켓 + 일반) · 일반 · 로켓그로스를 구분한다. 2026-10-20 에 엑셀 전용 화면을 Open API 동기화 기반으로 전면 재작성했다 (디자인 시안: Claude Design 캔버스).
- **구조**: 타입 `types/coupangProduct.ts` · 서비스 `services/coupangProductService.ts`(조회·동기화·변경·엑셀) · 훅 `pages/useCoupangManagement.ts` · 화면 `components/coupang/*` + `pages/CoupangManagement.tsx` · 스타일 `pages/CoupangManagement.css`(.cp-, 토큰은 `.cp-page`) · 속도 제한 큐 `utils/rateLimitQueue.ts`(초당 5회 — `purchaseService.fetchDetailsFromApi` 의 인라인 큐와 같은 규칙, 그쪽은 아직 안 옮김).
- **데이터는 기존 `si_coupang_items`** (옵션 1행, PK option_id). 라벨·Q반품·출고·재고·입고·사입 라벨·홈 별점이 이 표를 읽어서 새 표를 만들지 않았다. 2026-10-20 추가 칼럼: `channel`('MP' 일반 / 'RG' 로켓, null 이면 바코드 유무로 판단 — 실측: 바코드 있는 행 = 전부 RG 옵션), `img_url`, `delivery_charge_type/delivery_charge/free_ship_over_amount`, 출처별 시각 `detail_synced_at`·`status_checked_at`·`app_changed_at`·`excel_synced_at`. SQL 은 `docs/sql/2026-10-20_*.sql`(칼럼 · 인덱스).
- **동기화 3단계**: ① [목록 받기] = 일반 목록(`/api/coupang/mp-products`, `businessTypes` 없음 → `registrationType NORMAL` 상품만, **옵션 없음**) + 로켓그로스 목록(`fetchAllRgProducts`, 하이브리드 상품은 `items[].marketPlaceItemData`(대문자 P) 로 일반 옵션 ID 가 같이 온다) → 옵션 행 upsert(바뀐 행만, `defaultToNull:false` 로 다른 칼럼 유지). 행이 없는 일반 상품·처음 들어온 RG 상품은 이어서 상세를 받는다. 쿠팡 목록에 없는 상품은 지우지 않는다(보고만). ② [상세 받기] = 상품당 1회 `rg-product/:id`(같은 seller-products 엔드포인트). 순수 일반은 `items[]` 가 평평하고, 하이브리드는 `items[].marketplaceItemData`(소문자 p) / `rocketGrowthItemData` + 배송은 `marketplaceShippingAndReturnInfo`. 바코드는 API 값이 비어 있지 않을 때만 쓴다(엑셀 값 보존). 범위는 "미수신·판매중 상품만 / 미수신 전체". ③ [판매상태] = 옵션당 1회 `vendor-item-inventory`. 전체는 수만 회라 **엑셀이 빠르다** — 화면은 선택 행·오래된 순 500개만.
- **고시정보 (2026-10-20)**: [상세 받기] 가 옵션마다 `notices`(jsonb, `[{category,name,content}]` — null = 미수신, [] = 없음)와 `composition`(혼용률)을 저장한다(`services/coupangNotices.ts`, SQL `docs/sql/2026-10-20_si_coupang_items_notices.sql`). 목록 · 내보내기는 고시정보 JSON 을 읽지 않는다(`ROW_COLUMNS` — 7.8만 행이면 수십 MB). 상세 패널 [정보] 탭이 상품 1개만 `fetchProductNotices` 로 받는다. 이 기능 전에 상세를 받은 상품은 [상세 받기] › "고시정보 받기" 범위로 다시 받는다.
- **끊겼을 때 · 진행률 (2026-10-20)**: 상세는 상품마다 받는 즉시 저장 → 창을 닫아도 받은 것은 남고, 미수신 · 고시정보 없는 범위로 다시 누르면 남은 것만 받는다. 목록은 쿠팡 목록 전체를 메모리로 받은 뒤 저장하므로 그 단계(1~2분)에서 끊기면 다음엔 목록부터 다시 받는다(바뀐 행만 저장). [중단]은 목록 단계에서도 바로 멈춘다 — `syncProductList`·`fetchAllMpProducts`·`fetchAllRgProducts` 가 signal 을 받아 페이지 사이에서 `throwIfAborted`, 진행 중인 요청은 fetch signal 로 끊는다(예전엔 목록 단계가 signal 을 안 받아 [중단]해도 목록을 끝까지 받았다). 목록 받기 중 끊긴 새 상품 상세는 다음 목록 받기에서 '새 상품'이 아니라서 [상세 받기] › 미수신으로 이어진다. 실행마다 `si_coupang_sync_runs`(SQL `docs/sql/2026-10-20_si_coupang_sync_runs.sql`, `services/coupangSyncRunService.ts`)에 시작 · 진행(3초마다) · 끝을 남겨 카드 맨 아래에 보여 준다 — `running` 인데 2분 넘게 갱신이 없으면 '끊김'. 다른 창에서 진행 중이면 동기화 버튼을 잠그고 5초마다 다시 읽는다. 진행 중 창을 닫으려 하면 브라우저가 묻는다. 상품 1개 다시 받기는 기록하지 않는다.
- **엑셀은 보조**: WING 가격/재고 엑셀(`price_inventory`, 3행 머리글·4행부터, A~O)로 가격·재고·판매상태·승인상태를 한 번에 반영한다. 기존 행은 분류·비고·시즌·채널을 건드리지 않고 새 행에만 분류 '출고'(예전엔 매번 '출고'로 덮어썼다 — 2026-10-20 수정). 상세정보 엑셀(Catalog Template)은 안 쓴다. 판매수량(`sales_data`)은 API 에 없고 앱도 안 쓴다.
- **변경 작업**(판매가·재고·할인율 기준가·판매 재개/중지)은 쿠팡 API 가 성공한 옵션만 DB 를 고치고 `app_changed_at` 을 기록. 판매가는 10원 단위, 한 번에 50% 초과 인하·100% 초과 인상은 `forceSalePriceUpdate` 체크가 있어야 간다.
- **목록 = 상품 단위 페이지 (커서)**: `fetchProductPage` 가 ① 필터에 맞는 행의 `item_id` 만 훑어 상품 50개(`PRODUCTS_PER_PAGE`)를 고르고 ② 그 상품들의 옵션 행을 받는다. 다음 페이지는 `item_id < 마지막 ID`(text 비교 — 정렬도 text 라 일치). 페이지 번호 건너뛰기는 없고 이전/다음만(훅의 커서 스택). 옵션 100행씩 자르던 예전 방식은 한 상품이 두 페이지에 걸쳐 접기가 안 돼서 바꿨다. 상품은 기본 접힘(옵션을 겨냥한 검색 — 옵션 ID·바코드·상품코드 — 은 펼쳐서), 같은 페이지 다시 읽기는 펼침 유지. 옵션은 `components/coupang/optionSort.ts` 순(색상끼리 · S→M→L→XL→2XL · FREE 뒤).
- **상품 수정 (2026-10-20, 계획 `docs/plan-coupang-product-edit.md`)** — 쿠팡 규칙대로 세 묶음:
  ① **즉시 반영(옵션)** 판매가·기준가·재고·판매상태 = 목록 칸 클릭(`CoupangInlineCell` · 훅 `applyInline` → `applyChanges` 1건). 칸 잠금 규칙은 `components/coupang/editRules.ts` 한 곳(승인완료 아닌 상품 · 로켓 재고). 로켓 옵션의 판매가·기준가·판매 중지/재개는 문서에 없지만 운영 시험으로 통하는 것을 확인했다(2026-10-20, `RG_OPTION_DIRECT_EDIT = true`). 가격 규칙(10원 단위 · -50%~+100%, 넘으면 강제 적용 확인)은 `priceRules.ts` — 선택 모달과 공용.
  ② **즉시 반영(상품 배송·반품)** = `PUT /api/coupang/seller-product-partial` (쿠팡 `seller-products/{id}/partial`, 허용 필드 `PARTIAL_UPDATE_FIELDS` 는 프록시 양쪽에 같은 목록). 임시저장·승인대기 상품은 쿠팡이 거절. 하이브리드는 일반 쪽만, 로켓 전용은 배송 정보가 없다.
  ③ **재승인(상품 전문)** = `PUT /api/coupang/seller-product`. 저장 직전에 상세를 **다시 받아** 바꾼 칸만 덮어쓴 전문을 보낸다(`mergeProductEdits` — 옵션은 등록옵션 ID 로 맞추고, 못 찾으면 멈춤). `requested:true` 로 승인요청 자동, 프록시가 `vendorId` 를 헤더 값으로 고정. 쿠팡은 임시저장 → 승인대기중 → (자동 승인이면) 승인완료 를 1초 안에 지나가기도 해서(실측: 노출상품명 변경이 즉시 승인), 임시저장을 지날 때까지 최대 ~10초 상태를 다시 본 뒤 상세를 저장한다. 수정 중에도 기존 승인본은 계속 판매된다(실측). **로켓·하이브리드 상품**은 `additionalInformationForRocketGrowth.legalAgreement='AGREE'` 가 없으면 쿠팡이 "로켓그로스 입고 불가 조건을 확인하시고 동의해주세요" 로 거절한다(실측) — 약관 동의라 자동으로 넣지 않고, 폼의 동의 체크를 사용자가 직접 해야 보낸다(`rocketGrowthAgreement`, 요청마다 해제). 화면은 상세 패널 [수정] 탭(`CoupangProductEditForm` · `useCoupangProductEdit` · `services/coupangProductEditService.ts`).
  바꿀 수 없는 값: 카테고리 · 상품상태 · 묶음정보 · 승인된 옵션 삭제. 이미지·상세 콘텐츠·고시정보·출고지/반품지 코드는 아직 안 만들었다(편집기 규모).
- **규모 주의**: immong 계정 옵션 78,012 · 상품 16,290 (하이브리드 5,387). 한 화면에서 count 쿼리를 동시에 10개 넘게 보내면 Supabase statement timeout 이 난다 → 페이지 → 요약 → 건수 **순서대로** 받는다. 쿠팡은 **등록 IP(Railway)만** 받으므로 로컬 dev 에서 쿠팡 호출은 403 — 새 프록시 경로는 배포 후에만 확인할 수 있다.
- 사입관리 [바코드 동기화]와 같은 상세 응답을 쓰므로, 하이브리드 상품은 한 호출로 `si_rg_items` 와 `si_coupang_items` 를 같이 채울 수 있다 — 아직 합치지 않았다(각자 호출).
- **화면 정리 · 속도 (2026-11-26)**:
  - 머리 = 제목 오른쪽에 설명 한 줄. 동기화 카드는 **한 줄**(단계 · 값 · 상태 문구 · 버튼, 줄인 내용은 title) — `CoupangSyncCards`. 목록 요약(페이지 · 상품 수 · 옵션 수)은 필터 줄의 승인 칩 오른쪽(`CoupangFilterBar`), 모두 펼치기/접기는 표 머리 첫 칸. 표에서 분류 열 · 행 삭제를 뺐다 — 분류(`package_type`, 출고 · 쉽먼트 화면이 읽는다)는 선택 › [분류 · 비고] 와 분류 엑셀로만 바꾼다.
  - **옵션 줄 🖨** = 모달 없이 라벨 스티커 1장(`labelPrintService.quickPrintLabels` — 모달과 같은 `pickTemplate` 기본 템플릿 + 이 PC 프린터). 템플릿 · 프린터가 없으면 사유를 알리고 모달을 연다. 케어 라벨 · 여러 장은 선택 › [라벨출력]. **바코드나 라벨 정보가 없는 옵션은 흑백으로 잠긴다**(`labelStateOf` — 위 '성인/키즈 · 출력 조건'. 페이지의 바코드로 `si_item_info` 를 한 번 읽는다. 조회 실패면 잠그지 않고 인쇄 직전에 다시 확인). 키즈 옵션은 옵션명 옆에 '키즈' 표시.
  - **검색 기준**은 검색어처럼 [검색] 을 눌러야 조건에 들어간다(`searchFieldInput`). 예전엔 드롭다운만 바꿔도 페이지 커서를 둔 채 다시 조회했다.
  - **조회 순서**: 목록 → 상품 요약 → 칩 건수 → 실행 기록 → 카드 요약. 칩 건수는 조건(출처 · 승인 · 검색)이 바뀔 때만, 카드 요약은 처음 · 다시 읽기 때만 받는다(페이지 이동 · 칩 선택으로는 다시 세지 않는다). 건수를 못 세면 0 이 아니라 **빈칸**(`salesCounts = null` · 카드 '—') — 한 번은 다시 시도한다(`withOneRetry`).
  - **느린 원인(실측)**: 행이 굵어서(고시정보 JSON 이 행 안에 있다) 표를 직접 읽는 조회는 DB 캐시가 식으면 같은 count 가 0.6초 → 5~8초 · 가끔 statement timeout. `docs/sql/2026-11-26_si_coupang_items_search_speed.sql` = trigram(상품명 · 상품코드 부분 검색, 3글자 이상) · 바코드 · 인덱스만 읽고 끝나는 인덱스 3개 + 칩 건수 함수 `si_coupang_items_sales_counts`(조건이 `applyFilters` 와 같아야 한다). 함수가 없는 DB 에서는 `fetchSalesCounts` 가 예전처럼 5번 센다(PGRST202).

### 개인주문 — [출고준비] 쉽먼트 + 재고 배정 (2026-11-15)
`/personal-order` 표 위 [출고준비](예전 [입고준비]) → 모달에서 **쉽먼트**(ft_shipments 31일, 여러 개)와 **재고**(`si_stocks`, [재고 사용] + 방식)를 고른다 → 선택 탭의 취소 안 된 줄에 바코드 기준으로 배정해 상품정보 칸 앞에 표시 · [출고엑셀]. 화면 상태만 바꾸고 DB 에 쓰지 않는다.
- **구조**: 규칙은 순수 함수 `services/outboundPrepService.ts`(`allocateOutbound`), 모달 `components/personal-order/OutboundPrepModal.tsx`, 조회·상태는 `usePersonalOrder`(`handleOutboundConfirm`). 재고는 `StockService.getAllocatableStocks`(수량 > 0, 실패 시 throw).
- **순서**: 단계마다 주문 전체를 주문일 오름차순으로 돈다 — ① 쉽먼트 입고분(모달의 배정 유형 체크 — PERSONAL · DIRECT, 기본 PERSONAL 만 · 둘 다면 같은 바코드에서 PERSONAL 먼저, 그다음 박스 코드 순. COUPANG 은 대상 아님)을 **모든 주문에 먼저** ② 남은 수량에 재고(위치 순). 한 주문이 여러 박스 · 위치를 나눠 쓰고 모자라면 `추가★`.
- **재고 방식**: `all` = 남은 수량 전부 / `uncoveredOnly`('재고 — 미주문건만') = 줄마다 `수량 − coveredUnits` 까지만. `coveredUnits` 는 `orderFulfillmentService.deriveFulfillmentState`(색 점 판정과 같은 함수) — 미주문 · 전량취소 = 0, 미발송 · 포장 · 출고 = 유효 수량(구매 − 취소, 일부 취소면 수량보다 작다), **카트(곧 주문됨) · 확인 필요(multi) = 수량**(재고를 쓰지 않음). fulfillment 를 아직 못 받았거나 실패했으면(`fulfillmentReady=false` — 모든 줄이 미주문으로 보임) 이 방식은 막는다.
- **출고엑셀** (`출고준비(날짜).xlsx`): Delivery · 합배송 · shipment_list · 남은상품 + 재고를 썼으면 **재고출고**(배정된 재고 행: 로케이션 · 바코드 · 이름 · 재고 · 출고 · 잔여). 재고 수량은 줄이지 않는다 — 실제 출고 후 재고관리 [엑셀 추가] › 차감으로 맞춘다.
- 주문 계정(`order_user_id`)이 없으면 쉽먼트 목록이 비고 재고만 고를 수 있다. 모달의 재고 요약은 페이지 진입 때 읽은 `stockMap` 이고, 배정은 [준비] 때 재고를 새로 읽는다.

### 재고관리 (2026-11-14)
`/inventory`(`si_stocks`, 계정당 ~1.4천 행)는 쿠팡관리 하위 화면과 같은 틀이다 — `pages/PurchaseManagement.css` 의 `purchase-*` 를 그대로 쓰고 전용 규칙만 `pages/Inventory.css`(.inv-). 상태·동작 `pages/useInventory.ts`, 표 `components/inventory/InventoryTable.tsx`(열 정의 `types/stock.ts` 의 `STOCK_TABLE_COLUMNS`). 예전 `styles/page-common.css`·`SearchForm` 은 지웠다.
- **[엑셀 추가]** (예전 [엑셀 +]·[엑셀 −] 를 합침) = 모달 하나에서 모드(추가 / 차감) → ① 파일 → ② 시트 · 머리글 행(앞쪽 10개 비어 있지 않은 행 중 열 자동 추측이 가장 많이 맞는 행 — 쿠팡 양식처럼 '상품기본정보' 묶음 머리글 아래에 실제 머리글이 있어도 아래 행을 고른다. 하나도 안 맞으면 글자 칸 2개 이상인 첫 행) → ③ 열 선택(위치·바코드·수량 필수, 상품명·옵션명은 추가만 · 머리글 별칭으로 추측 — **수량은 자동으로 채우지 않고 사람이 반드시 고른다**(`autoMapping`) — 2글자 한글 별칭은 머리글 끝에 올 때만, 영문은 같은 글자만(`headerContainsAlias`), **실행한** 선택은 localStorage `inventory_excel_mapping_v1` 에 머리글 글자로 기억) + 미리 보기(실제 엑셀 열 문자·행 번호). 미리 보기의 열 머리를 누르면 위치 → 바코드 → 수량 → 상품명 → 옵션명 순으로 다음 빈 역할에 들어가고 다시 누르면 해제(`toggleColumnInMapping`), 목록 선택도 그대로. 색은 파랑 한 톤(역할마다 색을 나누지 않는다) → ④ 자동 검사 → 실행. 화면 `components/inventory/StockExcelImportModal.tsx`(+ `ExcelDropZone` · `ImportColumnMapper` · `ImportCheckResult`, 스타일 `StockExcelImport.css` .sxi-), 상태 `useStockExcelImport.ts`.
  - 검사·계획은 순수 함수 `services/stockImportService.ts`(`parseStockImportRows` → `planStockImport`, 키 `stockKeyOf` 도 여기). 셀은 raw 로 읽는다 — 바코드 숫자 셀은 15자리 이내 정수만(`utils/excelCell.ts` `readExcelIdCell`, [배송준비] 와 공용), 수량은 0 이상 정수(글자는 쉼표·공백 제거). 오류(빈 위치·바코드·수량, 자릿수 손실, 소수·음수, 차감의 재고 없음 · 같은 키 누적 부족, 열 중복)가 **하나라도 있으면 실행 불가**. 수량 0 행은 제외, 같은 (위치 + 바코드) 여러 행은 합산.
  - 추가의 기존 행은 수량만 더하고 이름은 그대로. 신규 행 이름은 ① 이 계정 `si_coupang_items`(바코드, option_id 가 가장 작은 행) ② 다른 위치의 기존 재고 ③ 엑셀 ④ 없음.
  - DB 는 `StockService.loadStockImportContext`(재고 전체 + 신규 바코드의 쿠팡 이름, 조회 실패 시 throw — 빈 목록으로 진행하면 추가가 전부 신규로 중복 삽입) · `applyStockImport`(신규 500건 배치 · 수량 수정 500건 병렬, `user_id` 로 한 번 더 거르고 0행 수정은 실패로 셈). **실행 직전에 재고를 다시 읽어 계획을 다시 만들고**, 검사 때와 작업 목록(`stockImportOpsSignature`)이 다르면 아무것도 쓰지 않고 "그사이 재고가 바뀌었습니다" 로 멈춘다. 쓰기는 원자적이지 않다 — 실패 배치가 있으면 결과 화면이 건수와 함께 알린다. 닫으면(쓴 것이 있을 때) 마지막 검색 조건으로 다시 읽는다.
- **메뉴 (2026-11-20)**: 물류 › 재고관리가 그룹이다 — **전체재고**(`/inventory`, 위 화면) · **재고입력**(`/stock-input`) · **재고 이동**(`/stock-move`, 2026-12-12). 예전 입고작업(`/in-management`, `InManagement.tsx`)은 그대로 남아 있다(위치 조회에 `user_id` 조건이 없고 실패 안내가 화면에 안 나온다 — 재고입력이 대신한다).
- **재고입력** (`/stock-input`): 위치(왼쪽) · 바코드(오른쪽) 입력폼 1:1(높이 100px = 입고작업 폼의 절반) → 스캔 목록 → 오른쪽 위 [재고 추가]. 서비스 `services/stockInputService.ts` · 훅 `pages/useStockInput.ts` · 화면 `pages/StockInput.tsx` + `StockInput.css`(.sin-).
  - 바코드 확인은 이 계정 **로켓그로스 옵션**(`si_rg_items.barcode`) — 진입 때 전체를 한 번 받아 색인(실패 시 스캔을 막고 [다시 시도]). 색인에 없는 바코드 · 위치가 빈 스캔은 목록에 넣지 않고 안내한다.
  - 목록(`addScan` 순수 함수): 최신이 맨 위, 같은 (위치 + 바코드)는 수량 +1 하고 맨 위로. 위치는 바꿀 때까지 유지. 줄마다 ×(빼기). 화면 상태라 저장 전 이탈은 `UnsavedChangesGuard` 가 묻는다.
  - [재고 추가] 는 [엑셀 추가] › 추가와 **같은 경로**(`loadStockImportContext` → `planStockImport('add')` → `applyStockImport`)라 규칙이 같다: 기존 (위치 + 바코드) 행은 수량만 더하고, 신규 행 이름은 ① 상품관리 ② 다른 위치의 기존 재고 ③ 스캔한 로켓그로스 이름. 실행 직전에 재고를 새로 읽고, 조회 실패 · 계획 오류면 아무것도 쓰지 않는다. 저장된 줄은 목록에서 빼고 실패한 줄(`applyStockImport` 결과의 `failedKeys`)만 남긴다.
- **재고 이동** (`/stock-move`, 2026-12-12): 왼쪽 = 보내는 위치, 오른쪽 = 받는 위치. 쪽마다 보드 둘(위치 스캔 칸 · 그 위치의 재고 목록). 왼쪽 위치 스캔 → 목록(체크박스) → 커서가 오른쪽 위치 칸으로 → 오른쪽 위치 스캔 → 오른쪽 위 [이동] 이 체크한 줄을 옮긴다. 규칙 `services/stockMoveService.ts`(순수 함수) · DB `StockService.getStocksByLocationStrict` · `moveStocks` · 훅 `pages/useStockMove.ts` · 화면 `pages/StockMove.tsx` + `StockMove.css`(.smv-).
  - **옮기기는 DB 함수 한 번** — `si_stocks_move(p_user_id, p_moves)` (`docs/sql/2026-12-12_si_stocks_move.sql`, **메인 DB 에 실행해야 한다** — 없으면 [이동] 이 "DB 에 재고 이동 기능이 아직 없습니다" 로 멈춘다). 빼기 + 더하기가 한 트랜잭션이라 전부 옮기거나 하나도 안 옮긴다. 브라우저에서 두 번 나눠 쓰면 한쪽만 반영될 수 있어 `applyStockImport` 방식을 쓰지 않았다.
  - **한 줄의 규칙**(재고 키 = 위치 + 바코드): 받는 위치에 같은 바코드가 있으면 그 행에 더한다(전부 옮기면 보내는 행은 지우고, 받는 행의 시즌 · 비고가 비어 있을 때만 물려준다). 없으면 — 전부 옮길 때는 보내는 행의 위치만 바꾸고(행 · 시즌 · 비고 그대로), 일부만 옮길 때는 받는 위치에 새 행(이름 · 시즌 복사, 비고 비움).
  - 줄마다 화면이 본 위치 · 수량(`from_location` · `expected_qty`)을 같이 보내고, DB 가 그사이 바뀐 것을 보면 전체를 취소한다. 같은 계정의 이동은 한 번에 하나씩(`pg_advisory_xact_lock`).
  - 체크하면 이동 수량 = 그 줄의 재고 전부, 칸에서 줄일 수 있다(1 ~ 재고의 정수 — 아니면 [이동] 잠김). 수량 0 인 줄은 체크할 수 없다. 오른쪽 목록은 지금 재고 + '들어올 수량' 미리 보기(`buildDestinationPreview` — DB 함수와 같은 규칙). 재고가 없는 새 위치도 받는 위치가 될 수 있고, 보내는 위치와 같은 위치는 받지 않는다.
  - 위치는 앞뒤 공백만 떼고 재고에 적힌 글자 그대로 찾는다(대소문자 구분). 조회 결과는 요청 번호로만 반영(연달아 스캔하면 마지막 것만). [이동] 뒤에는 성공 · 실패 모두 두 목록을 다시 읽는다. DB 가 답한 오류(코드 있음) = 바뀐 것 없음, 응답이 없으면 '옮겨졌을 수도 있음' 으로 안내.
- **개인주문 [재고처리]** (2026-11-25): `/personal-order` [배송준비] 옆 버튼이 같은 `StockExcelImportModal` 을 `initialMode="deduct"`(차감 기본, 모달에서 추가로 바꿀 수 있음)로 연다. 재고를 바꿨으면 `usePersonalOrder.refreshStockMap` 으로 표 재고 · 출고준비 요약을 다시 읽는다.
- [전체 삭제] 는 검색 조건과 무관하게 계정 전체 — 확인 문구의 건수는 `countStocksByUser`. 작업 뒤 다시 읽기는 마지막으로 조회한 검색 조건으로.

### 로켓그로스 콘솔 (2026-10-27)
`/rocket-console`(물류 › 출고관리 › 로켓그로스 콘솔)은 쿠팡윙 로켓그로스 **입고 생성** 화면에 F12 › Console 로 붙여넣을 자동화 스크립트를 만든다. 쿠팡 API 나 DB 는 쓰지 않는다 — 엑셀을 읽어 문자열을 만들고 복사만 한다.
- **화면**: 맨 위 엑셀 드롭 영역(`components/rocket-console/InboundExcelDrop.tsx`)에서 한 번만 받고, 아래 보드(`ConsoleBoard.tsx`)들이 같은 엑셀로 각자 스크립트를 만든다. 보드는 `pages/useRocketConsole.ts` 의 `BOARD_DEFS` 배열 — 단계를 늘릴 때는 항목 하나 + 서비스 build 함수 하나 + 템플릿 하나. 예정 5단계 중 1~3단계가 있다.
- **엑셀 해석**: `parseInboundExcel` (`services/rocketConsoleService.ts`) — 시트 '로켓그로스 입고', '옵션 ID' 머리글 아래 · '예시 및 설명' 행 제외. 옵션 ID 가 숫자가 아니거나 입고 수량이 양의 정수가 아닌 행은 **모든 단계에서 함께 뺀다**(2단계가 화면 ↔ 엑셀을 대조하므로 단계마다 목록이 다르면 안 된다). 같은 옵션 ID 가 다시 나오면 첫 행만 쓰고 경고, 수량을 화면과 대조하는 2·3단계는 수량을 정할 수 없어 만들지 않는다. 바코드('상품바코드')·엑셀 사이즈('상품 사이즈') 열은 없어도 된다(빈 값).
- **스크립트 = 템플릿 원문**: `services/rocketConsoleScripts/*.console.js` 를 `?raw` 로 읽어 `@@FILE_NAME@@`·`@@COUNT@@`·데이터 줄(`    /*@@이름@@*/`)만 바꾼다. 운영자가 쓰던 콘솔과 글자 단위로 같다(첨부 엑셀로 대조 확인). 쿠팡윙 화면 선택자가 바뀌면 템플릿만 고치고 자리표시는 남긴다 — 빠진 자리표시가 있으면 서비스가 오류를 낸다. 템플릿은 tsc 대상이 아니다(allowJs 없음).
  - 1단계 상품 선택 = `selectProducts.console.js` (옵션 ID 20개씩 검색 → 체크) · 2단계 상품 확인·수량 입력 = `inputQuantities.console.js` (화면 상품 ↔ 엑셀 대조, 다르면 아무것도 입력하지 않고 정지 → 수량 입력 → 재검증) · 3단계 사이즈 분류 리포트 = `sizeReport.console.js` (2단계 화면의 윙 사이즈·규격·무게를 읽어 사이즈별 시트 .xlsx 다운로드 — 스크립트 안에서 zip 을 직접 만든다, `@@FILE_TAG@@` = 확장자 뗀 파일명).
  - 상품명 · 옵션명은 `jsString` 으로 이스케이프한다(`'` · `\` · 줄바꿈 · U+2028/2029).
- 클립보드 복사는 `utils/clipboard.ts`(`copyTextToClipboard`) — 다른 화면의 인라인 execCommand 복사는 아직 이걸로 안 옮겼다.

### 사입관리 — 상품 동기화 (2026-10-08)
`/purchase-management` 의 행은 `si_rg_items`(로켓그로스 옵션 1개 = 1행)다. 쿠팡 값과 직접 입력값(비고·주문수량·카트·상태·입력·가격수정시각)이 **같은 행**에 있다.
- **[리셋]·[업데이트]** = 상품 목록 API → `syncRgItemsFromList`(`purchaseService.ts`). 옵션 ID(`vendor_item_id`)로 맞춰 **목록 칼럼만** 고친다(`LIST_SYNC_COLUMNS`: 등록상품 ID·노출상품 ID·상태·상품명·판매시작·옵션명·등록옵션 ID). 리셋은 여기에 더해 목록에 없는 옵션을 지운다(저장 실패가 있으면 지우기를 건너뜀). 예전처럼 계정 행을 통째로 지우고 다시 넣으면 직접 입력값이 사라지니 그렇게 되돌리지 않는다.
- **갱신은 id 기준 upsert** — 한 배치의 행은 칼럼 구성이 같아야 한다(빠진 칼럼은 PostgREST 가 null 로 덮는다). 목록 값이 null 이면 기존 값을 유지.
- **승인 전 옵션은 옵션 ID 가 없다** — 예전 코드가 `String(null)` 로 `'null'` 글자를 저장했다(2026-10-08 DB 40행 정리). ID 는 `idString()` 으로만 만들고, 병합 키도 `'null'` 을 '없음'으로 본다. 키로 쓰면 승인 전 옵션들이 한 옵션으로 묶여 서로 다른 상품 값으로 덮인다.
- **[바코드 동기화]** = 상세 API(초당 5건). 바코드나 이미지가 빈 행이 대상이고, 바코드(비어 있을 때만)·대표 이미지·판매가·사이즈·노출상품명·SKU 를 한 번에 채운다(`fetchDetailsFromApi`). 목록 API 에는 이 값들이 없다.
- **노출상품 ID** = `si_rg_items.product_id` ← 목록 API `productId`(승인된 상품만). 상세 API 응답에는 없다. 재고 SKU 엑셀의 'Inventory ID'(`si_rg_item_data.item_id`)는 **등록상품 ID** 다. `si_coupang_items.product_id` 도 일부 행이 칸이 밀려 있어 믿을 수 없다. 상세 패널의 쿠팡 링크는 `product_id` 가 있을 때만 보인다.
- **상세 패널 [주문상황] 탭 (2026-11-17)**: 상세 패널(`ProductDetailPanel`)이 [상품 상세] · [주문상황] 두 탭이다. 상품정보 칸은 상세 탭, 값이 있는 '주문' 열 칸은 주문상황 탭으로 연다(열 정의 `opensOrderStatus`). 주문상황은 주문 DB 에서 그 행의 `barcode`(DB 값 — '주문' 열과 같은 키)로 `ft_order_items` 대표행(set_seq 1/null)과 입고 · 취소 · 포장 · 출고 기록을 읽어 줄마다 단계(입고 대기 › 일부 입고 › 입고완료 › 포장완료 › 출고완료 / 취소)를 보여 준다 — `services/productOrderStatusService.ts`(`deriveOrderLineStage` 순수 함수) · `components/purchase/useProductOrderStatus.ts` · `ProductOrderStatusTab.tsx`. 정의는 `fetchOrderDelta` 와 같다(취소 = CANCEL+RETURN, 출고 = PACKED 중 shipment_id 배정). 탭의 '들어올 수량'은 모든 유형 · 출고일 미체크 기준이라 [주문] 조건을 고른 '주문' 열과 다를 수 있다. 탭이 처음 보일 때만 받고, 패널을 닫으면 버린다.
- **API 로 엑셀을 대체하지 않은 이유**: 로켓창고 재고 API·로켓그로스 주문 API 는 분당 50회 제한에 페이지 크기가 문서에 없다. 재고 API 는 주문가능수량·30일 판매수량만 주고(7일·아이템위너·입고예정·보관료·재고기간·반품 없음), 주문 API 는 판매자배송을 주지 않아 재고 SKU·기간판매량 엑셀이 계속 필요하다.

### 홈 — 상품 랭킹 (2026-10-02)
`/`(예전 '공지사항')는 로켓그로스 사입 화면의 값을 **상품(seller_product_id) 단위로 합쳐** 1~10위를 보여 준다.
- **구조**: `services/productRankingService.ts`(조회 + `buildProductRanking`) · `pages/useProductRanking.ts` · `components/home/ProductRankingCards.tsx`(한 줄 5장) · `pages/Index.tsx`.
- **보관(하루)**: 계산이 끝난 순위표(기준 넷 × 20위)와 이미지 주소를 localStorage `home_ranking_cache_v1` 에 둔다(`services/productRankingCache.ts`). 같은 계정 · 24시간 이내면 조회 없이 그대로 보여 주고, 지났거나 [새로고침] 을 누르면 새로 받는다. 원천 수만 행은 용량 때문에 보관하지 않는다. 보관 모양을 바꾸면 키의 버전을 올린다.
- **레이아웃**: `Layout` 의 `<main>` 이 `overflow: hidden` 이라 `Index` 가 직접 스크롤 영역(100vh)이다. 본문 래퍼가 `container-type: size` 이고 카드 줄 높이를 `100cqh` 로 잡아 두 줄이 한 화면에 꼭 맞는다(최소 330px). 이미지는 남는 높이만큼만, 원본(230px) 이내로 그린다.
- **[더보기]**: 처음 1~10위(`RANKING_SIZE`), 누르면 20위(`RANKING_MAX_SIZE`)까지. 이미지는 펼쳐진 순위 것만 받는다.
- **카드 클릭**: `/purchase-management` 로 가면서 `location.state.search`(`PurchaseManagementLocationState`)에 상품명을 넘기고, `usePurchaseManagement` 가 그 값을 검색어 초깃값으로 쓴다. 상품명에 콤마·탭이 있으면 사입관리 검색이 여러 검색어로 쪼개므로 그때는 상품 ID 를 넘긴다.
- **카드의 값**: 개인 · 기간 · 7일 · 30일 │ 🛒 · 주문 · C.in · 창고 + 합계(뒤의 넷을 더한 값). 순위 기준은 앞의 넷 중 하나(기본 7일 · 이 브라우저에 기억 `home_ranking_basis`).
- **이미지**: 순위에 든 상품만, 순위가 뜬 뒤에 받는다(`fetchProductImageUrls`). `si_rg_items.img_url`(사입관리 [바코드 동기화]가 쿠팡 상세 API 에서 저장한 값)을 먼저 쓰고, 저장된 값이 없는 상품만 쿠팡 상품 상세 API(`/api/coupang/rg-product/:id`)를 부른다. 주소 형식은 `purchaseService.getRepresentativeImageUrl` 한 곳에서 만든다.
- **쿠팡 별점**: 순위 숫자 옆 `⭐ 4.5 (338)`. 이 앱에는 별점을 받아 오는 경로가 없어서(쿠팡 Open API 에 없음), 아이엠몽 로켓 앱(immongRK_scan)이 Wing 광고센터에서 수집해 둔 `rk_coupang_info`(같은 DB)를 **노출상품 ID** 로 빌려 쓴다 — `si_rg_items.vendor_item_id → si_coupang_items.option_id → product_id → rk_coupang_info.product_id` (`fetchProductRatings`). 로켓 앱이 수집한 상품과 노출상품 ID 가 겹치는 상품에만 나온다(계정에 따라 0건일 수 있음). 이미지처럼 순위가 뜬 뒤에 받고 하루 보관본에 같이 둔다.
- **사입관리와 같은 규칙이어야 한다** — 비활성(`NOT_AVAILABLE`) 옵션 제외, 기준 값 0 인 상품 제외, 동점은 상품명. 사입관리의 열 계산(`renderCell`)이나 [상품기준] 합산을 바꾸면 여기도 같이 본다.
- **합칠 때 한 번씩만 더한다**: 개인·창고는 바코드 기준, 기간·7일·30일·C.in 은 옵션 ID 기준 값이라 한 상품 안에서 같은 키가 두 번 나오면 중복으로 더하지 않는다. 🛒·주문은 행에 저장된 값이라 행마다 더한다.
- **필요한 열만 받는다** (`select *` 아님) — 계정당 si_rg_items 1.6만 · si_rg_item_data 2.3만 행이라 홈 진입마다 전부 받으면 무겁다. 가장 큰 계정 기준 전체 로드 약 1.7초(실측).
- 창고 재고 조회(`fetchWarehouseQtyByBarcode`)는 `usePurchaseManagement` 안의 인라인 함수와 같은 일을 한다 — 그쪽은 아직 훅 안에 있다(중복). 합칠 때는 이 서비스 것을 쓰게 하면 된다.

### 개인주문 — 표 정리 · [배송준비] 송장 등록 · 분리배송 (2026-11-11)
`/personal-order` 표에서 '상태'·'합배송' 열을 없애고 각각 상품정보·수취인 칸에 합쳤다. 표 위 [배송준비] 는 송장 엑셀로 상품준비중 주문을 쿠팡 배송지시로 바꾼다(WING 엑셀 송장등록과 같은 일).
- **표**: 상품정보 칸의 상품명 바로 뒤 = fulfillment 상태 점/🛒(`.po-product-cell` flex — 칸 끝에 고정하지 않는다. 상품명만 '…' 로 잘리고 상태는 그 뒤에 남는다), 수취인 칸 = 이름 + 합배송 배지(같은 주문번호 2줄 이상일 때만). 둘 다 `data-no-copy` 장식이라 셀 복사(Ctrl+C)는 복제본에서 지운 글자만 들어간다. 장식을 새로 넣으면 같은 속성을 단다.
- **출고준비 표시** (예전 이름 입고준비 — 위 절): `OutboundAlloc` 의 `displayStr`(`SHHI261107 [HI-P-01 - 1] 재고 [A-01 - 1]`, 출처별 묶음 · `추가★` 는 마지막 묶음 안)은 화면 전용이고, `boxStr`(`[HI-P-01 - 1, 재고 A-01 - 1, ..]`)은 출고엑셀 등록상품명 접두라 쉽먼트 박스 부분의 형식을 바꾸지 않는다. 단, 쉽먼트를 2개 이상 골랐을 때는 박스 앞에 쉽먼트 표시를 붙인다(`[1202 HI-P-01 - 1, 1206 HI-P-01 - 2]` — 출고번호 끝 월일 4자리, 겹치거나 숫자로 안 끝나면 번호 전체. `shipmentBoxTags`, 2026-12-08) — 박스 코드가 같아도 인쇄물에서 쉽먼트를 구분하도록.
- **구조**: 택배사표 `services/coupangCarriers.ts`(코드·표시 이름·별칭·운송장 자릿수, 업체직송 미지원) · 서비스 `services/deliveryInstructService.ts`(엑셀 파싱 → `buildDeliveryInstructPlan` 순수 함수 → 순차 전송 → DB 반영) · 훅 `components/personal-order/useDeliveryInstruct.ts` · 모달 `DeliveryInstructModal.tsx`. `usePersonalOrder` 는 `items` · `applyRowPatches`(성공 줄에 서비스가 정한 값 덮기 — [출고중지] 와 공용) · `handleUpdate` 만 내준다. 줄 단위 DB 반영은 `personalOrderService.saveOrderRowPatches`, 두 모달의 공용 부품(요약 칸 · 스크롤 표 · 진행 막대)은 `components/personal-order/modalParts.tsx`.
- **엑셀**: DeliveryList 머리글(묶음배송번호·주문번호·택배사·운송장번호·옵션ID, 선택 '분리배송 Y/N'·'분리배송 출고예정일')을 이름으로 찾고 그 머리글이 있는 시트를 모두 읽는다(출고엑셀은 Delivery·합배송). 숫자 셀이 안전한 정수·15자리를 넘으면 행 오류(자릿수 손실 — 틀린 ID 로 보내지 않음). 운송장은 공백·하이픈 제거. 날짜 칸은 글자(2026-11-20 등)·숫자 20261120·Excel 일련번호를 YYYY-MM-DD 로 읽는다.
- **방식 3가지** (묶음마다 판정, `DeliveryMode`): ① **일반** — 묶음 전체를 한 송장으로. ② **분리 시작** — 엑셀 그 묶음의 모든 행 '분리배송 Y/N' 이 Y. 묶음의 모든 옵션을 한 번에 보내되 운송장이 있는 옵션은 지금, 없는 옵션은 출고예정일(엑셀 '분리배송 출고예정일' 칸 → 없으면 주문에 등록된 `estimated_shipping_date`)로 나중에. ③ **분리 이어 보내기** — DB `split_shipping` 이 'Y'(쿠팡 `splitShipping=true`)인 묶음은 엑셀 표시와 무관하게 이 방식: 남은 옵션 중 운송장이 있는 것만 보낸다. 값은 `personalOrderService.SPLIT_SHIPPING`. 운송장이 일부만 있다고 자동으로 분리배송하지 않는다(되돌릴 수 없어서 Y 표시를 요구).
- **사전 검사**: 운송장이 하나도 없는 묶음 = 제외(실패 아님) → 행 검사(셀 형식 · DB 에 묶음+옵션 없음 · 주문번호 불일치 · 상품준비중(INSTRUCT) 아님 · 출고중지 · 취소 상품 · 택배사 · 운송장 자릿수) → 같은 옵션 중복(같으면 하나로, 다르면 실패) → 방식별 묶음 검사. 일반: 취소 안 된 옵션이 모두 있고 택배사·운송장이 같아야 한다(쿠팡 `NOT_FOUND_VENDOR_ITEM`). 분리 시작: 옵션 2개 이상 · 쿠팡이 분리배송불가로 표시하지 않음 · 모든 옵션 행이 있음 · Y 가 묶음 안에서 일치 · 송장이 전부 같지 않음 · 나중 줄의 택배사(비면 지금 줄의 택배사가 하나일 때 이어받음)와 출고예정일을 정할 수 있음. **일반·분리 시작은 한 행이라도 걸리면 묶음 전체를 보내지 않고, 분리 이어 보내기만 걸린 행을 빼고 보낸다**(옵션마다 따로 접수되므로 — 예전 엑셀의 이미 보낸 상품 행 때문에 막히지 않게). 검사 기준은 화면이 가진 `items` 라 오래됐으면 [주문 업데이트] 후 다시 올린다. 분리배송 묶음은 모달에서 줄별로 보여 주고 확인 체크를 받아야 등록된다(지난 출고예정일은 경고 표시).
- **전송**: `POST /api/coupang/orders-invoices` → 쿠팡 `v4/vendors/{vendorId}/orders/invoices`. 줄마다 `splitShipping`(분리 여부) · `preSplitShipped`(이어 보내기) · `estimatedShippingDate` 를 보내고 프록시가 조합을 다시 검증한다(일반: 송장 필수 / 분리: 송장과 날짜 중 하나만 / 이어 보내기: 송장 필수). 요청당 최대 50줄(`INVOICE_UPLOAD_MAX_DTOS` = 프록시 `INVOICE_UPLOAD_MAX_ITEMS`, 문서엔 최대값 없음), 묶음은 쪼개지 않고 한 번에 1요청 · 200ms 간격 · 중단은 요청 사이에서만. 프록시는 `{ success, data: 쿠팡 본문, coupangStatus: 쿠팡 HTTP 상태 }` 를 주고, **쿠팡 HTTP 400 일 때만** 묶음 하나씩 다시 보낸다(인증 401 과 송장 형식 400 의 본문이 같은 모양이라 상태로만 가른다 — 401·403·429 등은 그대로 실패). 기존 라우트는 그대로 `callCoupangAPI`(본문만), 이 라우트만 `callCoupangAPIWithStatus` 를 쓴다. 응답을 못 받았거나(네트워크·5xx) 한 묶음 안에서 성공·실패가 섞이면 **자동 재시도하지 않고** '확인 필요' — 반영됐을 수 있으니 [주문 업데이트] 로 확인 후 남은 건만 다시 올린다.
- **반영**: 성공 줄(묶음배송번호+옵션ID)마다 `toInstructedRows` 가 정한 값을 화면 `items` 와 `coupang_personal_orders` 에 똑같이 쓴다 — 송장이 나간 줄은 `status='DEPARTURE'`·`invoice_number`·`delivery_company_name`, 분리배송의 나중 줄은 상태 그대로 + `planned_shipping_date`, 분리배송 줄은 `split_shipping='Y'`(`pending_invoice_number` 는 안 건드림). **분리배송 뒤에는 먼저 보낸 옵션의 묶음배송번호가 쿠팡에서 바뀌므로** 결과 화면의 [닫고 주문 업데이트] 로 맞춘다(그 전까지 예전 번호로 남지만 배송지시 상태라 다시 보내지 않고, 남은 옵션은 예전 번호 그대로 이어 보낸다). DB 반영 실패 묶음은 결과에 "쿠팡에는 등록됨 · 화면 반영 실패" 로 안내.
- 프록시는 쿠팡 프록시 규칙대로 **양쪽**(`coupangProxy.ts` · `prodServer.js`)에 있다. 쿠팡은 등록 IP(Railway)만 받으므로 실제 등록은 배포 후에만 확인할 수 있다.

### 개인주문 — 추가발송 · 출고엑셀 시트 규칙 (2026-11-25)
출고준비에서 수량이 모자란 줄(`추가★`)은 **배정된 수량만 그날 출고**하고(쿠팡 송장 등록 — 쿠팡은 한 줄의 수량을 나눠 받지 않아 줄 전체가 배송지시로 넘어간다), 남은 수량을 `coupang_personal_orders.extra_ship_qty` 에 적어 두었다가 다음 입고 때 더 보낸다. 쿠팡에는 없는 이 앱만의 기록이다. SQL `docs/sql/2026-11-25_coupang_personal_orders_extra_ship_qty.sql`.
- **구조**: 규칙은 순수 함수 `services/extraShipmentService.ts`(`isExtraShipPending` · `planExtraShipPatches` · `releaseExtraShipPatch`), 저장은 `saveOrderRowPatches`, 화면은 `usePersonalOrder`(`handleExtraShipRelease` · `handleOutboundExcel`). 배정 결과 `OutboundAlloc` 에 `allocatedQty` · `shortageQty` 가 있다.
- **상태 두 가지** (`extra_ship_qty > 0`): **예정** = 아직 송장 전(결제완료 · 상품준비중) — 출고준비에서는 주문 수량 전체가 배정 대상이고, 출고엑셀을 받을 때마다 다시 계산해 덮는다(다 채워졌거나 배정이 없으면 비움). **진행** = 송장이 나간 뒤(`isExtraShipPending`) — 쿠팡 상태와 무관하게 **상품준비중 탭에도 보이고**, 출고준비 배정 수량은 주문 수량이 아니라 남은 수량이다.
- **기록**: [출고엑셀] 을 받을 때 자동. 같은 배정으로 다시 받아도 값이 같다(배정 결과에서 다시 계산 — 또 줄지 않는다). 진행 줄이 일부만 채워지면 남은 수량으로 줄이고, **다 채워져도 자동으로 풀지 않는다**.
- **해제**: 상품명 앞 노란 `추가발송 N` 표시(`.po-extra-ship-chip`, `data-no-copy`)를 눌러 확인 → null. 사람이 실제로 보낸 뒤 지운다. 해제하지 않으면 다음 출고준비에서 또 배정된다.
- **출고엑셀 시트**: **Delivery** = ① 추가출고건(진행 줄) 맨 위 — 등록상품명 앞 `[추가출고건]`, 수량 칸 = 이번에 보낼 수량, 운송장 칸 비움(주문의 송장은 먼저 나간 것) ② 단품 주문 ③ 합배송인데 이번에 전부 나가는 주문. **합배송** = 한 주문에 상품 2줄 이상인데 이번에 전부는 못 나가는 주문만(송장 전 · 취소 안 된 줄 중 배정이 없거나 모자란 줄이 있음). 예전에는 합배송 주문을 모두 합배송 시트로 보냈다.
- **[배송준비]**: 엑셀의 추가출고건 행(DB 에서 그 묶음 + 옵션이 진행 줄)은 쿠팡에 보내지 않고 '추가출고건 제외'로 센다(`plan.extraShipments`) — 주문이 이미 배송지시 이후라 다시 등록할 수 없다.
- **[주문 업데이트]**: `savePersonalOrders` 가 `extra_ship_qty` 를 바코드처럼 이월한다(모든 payload 행에 넣는다 — 빠지면 PostgREST 가 null 로 덮는다). 추가발송이 남은 행은 prune 하지 않는다 — 같은 주문 · 옵션이 새 묶음배송번호 한 행으로 왔을 때만 그 행으로 옮기고 옛 행을 지운다. 그래서 60일 조회 창을 벗어나도 해제 전까지 남는다.
- 아직 안 한 것: 사입관리 '개인' 열(`fetchPersonalOrderQtyByBarcode`)은 추가발송 남은 수량을 세지 않는다. [송장 통합 업로드] 는 여전히 합배송 주문에 운송장을 넣지 않는다(Delivery 시트로 온 합배송 주문은 운송장 칸이 빈다). 추가출고건의 새 운송장번호는 저장하지 않는다.

### 개인주문 — [출고중지] 상품준비중 주문 취소 (2026-11-12)
`/personal-order` 상품준비중 탭에서 줄을 체크하고 표 위 [출고중지] → 확인 모달 → 쿠팡에서 취소한다 (WING 의 주문취소 → 출고중지요청 › 출고중지완료와 같은 일).
- **쿠팡 API 3개** (developers.coupang.com 2026-11-12 확인): ① 주문 상품 취소 처리 `POST v5/vendors/{vendorId}/orders/{orderId}/cancel` ② 반품요청 단건 조회 `GET v6/.../returnRequests/{receiptId}` ③ 출고중지완료 처리 `PATCH v4/.../returnRequests/{receiptId}/stoppedShipment`. 문서상 상품준비중 주문은 ①만으로 출고중지 접수 + 완료가 된다(`receiptType=STOP_SHIPMENT` = 출고중지완료 접수 번호). WING 은 2단계라 **①이 접수되면 ②로 접수 건을 확인하고, 출고중지요청으로 남아 있으면(`RELEASE_STOP_UNCHECKED` 또는 `releaseStatus=N`) ③까지 부른다** — 어느 쪽이든 같은 코드로 끝난다. 결과 화면이 "취소 접수로 완료 / 출고중지완료 처리까지 실행"을 구분해 보여 준다. **실측(2026-11-12, hilili 1건): ① 한 번으로 끝났다** — 1초 뒤 ②가 `RETURNS_COMPLETED` · `releaseStatus=S` 라 ③은 부르지 않았다. 응답 모양은 문서와 다르다: 성공 본문의 `receiptMap` 은 접수번호를 키로 묶은 꼴(`{"<receiptId>": {…}}`), 거절은 HTTP 200 + 본문 `code: 400`(문서는 HTTP 400) — 둘 다 코드가 읽는다.
- **API 로는 귀책·사유를 고를 수 없다**: 코드가 `CANERR` + `CCTTER/CCPNER/CCPRER` 뿐이고, 상품준비중 취소는 입력과 무관하게 '품절'(판매자 사유 · 상세 "파트너 API 강제 취소")로 고정되며 판매자 점수(주문이행)가 내려간다. 그래서 사유 선택 UI 가 없고(`CCTTER` 고정) 모달에서 확인 체크를 받는다. 실측 기록: `faultByType=VENDOR` · `reasonCode=OOSSELLER`(업체 품절) · 사유 카테고리 '오류' › '재고연동오류'(보낸 `CCTTER` 의 뜻 — 카테고리는 보낸 코드를 따라간 것으로 보인다. 다른 두 코드는 안 보내 봤다) · 상세 '파트너 API 강제 취소'. 고객 사유로 처리할 건은 WING 에서 한다. **고객 사유 코드는 Open API 가 거절한다(실측 2026-11-12)**: WING 화면이 쓰는 `bigCancelCode=CUSTOMER` + `CHANGEMIND` → "취소사유 대분류 코드를 확인해 주세요", `CANERR` + `CHANGEMIND` → "취소사유 중분류 코드를 확인해 주세요" (둘 다 HTTP 200 + 본문 `code: 400`, 주문 변화 없음). WING 의 사유 코드(고객 `CHANGEMIND`·`WRONGOPT`·`DELIVERYLATER`·`DIFFERENTOPT`·`CHEAPER` / 판매자 `OOSSELLER` 등 10개)는 로그인 세션용 내부 주소(`/tenants/sfl-portal/refund/return/{orderId}`)에서만 통한다. 그래서 고객문의 취소 드로어(`orderCancelService`)의 고객사유 선택지는 고르면 항상 거절된다 — 아직 안 고쳤다.
- **구조**: 서비스 `services/shipmentStopService.ts`(`buildShipmentStopPlan` 순수 함수 → `runShipmentStop` 순차 실행 → `toStoppedRowPatches` → `saveShipmentStopped`) · 훅 `components/personal-order/useShipmentStop.ts` · 모달 `ShipmentStopModal.tsx`. WING 로그인 ID(`userId`)는 모달을 열 때마다 `fetchCoupangUserName()` — 없으면 실행 버튼이 막힌다.
- **대상 두 가지** (`StopTarget`): ① **판매자 취소**(`StopBox`) — 체크한 줄의 **남은 수량 전체**(`shipping_count − cancel_count`), 묶음배송번호마다 요청 1회(문서: 묶음이 여럿인 주문은 묶음별로). 부분 수량 취소는 없다. ② **고객 취소 요청**(`StopRequest`, 2026-11-23) — 고객이 먼저 취소를 요청한 줄(`release_stop`)은 ①을 보내지 않고 그 요청을 **출고중지완료 처리**만 한다(WING › 출고중지요청 › 출고중지완료와 같은 일). 모달을 열 때 출고중지요청(RU) 목록 최근 60일(`personalOrderService.fetchReturnRequests` → `parseStopRequestReceipts`)에서 묶음배송번호 + 옵션ID 로 접수 건을 찾고(찾는 동안 실행 버튼 잠김), 실행 때 ②로 상태를 다시 본 뒤 ③(수량 = ② 응답의 `cancelCountSum`). 이미 완료된 건은 보내지 않고 화면만 맞춘다. ③은 접수 건 단위라 **같은 요청의 선택하지 않은 상품도 함께 처리**된다(모달에 표시). 목록에 접수 건이 없으면(반품접수 건 · 이미 처리) 제외. 판매자 사유가 아니라 WING ID 도 필요 없다. 제외 공통: 상품준비중이 아님 · 이미 취소.
- **결과 5종**(`StopOutcome`): `completed` · `needsCheck`(취소는 접수됨 — 완료 미확인 또는 일부 옵션 거절. **화면·DB 는 취소로 반영**) · `failed`(바뀐 것 없음) · `unknown`(응답 없음 · 5xx · 412 시간 초과 · "롤백에 실패" 거절 — 반영하지 않고 자동 재시도도 안 함) · `notSent`(중단). 중단은 묶음 사이에서만 — 접수한 묶음은 확인까지 마친다.
- **반영**: 처리된 줄에 `cancel_count` = 처리 전 값 + 처리 수량(같은 줄이 여러 접수 건에 나오면 합침, 주문 수량 이하) · 전량이면 `canceled=true` 를 화면과 `coupang_personal_orders` 에 같이 쓴다. 고객 요청 줄은 `release_stop=false` 도 쓴다(일부 수량 요청이면 남은 수량이 다시 출고 대상). 다음 [주문 업데이트] 가 쿠팡 값으로 덮는다. 취소된 줄은 상품명 앞 빨간 '취소' 표시(`.po-canceled-chip`, `data-no-copy`)가 붙고 [배송준비] · 사입관리 '개인' 수량 · **출고준비 배정**에서 빠진다(2026-11-12 부터 `canceled` 줄 제외).
- **프록시**: `POST /api/coupang/order-cancel`(기존 라우트 — body 를 숫자로 검증하고 `coupangStatus` 를 같이 준다. 고객문의 드로어는 `data` 만 쓴다) · `GET /api/coupang/return-request-detail?receiptId=` · `PATCH /api/coupang/return-request-stop`. 셋 다 **양쪽**에 있다.

## Reference

Coupang Open API docs extracted from the official site are in `coupang_api_md/` (guide, product, CS, rocket_growth, etc.). Consult these before inventing new endpoint paths or parameters.

`README.md` and `SETUP-GUIDE.md` describe the original bootstrap (Supabase schema, approval flow). Note that the live `si_users` schema has drifted from the one documented in `supabase-setup.sql` (current columns include `username`, `seller_id`, `account_approval` as text, `order_user_id`) — trust the code over the SQL file.
