'use strict';
// 교육과정 진도 판정(순수 함수) 시험: node --test tests/course-core.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyBeat, courseStatus, itemFraction, dueAtFrom, gradeExam, formatCertNo } = require('../api/_lib/course-core');

const VIDEO = { id: 'v', file_type: 'video', duration_sec: 100, min_sec: 30, required: true };
const DOC = { id: 'd', file_type: 'pdf', duration_sec: null, min_sec: 30, required: true };
const T0 = 1_700_000_000_000;
// 신호 열을 한꺼번에 적용: [경과초, 위치, 재생여부, 옵션]
function run(item, beats, start) {
  let p = start || null, t = T0, last;
  for (const [dt, pos, playing, extra] of beats) {
    t += dt * 1000;
    last = applyBeat(p, item, Object.assign({ pos, playing }, extra), t);
    p = last;
  }
  return last;
}
const play = (item, seconds, step = 10) => {           // 처음부터 seconds 초를 정상 재생(신호 간격 step초)
  const beats = [[0, 0, true]];
  for (let s = step; s <= seconds; s += step) beats.push([step, s, true]);
  return run(item, beats);
};

test('정상 재생: 처음부터 끝까지 1배속으로 보면 완료', () => {
  const r = play(VIDEO, 100);
  assert.equal(r.done, true);
  assert.ok(r.max_pos >= 98.5);
  assert.ok(r.watched_sec >= 98 && r.watched_sec <= 100, '시청 시간 ' + r.watched_sec);
});

test('중간까지만 보면 미완료, 인정 위치는 본 곳까지', () => {
  const r = play(VIDEO, 50);
  assert.equal(r.done, false);
  assert.ok(r.max_pos >= 48 && r.max_pos <= 52);
});

test('앞으로 건너뛰기: 위치만 끝으로 옮겨 신호를 보내도 인정되지 않는다', () => {
  const r = run(VIDEO, [[0, 0, true], [10, 10, true], [10, 100, true, { ended: true }]]);
  assert.equal(r.done, false);
  assert.ok(r.max_pos <= 22, '인정 위치 ' + r.max_pos);
});

test('빠르게 신호를 연발해도 흐른 실제 시간만큼만 인정(시간 조작 방지)', () => {
  const beats = [[0, 0, true]];
  for (let i = 1; i <= 100; i++) beats.push([0.2, i, true]);        // 20초 동안 위치를 100초까지 보고
  const r = run(VIDEO, beats);
  assert.equal(r.done, false);
  assert.ok(r.watched_sec <= 21, '시청 시간 ' + r.watched_sec);
  assert.ok(r.max_pos <= 23);
});

test('일시정지 동안은 시간이 인정되지 않는다', () => {
  // 10초 재생 → 일시정지 신호 → 5분 뒤 다시 재생 신호 → 10초 뒤
  const r = run(VIDEO, [[0, 0, true], [10, 10, false], [300, 10, true], [10, 20, true]]);
  assert.ok(r.watched_sec >= 19 && r.watched_sec <= 21, '시청 시간 ' + r.watched_sec);
});

test('정지 신호 뒤 곧바로 다시 재생해도 정지 구간은 인정되지 않는다', () => {
  const r = run(VIDEO, [[0, 0, true], [10, 10, false], [20, 10, true], [10, 20, true]]);
  assert.ok(r.watched_sec <= 21, '시청 시간 ' + r.watched_sec);   // 정지 20초는 빠진다
});

test('신호가 40초 넘게 끊기면 그 구간은 인정되지 않는다(탭을 닫았다 다시 연 경우)', () => {
  const r = run(VIDEO, [[0, 0, true], [10, 10, true], [120, 130, true], [10, 20, true]]);
  assert.ok(r.watched_sec <= 21, '시청 시간 ' + r.watched_sec);
});

test('되감기는 자유: 인정 위치는 줄지 않고, 다시 봐도 시청 시간은 쌓인다', () => {
  const r = run(VIDEO, [[0, 0, true], [10, 10, true], [10, 20, true], [10, 5, true], [10, 15, true]]);
  assert.ok(r.max_pos >= 19);
  assert.ok(r.max_pos <= 22);
  assert.ok(r.watched_sec >= 39);
});

test('이어보기: 이전 기록에서 이어서 보면 남은 만큼만 더 보면 된다', () => {
  const a = play(VIDEO, 60);
  const b = run(VIDEO, [[600, 60, true], [10, 70, true], [10, 80, true], [10, 90, true], [10, 100, true]], a);   // 한참 뒤에 다시 열기(첫 신호는 시간 인정 없음)
  assert.equal(b.done, true);
});

test('영상 길이를 넘는 위치를 보내도 길이로 제한', () => {
  const r = run(VIDEO, [[0, 0, true], [10, 9999, true]]);
  assert.ok(r.max_pos <= 12);
  assert.ok(r.last_pos <= 100);
});

test('잘못된 값(NaN·음수·문자열)에도 깨지지 않는다', () => {
  const r = run(VIDEO, [[0, 'abc', true], [10, -5, true], [10, null, true]]);
  assert.ok(Number.isFinite(r.max_pos) && r.max_pos >= 0);
  assert.equal(r.done, false);
});

test('완료는 되돌아가지 않는다', () => {
  const done = play(VIDEO, 100);
  const again = run(VIDEO, [[600, 0, false]], done);
  assert.equal(again.done, true);
});

test('자료(PDF): 끝까지 넘기고 최소 시간을 채워야 완료', () => {
  const noEnd = run(DOC, [[0, 0, true], [10, 0, true], [10, 0, true], [10, 0, true], [10, 0, true]]);
  assert.equal(noEnd.done, false, '끝까지 안 넘김');
  const early = run(DOC, [[0, 0, true, { reachedEnd: true }], [5, 0, true, { reachedEnd: true }]]);
  assert.equal(early.done, false, '시간 부족');
  const ok = run(DOC, [[0, 0, true], [10, 0, true], [10, 0, true, { reachedEnd: true }], [10, 0, true, { reachedEnd: true }], [10, 0, true, { reachedEnd: true }]]);
  assert.equal(ok.done, true);
});

test('진행률·수료 판정: 필수 항목이 모두 완료돼야 수료 가능', () => {
  const items = [VIDEO, DOC, { id: 'x', file_type: 'pdf', min_sec: 10, required: false }];
  const none = courseStatus(items, new Map());
  assert.equal(none.pct, 0); assert.equal(none.allDone, false); assert.equal(none.total, 2);
  const half = courseStatus(items, new Map([['v', { done: true }]]));
  assert.equal(half.allDone, false); assert.equal(half.doneCount, 1); assert.ok(half.pct >= 50 && half.pct < 100);
  const all = courseStatus(items, new Map([['v', { done: true }], ['d', { done: true }]]));
  assert.equal(all.allDone, true); assert.equal(all.pct, 100);
  assert.equal(courseStatus([{ id: 'o', file_type: 'pdf', required: false }], new Map()).allDone, false, '필수 항목이 없으면 수료 불가');
});

test('항목 진행률은 영상 위치 비율', () => {
  assert.equal(itemFraction(VIDEO, { max_pos: 25, done: false }), 0.25);
  assert.equal(itemFraction(VIDEO, null), 0);
});

test('30초 간격 신호로도 정상 재생하면 완료 (서버 부담을 줄인 간격)', () => {
  const r = play(VIDEO, 100, 30);
  const r2 = run(VIDEO, [[0, 0, true], [30, 30, true], [30, 60, true], [30, 90, true], [10, 100, false, { ended: true }]]);
  assert.equal(r2.done, true, JSON.stringify(r2));
  assert.ok(r.watched_sec >= 89);
});

test('신호 간격이 60초를 넘으면 그 구간은 인정되지 않고, 60초 이내면 최대 35초까지 인정', () => {
  const a = run(VIDEO, [[0, 0, true], [61, 61, true]]);
  assert.equal(a.watched_sec, 0);
  const b = run(VIDEO, [[0, 0, true], [55, 55, true]]);
  assert.equal(b.watched_sec, 35);
  assert.ok(b.max_pos <= 37);
});

test('기한 계산', () => {
  assert.equal(dueAtFrom(null, T0), null);
  assert.equal(dueAtFrom(7, T0), new Date(T0 + 7 * 86400000).toISOString());
});

test('시험 채점: 배점 합 비율(반올림), 정답이 아니거나 형식이 틀린 답은 오답', () => {
  const qs = [{ id: 'a', answer_idx: 1, points: 1 }, { id: 'b', answer_idx: 0, points: 2 }, { id: 'c', answer_idx: 2, points: 1 }];
  assert.deepEqual(gradeExam(qs, { a: 1, b: 0, c: 2 }), { score: 100, correct: 3, total: 3, earned: 4, totalPoints: 4 });
  assert.equal(gradeExam(qs, { a: 1, b: 3, c: 2 }).score, 50);           // 1+1 / 4
  assert.equal(gradeExam(qs, { a: 1 }).score, 25);                        // 안 푼 문제는 오답
  assert.equal(gradeExam(qs, { a: '1', b: 0, c: null }).score, 50, '문자열·null 은 오답');   // b(2점)만 정답
  assert.equal(gradeExam(qs, null).score, 0);
  assert.equal(gradeExam([], {}).score, 0);
  assert.equal(gradeExam([{ id: 'x', answer_idx: 0, points: 1 }, { id: 'y', answer_idx: 0, points: 1 }, { id: 'z', answer_idx: 0, points: 1 }], { x: 0, y: 0 }).score, 67);   // 66.7 → 67
});

test('수료번호 표기', () => {
  assert.equal(formatCertNo(2026, 1), 'CK-2026-000001');
  assert.equal(formatCertNo(2026, 123456), 'CK-2026-123456');
});
