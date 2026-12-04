'use strict';
// 나의 강의실(수강자). POST /api/course (→ /api/library-url) 의 action 'course.*' 가 여기로 넘어온다.
// 설계: docs/교육과정_설계서.md — 모든 요청에서 "내가 배정받은 과정인지"를 서버가 다시 확인한다.
const { HttpError } = require('./http');
const { applyBeat, courseStatus, gradeExam } = require('./course-core');
const { issueCert, findCert, pub: pubCert } = require('./course-cert');
const cache = require('./course-cache');

const PDF_URL_TTL_SEC = 60;
const VIDEO_URL_TTL_SEC = 1800;
const isUuid = s => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const notFound = () => new HttpError(404, '교육과정을 찾을 수 없습니다.');
const ITEM_COLS = 'id,course_id,sort_order,title,file_type,duration_sec,min_sec,required';

/** 내 수강 한 건 + 과정. 남의 수강·준비 중/중지된 과정은 없는 것처럼 404 */
async function loadMine(db, user, enrollmentId, { allowCompletedStopped = false } = {}) {
  if (!isUuid(enrollmentId)) throw notFound();
  const e = (await db.select('course_enrollments', { select: '*', filters: [['id', 'eq', enrollmentId], ['user_id', 'eq', user.id]], limit: 1 }))[0];
  if (!e) throw notFound();
  const { course: c, items } = await cache.getCourse(db, e.course_id);   // 과정·항목은 서버가 잠깐 기억한다(신호마다 다시 읽지 않도록)
  if (!c || !(c.status === 'published' || (allowCompletedStopped && c.status === 'stopped' && e.status === 'completed'))) throw notFound();
  return { e, c, items };
}

/** 수료 처리: 상태를 completed 로 바꾸고 수료증을 발급한다 */
async function completeEnrollment(db, e, course, iso) {
  const done = (await db.update('course_enrollments', [['id', 'eq', e.id]], { status: 'completed', completed_at: iso, started_at: e.started_at || iso }))[0]
    || Object.assign({}, e, { status: 'completed', completed_at: iso });
  const cert = await issueCert(db, done, course);
  return { status: 'completed', courseDone: true, certNo: cert ? cert.cert_no : null };
}
/** 필수 학습을 모두 마쳤을 때: 시험이 필수면 시험 대기, 아니면 바로 수료 */
async function learningDone(db, e, course, iso) {
  if (course.require_exam) {
    await db.update('course_enrollments', [['id', 'eq', e.id]], { status: 'exam_pending', started_at: e.started_at || iso });
    return { status: 'exam_pending', courseDone: false, certNo: null };
  }
  return completeEnrollment(db, e, course, iso);
}
const progMap = rows => new Map(rows.map(p => [p.item_id, p]));
const pubProg = (item, p) => ({
  done: !!(p && p.done), watchedSec: Math.round(Number(p && p.watched_sec) || 0), lastPos: Number(p && p.last_pos) || 0, maxPos: Number(p && p.max_pos) || 0,
});

const actions = {
  /** 내 강의실 목록 */
  async 'course.my'({ db, user }) {
    const enrolls = await db.selectAll('course_enrollments', { select: '*', filters: [['user_id', 'eq', user.id]], order: 'assigned_at.desc,id' });
    if (!enrolls.length) return { courses: [] };
    const courseIds = [...new Set(enrolls.map(e => e.course_id))];
    const courses = await db.select('courses', { select: 'id,title,description,kind,status,cert_hours', filters: [['id', 'in', courseIds]] });
    const cMap = new Map(courses.map(c => [c.id, c]));
    const items = await db.selectAll('course_items', { select: ITEM_COLS, filters: [['course_id', 'in', courseIds]], order: 'course_id,sort_order,id' });
    const prog = await db.selectAll('course_progress', { select: '*', filters: [['enrollment_id', 'in', enrolls.map(e => e.id)]], order: 'enrollment_id,item_id' });
    const byEnroll = new Map();
    prog.forEach(p => { if (!byEnroll.has(p.enrollment_id)) byEnroll.set(p.enrollment_id, new Map()); byEnroll.get(p.enrollment_id).set(p.item_id, p); });
    const out = [];
    for (const e of enrolls) {
      const c = cMap.get(e.course_id);
      if (!c || !(c.status === 'published' || (c.status === 'stopped' && e.status === 'completed'))) continue;
      const its = items.filter(i => i.course_id === e.course_id);
      const st = courseStatus(its, byEnroll.get(e.id) || new Map());
      out.push({
        enrollmentId: e.id, courseId: c.id, title: c.title, description: c.description || '', kind: c.kind, certHours: Number(c.cert_hours) || 0,
        status: e.status, pct: e.status === 'completed' ? 100 : st.pct, itemCount: its.length, doneCount: st.doneCount, total: st.total,
        dueAt: e.due_at, assignedAt: e.assigned_at, completedAt: e.completed_at,
      });
    }
    return { courses: out };
  },

  /** 과정 상세: 항목과 내 진도 */
  async 'course.detail'({ db, user, body }) {
    const { e, c, items } = await loadMine(db, user, body.enrollmentId, { allowCompletedStopped: true });
    const prog = progMap(await db.select('course_progress', { select: '*', filters: [['enrollment_id', 'eq', e.id]] }));
    const st = courseStatus(items, prog);
    const iso = new Date().toISOString();
    if (e.status !== 'completed' && st.allDone) {       // 신호 처리 도중 끊겨 수료·시험 대기 표시만 빠졌다면 여기서 바로잡는다
      if (e.status !== 'exam_pending' || !c.require_exam) {
        const r = await learningDone(db, e, c, iso);
        e.status = r.status; if (r.courseDone) e.completed_at = iso;
      }
    }
    let exam = null, cert = null;
    if (c.require_exam) {
      const att = await db.select('course_attempts', { select: 'score,passed', filters: [['enrollment_id', 'eq', e.id]] });
      const qn = await db.selectCount('course_questions', { select: 'id', filters: [['course_id', 'eq', c.id]] });
      exam = {
        passScore: c.exam_pass_score, maxTries: c.exam_max_tries, questionCount: qn, used: att.length,
        best: att.length ? Math.max(...att.map(x => x.score)) : null, passed: att.some(x => x.passed),
        locked: att.length >= c.exam_max_tries && !att.some(x => x.passed),
      };
    }
    if (e.status === 'completed' && c.cert_enabled) { const f = await findCert(db, e.id); cert = f ? { certNo: f.cert_no, issuedAt: f.issued_at } : null; }
    return {
      enrollment: { id: e.id, status: e.status, dueAt: e.due_at, completedAt: e.completed_at, pct: e.status === 'completed' || e.status === 'exam_pending' ? 100 : st.pct },
      course: { id: c.id, title: c.title, description: c.description || '', kind: c.kind, certHours: Number(c.cert_hours) || 0, certEnabled: !!c.cert_enabled },
      exam, cert,
      items: items.map(i => Object.assign({ id: i.id, title: i.title, fileType: i.file_type, durationSec: i.duration_sec, minSec: i.min_sec, required: i.required }, pubProg(i, prog.get(i.id)))),
    };
  },

  /** 항목 열기: 임시 열람 주소 + 이어보기 위치 */
  async 'course.open'({ db, user, r2, body }) {
    const { e, items } = await loadMine(db, user, body.enrollmentId);
    if (!isUuid(body.itemId)) throw notFound();
    const item = items.find(i => i.id === body.itemId);
    if (!item) throw notFound();
    const p = (await db.select('course_progress', { select: '*', filters: [['enrollment_id', 'eq', e.id], ['item_id', 'eq', item.id]], limit: 1 }))[0];
    if (e.status === 'assigned') await db.update('course_enrollments', [['id', 'eq', e.id]], { status: 'in_progress', started_at: new Date().toISOString() });
    const ttl = item.file_type === 'video' ? VIDEO_URL_TTL_SEC : PDF_URL_TTL_SEC;
    return {
      url: r2.presign('GET', item.r2_key, ttl), fileType: item.file_type, title: item.title, expiresIn: ttl,
      durationSec: item.duration_sec, minSec: item.min_sec, progress: pubProg(item, p),
    };
  },

  /** 학습 신호(약 30초마다·재생 시작·일시정지·끝·닫을 때): 서버가 실제 흐른 시간만큼만 인정. 신호 한 번에 DB 요청은 3번(수료 판정은 항목이 막 끝났을 때만 더) */
  async 'course.beat'({ db, user, body }) {
    const { e, c: course, items } = await loadMine(db, user, body.enrollmentId);
    if (!isUuid(body.itemId)) throw notFound();
    const item = items.find(i => i.id === body.itemId);
    if (!item) throw notFound();
    const key = [['enrollment_id', 'eq', e.id], ['item_id', 'eq', item.id]];
    const cur = (await db.select('course_progress', { select: '*', filters: key, limit: 1 }))[0];
    const now = Date.now(), iso = new Date(now).toISOString();
    const r = applyBeat(cur, item, { pos: body.pos, playing: body.playing === true, ended: body.ended === true, reachedEnd: body.reachedEnd === true }, now);
    const row = { watched_sec: r.watched_sec, last_pos: r.last_pos, max_pos: r.max_pos, done: r.done, last_beat_at: iso, last_playing: r.last_playing, updated_at: iso };
    if (cur) await db.update('course_progress', key, row);
    else {
      try { await db.insert('course_progress', [Object.assign({ enrollment_id: e.id, item_id: item.id }, row)]); }
      catch (err) { if (err.status !== 409) throw err; await db.update('course_progress', key, row); }   // 동시에 들어온 첫 신호
    }

    // 수료 판정: 이 항목이 방금 완료됐을 때만 전체를 다시 계산한다(그 밖의 신호는 DB 요청을 아낀다. 놓친 경우는 과정 상세를 열 때 바로잡힌다)
    const learned = e.status === 'completed' || e.status === 'exam_pending';
    let courseDone = e.status === 'completed', examPending = e.status === 'exam_pending', pct = learned ? 100 : null;
    if (r.done && !(cur && cur.done) && !learned) {
      const prog = progMap(await db.select('course_progress', { select: '*', filters: [['enrollment_id', 'eq', e.id]] }));
      const st = courseStatus(items, prog);
      pct = st.pct;
      if (st.allDone) {
        const f = await learningDone(db, e, course, iso);
        courseDone = f.courseDone; examPending = f.status === 'exam_pending'; pct = 100;
      }
    }
    if (!courseDone && !examPending && e.status === 'assigned') await db.update('course_enrollments', [['id', 'eq', e.id]], { status: 'in_progress', started_at: iso });
    return { itemDone: r.done, maxPos: r.max_pos, lastPos: r.last_pos, watchedSec: Math.round(r.watched_sec), pct, courseDone, examPending };
  },
  /** 시험 문제 받기: 정답은 보내지 않는다 */
  async 'course.exam'({ db, user, body }) {
    const { e, c } = await examGate(db, user, body.enrollmentId);
    const att = await db.select('course_attempts', { select: 'id', filters: [['enrollment_id', 'eq', e.id]] });
    if (att.length >= c.exam_max_tries) throw new HttpError(409, '응시 횟수를 모두 사용했습니다. 담당자에게 문의해 주세요.');
    const qs = await db.select('course_questions', { select: 'id,text,choices,points', filters: [['course_id', 'eq', c.id]], order: 'sort_order,created_at,id' });
    if (!qs.length) throw new HttpError(400, '시험 문제가 아직 준비되지 않았습니다. 담당자에게 문의해 주세요.');
    return { questions: qs.map(q => ({ id: q.id, text: q.text, choices: q.choices, points: q.points })), passScore: c.exam_pass_score, maxTries: c.exam_max_tries, used: att.length };
  },

  /** 답안 제출·채점: 점수·맞힌 개수·합격 여부만 알려 준다(정답·틀린 문항은 알려 주지 않는다). 합격하면 수료 처리 + 수료증 발급 */
  async 'course.submit'({ db, user, body }) {
    const { e, c } = await examGate(db, user, body.enrollmentId);
    const att = await db.select('course_attempts', { select: 'id', filters: [['enrollment_id', 'eq', e.id]] });
    if (att.length >= c.exam_max_tries) throw new HttpError(409, '응시 횟수를 모두 사용했습니다. 담당자에게 문의해 주세요.');
    if (!body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) throw new HttpError(400, '답안 형식이 올바르지 않습니다.');
    const qs = await db.select('course_questions', { select: 'id,answer_idx,points', filters: [['course_id', 'eq', c.id]], order: 'sort_order,created_at,id' });
    if (!qs.length) throw new HttpError(400, '시험 문제가 아직 준비되지 않았습니다.');
    const g = gradeExam(qs, body.answers);
    const passed = g.score >= c.exam_pass_score;
    const answers = {}; for (const q of qs) { const v = body.answers[q.id]; if (Number.isInteger(v)) answers[q.id] = v; }
    await db.insert('course_attempts', [{ enrollment_id: e.id, score: g.score, correct: g.correct, total: g.total, passed, answers }]);
    let courseDone = false, certNo = null;
    if (passed) { const f = await completeEnrollment(db, e, c, new Date().toISOString()); courseDone = f.courseDone; certNo = f.certNo; }
    const used = att.length + 1;
    return { score: g.score, correct: g.correct, total: g.total, passed, passScore: c.exam_pass_score, used, maxTries: c.exam_max_tries, triesLeft: Math.max(0, c.exam_max_tries - used), courseDone, certNo };
  },

  /** 내 수료증 */
  async 'course.cert'({ db, user, body }) {
    const { e, c } = await loadMine(db, user, body.enrollmentId, { allowCompletedStopped: true });
    if (e.status !== 'completed') throw new HttpError(400, '수료한 뒤에 수료증을 받을 수 있습니다.');
    if (!c.cert_enabled) throw new HttpError(404, '이 과정은 수료증을 발급하지 않습니다.');
    const cert = await issueCert(db, e, c);            // 수료증이 없던 옛 수료 기록이면 이때 발급한다
    return { cert: pubCert(cert) };
  },
};

/** 시험 응시 조건: 시험이 있는 과정이고, 필수 학습을 모두 마친 상태(시험 대기) */
async function examGate(db, user, enrollmentId) {
  const m = await loadMine(db, user, enrollmentId);
  if (!m.c.require_exam) throw new HttpError(400, '이 과정에는 시험이 없습니다.');
  if (m.e.status === 'completed') throw new HttpError(400, '이미 수료한 과정입니다.');
  if (m.e.status !== 'exam_pending') throw new HttpError(400, '모든 학습 항목을 마친 뒤에 시험을 볼 수 있습니다.');
  return m;
}

async function handle(ctx) {
  const fn = actions[ctx.body && ctx.body.action];
  return fn ? fn(ctx) : undefined;
}

module.exports = { handle, actions };
