#!/bin/bash
# 테스트 사이에 자료실 데이터와 회원 상태를 초기화
D=${PGHOST:-/var/tmp/pgtest-lib}
psql -h "$D" -p 54329 -U postgres -d lib -q -v ON_ERROR_STOP=1 <<'SQL'
truncate course_certs, course_attempts, course_questions, course_progress, course_enrollments, course_items, courses restart identity cascade;
truncate library_view_logs, library_permissions, library_group_members, library_groups, library_docs, library_categories restart identity cascade;
update users set id='u1' where id='u1_new';
update users set status='active' where id in ('u1','u2','admin','mgr');
update users set name='김현장', dept='설치' where id='u1';
update users set name='이현장', dept='스토어' where id='u2';
update users set role='admin' where id in ('admin','mgr');
delete from users where id in ('inst1','inst2');
update users set must_change_pw=false;
SQL
