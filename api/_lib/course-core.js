'use strict';
// 교육과정 진도 판정 (순수 함수: DB·네트워크 없이 값만 받아 계산 → 단위 시험 가능)
// 설계: docs/교육과정_설계서.md '학습·진도 규칙'
//
// 핵심: 화면이 보내는 위치·재생 여부를 믿지 않고, 서버가 "직전 신호 이후 실제로 흐른 시간"만큼만 인정한다.
//  - 시청 시간(watched_sec): 재생 중일 때 흐른 실제 시간(신호 간격 상한 적용)
//  - 인정 위치(max_pos, "본 구간의 끝"): 인정된 시간만큼만 앞으로 갈 수 있다 → 앞으로 건너뛰기·배속으로는 늘지 않는다
//  - 영상은 인정 위치가 영상 끝에 닿아야 완료(= 처음부터 끝까지 이어서 봐야 한다)

const BEAT_MAX_CREDIT_SEC = 35;   // 신호 한 번이 인정하는 시간의 상한 (화면은 약 30초마다 보낸다)
const BEAT_GAP_RESET_SEC = 60;    // 이보다 오래 신호가 없으면 연속 재생이 끊긴 것으로 보고 시간을 인정하지 않는다
const START_SLACK_SEC = 2;        // 인정 위치가 누적 시청 시간보다 앞설 수 있는 여유 (재생기 오차)
const END_SLACK_SEC = 1.5;        // 영상 끝까지 본 것으로 치는 오차

const toNum = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const r1 = n => Math.round(n * 10) / 10;

/**
 * 신호 반영
 * prog: { watched_sec, last_pos, max_pos, done, last_beat_at(ms 또는 ISO 문자열 또는 null), last_playing(bool) }
 * item: { file_type, duration_sec, min_sec }
 * beat: { pos(초), playing(bool), ended(bool), reachedEnd(bool: 자료를 끝까지 넘겼는지) }
 * 반환: 갱신된 { watched_sec, last_pos, max_pos, done, last_beat_at(ms), last_playing, credit }
 *
 * 규칙
 *  - 시간 인정: "직전 신호가 재생 중이었고" 이어진 신호(60초 이내)일 때만, 흐른 실제 시간(신호당 최대 35초)만큼.
 *    → 일시정지 중, 신호가 끊긴 뒤, 두 곳 동시 재생(간격이 짧아 합계는 실제 시간을 넘지 못함)으로는 늘지 않는다.
 *  - 인정 위치(max_pos): 누적 시청 시간 + 2초를 넘을 수 없다 → 영상을 끝까지 인정받으려면 영상 길이만큼 실제로 재생해야 한다.
 *    (앞으로 건너뛰기·배속으로 위치만 옮겨서는 인정되지 않는다. 되감기는 자유)
 */
function applyBeat(prog, item, beat, nowMs) {
  const prev = {
    watched_sec: toNum(prog && prog.watched_sec), last_pos: toNum(prog && prog.last_pos),
    max_pos: toNum(prog && prog.max_pos), done: !!(prog && prog.done), last_playing: !!(prog && prog.last_playing),
  };
  const lastMs = prog && prog.last_beat_at ? new Date(prog.last_beat_at).getTime() : null;
  const gap = lastMs == null || !Number.isFinite(lastMs) ? null : Math.max(0, (nowMs - lastMs) / 1000);
  const playing = !!(beat && beat.playing);
  const credit = prev.last_playing && gap != null && gap <= BEAT_GAP_RESET_SEC ? Math.min(gap, BEAT_MAX_CREDIT_SEC) : 0;

  const watched = Math.min(r1(prev.watched_sec + credit), 10 * 24 * 3600);
  const out = { watched_sec: watched, last_pos: prev.last_pos, max_pos: prev.max_pos, done: prev.done, last_beat_at: nowMs, last_playing: playing, credit };

  if (item.file_type === 'video') {
    const dur = toNum(item.duration_sec);
    const pos = Math.min(Math.max(0, toNum(beat && beat.pos)), dur);
    const cap = Math.min(dur, watched + START_SLACK_SEC);
    out.max_pos = r1(Math.max(prev.max_pos, Math.min(pos, cap)));
    out.last_pos = Math.min(pos, out.max_pos);
    out.done = prev.done || out.max_pos >= dur - END_SLACK_SEC;
  } else {
    // 자료(PDF·이미지): 열어 둔 시간을 인정하고, 끝까지 넘겼다는 화면 보고와 최소 시간을 모두 채우면 완료
    if (beat && beat.reachedEnd) out.max_pos = Math.max(prev.max_pos, 1);
    out.last_pos = out.max_pos;
    out.done = prev.done || (out.max_pos >= 1 && watched >= toNum(item.min_sec, 30));
  }
  return out;
}

/** 항목 하나의 진행률 0~1 */
function itemFraction(item, prog) {
  if (prog && prog.done) return 1;
  if (!prog) return 0;
  if (item.file_type === 'video') { const d = toNum(item.duration_sec); return d > 0 ? Math.min(1, toNum(prog.max_pos) / d) : 0; }
  const need = Math.max(1, toNum(item.min_sec, 30));
  return Math.min(1, toNum(prog.watched_sec) / need) * (toNum(prog.max_pos) >= 1 ? 1 : 0.9);
}

/** 과정 진행률(0~100) 과 수료 가능 여부. 필수 항목 기준 */
function courseStatus(items, progByItem) {
  const req = items.filter(i => i.required);
  if (!req.length) return { pct: 0, allDone: false, doneCount: 0, total: 0 };
  let sum = 0, done = 0;
  for (const i of req) {
    const p = progByItem.get ? progByItem.get(i.id) : progByItem[i.id];
    sum += itemFraction(i, p);
    if (p && p.done) done++;
  }
  return { pct: Math.floor((sum / req.length) * 100), allDone: done === req.length, doneCount: done, total: req.length };
}

function dueAtFrom(dueDays, nowMs) {
  const d = Number(dueDays);
  return Number.isFinite(d) && d > 0 ? new Date(nowMs + d * 86400000).toISOString() : null;
}

/**
 * 시험 채점 (정답은 서버에만 있다)
 * questions: [{ id, answer_idx, points }], answers: { [문제 id]: 선택한 보기 번호(0부터) }
 * 점수 = 맞힌 문항의 배점 합 ÷ 전체 배점 × 100 (반올림)
 */
function gradeExam(questions, answers) {
  const a = answers && typeof answers === 'object' ? answers : {};
  let earned = 0, totalPoints = 0, correct = 0;
  for (const q of questions) {
    const pts = Math.max(0, toNum(q.points, 1));
    totalPoints += pts;
    const v = a[q.id];
    if (Number.isInteger(v) && v === q.answer_idx) { earned += pts; correct++; }
  }
  return { score: totalPoints > 0 ? Math.round(earned / totalPoints * 100) : 0, correct, total: questions.length, earned, totalPoints };
}

/** 수료번호 표기: CK-2026-000123 */
const formatCertNo = (year, seq) => 'CK-' + year + '-' + String(seq).padStart(6, '0');

module.exports = { gradeExam, formatCertNo, applyBeat, itemFraction, courseStatus, dueAtFrom, BEAT_MAX_CREDIT_SEC, BEAT_GAP_RESET_SEC, START_SLACK_SEC, END_SLACK_SEC };
