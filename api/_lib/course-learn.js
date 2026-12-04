'use strict';
// 나의 강의실(수강자). POST /api/course (→ /api/library-url) 의 action 'course.*' 가 여기로 넘어온다.
// 설계: docs/교육과정_설계서.md — 모든 요청에서 "내가 배정받은 과정인지"를 서버가 다시 확인한다.
const { HttpError } = require('./http');
const { applyBeat, courseStatus } = require('./course-core');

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
  const c = (await db.select('courses', { select: '*', filters: [['id', 'eq', e.course_id]], limit: 1 }))[0];
  if (!c || !(c.status === 'published' || (allowCompletedStopped && c.status === 'stopped' && e.status === 'completed'))) throw notFound();
  return { e, c };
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
    const { e, c } = await loadMine(db, user, body.enrollmentId, { allowCompletedStopped: true });
    const items = await db.select('course_items', { select: ITEM_COLS, filters: [['course_id', 'eq', c.id]], order: 'sort_order,created_at,id' });
    const prog = progMap(await db.select('course_progress', { select: '*', filters: [['enrollment_id', 'eq', e.id]] }));
    const st = courseStatus(items, prog);
    return {
      enrollment: { id: e.id, status: e.status, dueAt: e.due_at, completedAt: e.completed_at, pct: e.status === 'completed' ? 100 : st.pct },
      course: { id: c.id, title: c.title, description: c.description || '', kind: c.kind, certHours: Number(c.cert_hours) || 0 },
      items: items.map(i => Object.assign({ id: i.id, title: i.title, fileType: i.file_type, durationSec: i.duration_sec, minSec: i.min_sec, required: i.required }, pubProg(i, prog.get(i.id)))),
    };
  },

  /** 항목 열기: 임시 열람 주소 + 이어보기 위치 */
  async 'course.open'({ db, user, r2, body }) {
    const { e, c } = await loadMine(db, user, body.enrollmentId);
    if (!isUuid(body.itemId)) throw notFound();
    const item = (await db.select('course_items', { select: '*', filters: [['id', 'eq', body.itemId], ['course_id', 'eq', c.id]], limit: 1 }))[0];
    if (!item) throw notFound();
    const p = (await db.select('course_progress', { select: '*', filters: [['enrollment_id', 'eq', e.id], ['item_id', 'eq', item.id]], limit: 1 }))[0];
    if (e.status === 'assigned') await db.update('course_enrollments', [['id', 'eq', e.id]], { status: 'in_progress', started_at: new Date().toISOString() });
    const ttl = item.file_type === 'video' ? VIDEO_URL_TTL_SEC : PDF_URL_TTL_SEC;
    return {
      url: r2.presign('GET', item.r2_key, ttl), fileType: item.file_type, title: item.title, expiresIn: ttl,
      durationSec: item.duration_sec, minSec: item.min_sec, progress: pubProg(item, p),
    };
  },

  /** 학습 신호(약 10초마다·일시정지/끝/닫기 때): 서버가 실제 흐른 시간만큼만 인정 */
  async 'course.beat'({ db, user, body }) {
    const { e, c } = await loadMine(db, user, body.enrollmentId);
    if (!isUuid(body.itemId)) throw notFound();
    const item = (await db.select('course_items', { select: '*', filters: [['id', 'eq', body.itemId], ['course_id', 'eq', c.id]], limit: 1 }))[0];
    if (!item) throw notFound();
    const key = [['enrollment_id', 'eq', e.id], ['item_id', 'eq', item.id]];
    const cur = (await db.select('course_progress', { select: '*', filters: key, limit: 1 }))[0];
    const now = Date.now();
    const r = applyBeat(cur, item, { pos: body.pos, playing: body.playing === true, ended: body.ended === true, reachedEnd: body.reachedEnd === true }, now);
    const row = { watched_sec: r.watched_sec, last_pos: r.last_pos, max_pos: r.max_pos, done: r.done, last_beat_at: new Date(now).toISOString(), last_playing: r.last_playing, updated_at: new Date(now).toISOString() };
    if (cur) await db.update('course_progress', key, row);
    else {
      try { await db.insert('course_progress', [Object.assign({ enrollment_id: e.id, item_id: item.id }, row)]); }
      catch (err) { if (err.status !== 409) throw err; await db.update('course_progress', key, row); }   // 동시에 들어온 첫 신호
    }

    // 수료 판정: 이 항목이 방금 완료됐을 때만 전체를 다시 계산
    let courseDone = e.status === 'completed', pct = null;
    if (!courseDone) {
      const items = await db.select('course_items', { select: ITEM_COLS, filters: [['course_id', 'eq', c.id]] });
      const prog = progMap(await db.select('course_progress', { select: '*', filters: [['enrollment_id', 'eq', e.id]] }));
      const st = courseStatus(items, prog);
      pct = st.pct;
      if (st.allDone) {
        await db.update('course_enrollments', [['id', 'eq', e.id]], { status: 'completed', completed_at: new Date(now).toISOString(), started_at: e.started_at || new Date(now).toISOString() });
        courseDone = true; pct = 100;
      } else if (e.status === 'assigned') {
        await db.update('course_enrollments', [['id', 'eq', e.id]], { status: 'in_progress', started_at: new Date(now).toISOString() });
      }
    } else pct = 100;
    return { itemDone: r.done, maxPos: r.max_pos, lastPos: r.last_pos, watchedSec: Math.round(r.watched_sec), pct, courseDone };
  },
};

async function handle(ctx) {
  const fn = actions[ctx.body && ctx.body.action];
  return fn ? fn(ctx) : undefined;
}

module.exports = { handle, actions };
