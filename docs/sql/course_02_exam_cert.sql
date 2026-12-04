-- ============================================================
-- 교육과정 2단계: 시험(옵션) + 수료증
-- 설계: docs/교육과정_설계서.md · 전제: course_01_tables.sql 이 먼저 적용되어 있어야 한다.
-- 새 표는 전부 서버 전용: RLS 켜고 정책 없음, anon/authenticated 권한 회수. (운영 DB 변경이므로 적용 전에 사용자 확인 필요)
-- 되돌리기: docs/sql/course_02_rollback.sql
-- ============================================================

-- 1) 과정: 시험·수료증 설정
alter table public.courses
  add column if not exists require_exam    boolean not null default false,
  add column if not exists exam_pass_score integer not null default 60 check (exam_pass_score between 1 and 100),
  add column if not exists exam_max_tries  integer not null default 3  check (exam_max_tries between 1 and 20),
  add column if not exists cert_enabled    boolean not null default true,
  add column if not exists cert_issuer     text;

-- 2) 수강 상태에 'exam_pending'(학습 완료·시험 대기) 추가
alter table public.course_enrollments drop constraint if exists course_enrollments_status_check;
alter table public.course_enrollments add constraint course_enrollments_status_check
  check (status in ('assigned','in_progress','exam_pending','completed'));

-- 3) 시험 문제 (정답은 서버만 안다)
create table if not exists public.course_questions (
  id          uuid primary key default gen_random_uuid(),
  course_id   uuid not null references public.courses(id) on delete cascade,
  sort_order  integer not null default 0,
  text        text not null check (length(btrim(text)) > 0),
  choices     jsonb not null check (jsonb_typeof(choices) = 'array' and jsonb_array_length(choices) between 2 and 5),
  answer_idx  integer not null check (answer_idx between 0 and 4),
  points      integer not null default 1 check (points between 1 and 100),
  created_at  timestamptz not null default now()
);
create index if not exists course_questions_course_idx on public.course_questions (course_id, sort_order);

-- 4) 응시 기록
create table if not exists public.course_attempts (
  id            uuid primary key default gen_random_uuid(),
  enrollment_id uuid not null references public.course_enrollments(id) on delete cascade,
  score         integer not null check (score between 0 and 100),
  correct       integer not null default 0,
  total         integer not null default 0,
  passed        boolean not null default false,
  answers       jsonb,
  submitted_at  timestamptz not null default now()
);
create index if not exists course_attempts_enroll_idx on public.course_attempts (enrollment_id, submitted_at);

-- 5) 수료증 (발급 당시 이름·소속·과정명 사본을 함께 저장)
create table if not exists public.course_certs (
  cert_no       text primary key,
  enrollment_id uuid not null unique references public.course_enrollments(id) on delete cascade,
  user_id       text,
  user_name     text,
  dept          text,
  course_title  text not null,
  hours         numeric(5,1) not null default 0,
  issuer        text,
  completed_at  timestamptz,
  issued_at     timestamptz not null default now()
);

-- 6) 접근 차단
alter table public.course_questions enable row level security;
alter table public.course_attempts  enable row level security;
alter table public.course_certs     enable row level security;
revoke all on public.course_questions, public.course_attempts, public.course_certs from anon, authenticated;
