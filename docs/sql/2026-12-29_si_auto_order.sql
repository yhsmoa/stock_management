-- ═══════════════════════════════════════════════════════════════════
-- 개인주문 자동 주문 — 설정 · 실행 기록 (2026-12-29)
--   실행 위치: **메인 DB** (si_* 가 있는 DB). 여러 번 실행해도 된다.
--
--   무엇을 하는 기능인가
--     정해 둔 요일 · 시각에 서버(prodServer.js → src/server/autoOrder)가 계정마다
--     ① 쿠팡 주문 업데이트 → ② 바코드 연결 → ③ 결제완료 전부 주문확인
--     → ④ 상품준비중 미주문(창고 재고만큼 뺀 수량) → ⑤ 주문 DB 에 '자동' 카트
--     → ⑥ Purchase Agent 에 넘김 을 차례로 한다. 화면이 꺼져 있어도 돈다.
--
--   같이 실행해야 하는 SQL (주문 DB)
--     purchase_agent/sql/2026-12-29_ft_carts_auto.sql — ft_carts.is_auto · auto_state
--     이 칸이 없으면 자동 실행은 쿠팡에 손대기 전(사전 점검)에 멈춘다.
--
--   표를 읽고 쓰는 곳
--     화면  : services/autoOrderService.ts (설정 읽기 · 저장, 실행 기록 읽기)
--     서버  : src/server/autoOrder/autoOrderStore.ts (설정 읽기, 실행 기록 쓰기)
--     값 목록(요일 · 상태 · 시작 종류)은 src/shared/autoOrderRules.ts 와 같아야 한다.
-- ═══════════════════════════════════════════════════════════════════

-- ── ① 설정 — 계정당 1행 ─────────────────────────────────────────────
--   weekdays : 실행할 요일 (0 = 일 … 6 = 토, 한국 시간 기준). 빈 배열이면 실행하지 않는다.
--   run_time : 실행 시각 (한국 시간, 분 단위까지만 쓴다)
--   enabled  : 꺼 두면 요일 · 시각이 있어도 실행하지 않는다 (직접 실행은 된다)
create table if not exists si_auto_order_settings (
  user_id    uuid        primary key references si_users (id) on delete cascade,
  enabled    boolean     not null default false,
  weekdays   smallint[]  not null default '{}',
  run_time   time        not null default '09:00',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint si_auto_order_settings_weekdays_check
    check (weekdays <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  -- 초가 붙은 시각은 받지 않는다 — 실행 칸(scheduled_for)을 분 단위로 만든다
  constraint si_auto_order_settings_run_time_check
    check (extract(second from run_time) = 0)
);

comment on table  si_auto_order_settings          is '개인주문 자동 주문 설정 (계정당 1행)';
comment on column si_auto_order_settings.weekdays is '실행 요일 — 0=일 … 6=토 (한국 시간)';
comment on column si_auto_order_settings.run_time is '실행 시각 (한국 시간, 분 단위)';

-- ── ② 실행 기록 — 실행 1회 = 1행 ────────────────────────────────────
--   started_by    : SCHEDULE(정해 둔 시각) · MANUAL([지금 실행])
--   scheduled_for : SCHEDULE 일 때 그 실행 칸의 시각. 실패가 아닌 행은 (user_id, scheduled_for) 가 유일해서
--                   서버가 다시 시작돼도 같은 칸을 두 번 돌리지 않는다.
--                   실패(FAILED — 끊김 포함)로 끝난 행은 유일 조건에서 빠진다 → 같은 칸을 다시 돌릴 수 있다
--                   (몇 번 · 얼마 뒤에 다시 돌리는지는 autoOrderRules.canStartSlot).
--   status        : RUNNING → SUCCESS(끝까지) · PARTIAL(일부만 — message 에 무엇이 빠졌는지) · FAILED
--   step          : 지금(또는 멈춘) 단계 이름 — 화면 표시용
--   heartbeat_at  : 실행 중 30초마다 갱신. RUNNING 인데 오래 멈춰 있으면 끊긴 것으로 보고 FAILED 로 바꾼다.
--   result        : 단계별 건수 (src/shared/autoOrderRules.ts 의 AutoOrderResult)
--   계정당 RUNNING 은 1행뿐 — 예약 실행과 직접 실행이 겹치지 않는다.
create table if not exists si_auto_order_runs (
  id            uuid        primary key default gen_random_uuid(),
  user_id       uuid        not null references si_users (id) on delete cascade,
  started_by    text        not null,
  scheduled_for timestamptz,
  status        text        not null default 'RUNNING',
  step          text,
  message       text,
  cart_id       uuid,
  cart_name     text,
  result        jsonb       not null default '{}'::jsonb,
  started_at    timestamptz not null default now(),
  heartbeat_at  timestamptz not null default now(),
  finished_at   timestamptz,
  constraint si_auto_order_runs_started_by_check
    check (started_by in ('SCHEDULE', 'MANUAL')),
  constraint si_auto_order_runs_status_check
    check (status in ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED')),
  constraint si_auto_order_runs_slot_check
    check ((started_by = 'SCHEDULE') = (scheduled_for is not null)),
  constraint si_auto_order_runs_finished_check
    check ((status = 'RUNNING') = (finished_at is null))
);

comment on table  si_auto_order_runs               is '개인주문 자동 주문 실행 기록 (실행 1회 = 1행)';
comment on column si_auto_order_runs.scheduled_for is '예약 실행의 실행 칸 시각 — 실패가 아닌 행은 (user_id, scheduled_for) 유일';
comment on column si_auto_order_runs.result        is '단계별 건수 (AutoOrderResult)';

-- 같은 실행 칸은 한 번만 — 실패한 실행은 세지 않는다 (다시 돌릴 수 있게)
--   처음 만든 인덱스는 실패한 행까지 막았다 (2026-12-30 에 조건을 바꿨다 — 그래서 지우고 다시 만든다).
drop index if exists si_auto_order_runs_slot_uq;
create unique index if not exists si_auto_order_runs_slot_uq
  on si_auto_order_runs (user_id, scheduled_for)
  where scheduled_for is not null and status <> 'FAILED';

-- 계정당 실행 중은 하나만
create unique index if not exists si_auto_order_runs_running_uq
  on si_auto_order_runs (user_id)
  where status = 'RUNNING';

-- 화면의 '최근 실행' 목록
create index if not exists si_auto_order_runs_user_started_idx
  on si_auto_order_runs (user_id, started_at desc);

-- ── ③ 접근 — 브라우저 키로는 닿지 못하게 (서버의 비밀 키만 통과) ──────
alter table si_auto_order_settings enable row level security;
alter table si_auto_order_runs     enable row level security;

-- ── ④ updated_at 은 DB 시각으로 — 화면 PC 의 시계가 틀려도 실행 칸 판정이 어긋나지 않게 ──
--   서버는 "설정을 저장한 뒤의 실행 칸만 돌린다" (dueSlotAt). 그 기준이 이 칸이다.
create or replace function si_auto_order_settings_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists si_auto_order_settings_touch on si_auto_order_settings;
create trigger si_auto_order_settings_touch
  before insert or update on si_auto_order_settings
  for each row execute function si_auto_order_settings_touch();
