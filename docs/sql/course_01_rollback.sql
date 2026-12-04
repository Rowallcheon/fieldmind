-- 교육과정 1단계 되돌리기: 표 전부 삭제 (수강 기록도 함께 사라진다 — 운영 중에는 쓰지 말 것)
drop table if exists public.course_progress;
drop table if exists public.course_enrollments;
drop table if exists public.course_items;
drop table if exists public.courses;
