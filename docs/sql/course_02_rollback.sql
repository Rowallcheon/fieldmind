-- 교육과정 2단계 되돌리기: 시험·수료증 데이터가 모두 사라진다 — 운영 중에는 쓰지 말 것
drop table if exists public.course_certs;
drop table if exists public.course_attempts;
drop table if exists public.course_questions;
update public.course_enrollments set status = 'in_progress' where status = 'exam_pending';
alter table public.course_enrollments drop constraint if exists course_enrollments_status_check;
alter table public.course_enrollments add constraint course_enrollments_status_check check (status in ('assigned','in_progress','completed'));
alter table public.courses drop column if exists require_exam, drop column if exists exam_pass_score, drop column if exists exam_max_tries,
  drop column if exists cert_enabled, drop column if exists cert_issuer;
