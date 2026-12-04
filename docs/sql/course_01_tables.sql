-- ============================================================
-- 교육과정(나의 강의실) 1단계: 표 만들기 + 브라우저 접근 차단
-- 설계: docs/교육과정_설계서.md
-- 전부 서버 전용 표: RLS 를 켜고 정책을 만들지 않으며, anon/authenticated 권한을 회수한다.
-- 서버 함수(서비스 키)만 읽고 쓴다. (운영 DB 변경이므로 적용 전에 사용자 확인 필요)
-- 되돌리기: docs/sql/course_01_rollback.sql
-- ============================================================

-- 1) 교육과정
create table if not exists public.courses (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(btrim(title)) > 0),
  description  text,
  kind         text not null default 'etc' check (kind in ('law','intro','etc')),
  status       text not null default 'draft' check (status in ('draft','published','stopped')),
  due_days     integer check (due_days is null or due_days between 1 and 3650),  -- 배정 후 수료 기한(일). 비우면 기한 없음
  cert_hours   numeric(5,1) not null default 1 check (cert_hours >= 0),          -- 수료증에 적을 교육시간
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- 2) 과정 구성(영상·자료). 파일은 R2 의 course/ 아래에 보관 (자료실 목록에는 나오지 않음)
create table if not exists public.course_items (
  id           uuid primary key default gen_random_uuid(),
  course_id    uuid not null references public.courses(id) on delete cascade,
  sort_order   integer not null default 0,
  title        text not null check (length(btrim(title)) > 0),
  r2_key       text not null unique,
  file_type    text not null check (file_type in ('pdf','image','video')),
  file_size    bigint not null default 0 check (file_size >= 0),
  duration_sec integer check (duration_sec is null or duration_sec > 0),         -- 영상 길이(초). 영상은 필수
  min_sec      integer not null default 30 check (min_sec >= 0),                 -- 자료(PDF·이미지)를 최소한 열어 둬야 하는 시간(초)
  required     boolean not null default true,
  created_at   timestamptz not null default now(),
  constraint course_items_video_duration_chk check (file_type <> 'video' or duration_sec is not null)
);
create index if not exists course_items_course_idx on public.course_items (course_id, sort_order);

-- 3) 수강(배정)
create table if not exists public.course_enrollments (
  id            uuid primary key default gen_random_uuid(),
  course_id     uuid not null references public.courses(id) on delete cascade,
  user_id       text not null references public.users(id) on update cascade on delete cascade,
  source        text not null default 'admin' check (source in ('admin','self')),
  status        text not null default 'assigned' check (status in ('assigned','in_progress','completed')),
  assigned_at   timestamptz not null default now(),
  due_at        timestamptz,
  started_at    timestamptz,
  completed_at  timestamptz,
  unique (course_id, user_id)
);
create index if not exists course_enrollments_user_idx on public.course_enrollments (user_id);

-- 4) 항목별 진도
create table if not exists public.course_progress (
  enrollment_id uuid not null references public.course_enrollments(id) on delete cascade,
  item_id       uuid not null references public.course_items(id) on delete cascade,
  watched_sec   numeric not null default 0 check (watched_sec >= 0),   -- 실제로 재생(열람)한 누적 시간(초)
  last_pos      numeric not null default 0,                            -- 마지막 위치(초) — 이어보기
  max_pos       numeric not null default 0,                            -- 서버가 인정한 "여기까지 봤다" 위치(초) — 앞으로 건너뛰기 한계
  done          boolean not null default false,
  last_beat_at  timestamptz,
  last_playing  boolean not null default false,                         -- 직전 신호가 '재생 중'이었는지 (일시정지 동안은 시간을 인정하지 않기 위해)
  updated_at    timestamptz not null default now(),
  primary key (enrollment_id, item_id)
);

-- 5) 접근 차단
alter table public.courses            enable row level security;
alter table public.course_items       enable row level security;
alter table public.course_enrollments enable row level security;
alter table public.course_progress    enable row level security;
revoke all on public.courses, public.course_items, public.course_enrollments, public.course_progress from anon, authenticated;
