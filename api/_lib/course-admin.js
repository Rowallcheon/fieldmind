'use strict';
// 교육과정 관리(관리자 전용). POST /api/library-admin 의 action 'course.*' 가 여기로 넘어온다.
// 설계: docs/교육과정_설계서.md — 무료 서버 함수 한도(12개) 때문에 새 함수 파일을 만들지 않고 기존 관리 함수에 연결한다.
const { HttpError } = require('./http');
const { courseStatus, dueAtFrom } = require('./course-core');
const { issueCert, reissueCert, findCert, pub: pubCert } = require('./course-cert');

const KINDS = ['law', 'intro', 'etc'];
const STATUSES = ['draft', 'published', 'stopped'];
const FILE_TYPE_BY_EXT = { pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', mp4: 'video', webm: 'video', mov: 'video' };
const KEY_RE = /^course\/\d{4}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|png|jpe?g|webp|gif|mp4|webm|mov)$/i;
const isUuid = s => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const needUuid = (v, label) => { if (!isUuid(v)) throw new HttpError(400, (label || '대상') + '이(가) 올바르지 않습니다.'); return v; };
const CHUNK = 200;

function str(v, max, label, optional) {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) { if (optional) return null; throw new HttpError(400, (label || '값') + '을(를) 입력해 주세요.'); }
  if (typeof v !== 'string') throw new HttpError(400, (label || '값') + '이(가) 올바르지 않습니다.');
  const t = v.trim();
  if (t.length > max) throw new HttpError(400, (label || '값') + '이(가) 너무 깁니다. (' + max + '자 이하)');
  return t;
}
function intIn(v, min, max, label, optional) {
  if (v === undefined || v === null || v === '') { if (optional) return null; throw new HttpError(400, label + '을(를) 입력해 주세요.'); }
  const n = Number(v);
  if (!Number.isFinite(n) || Math.floor(n) !== n || n < min || n > max) throw new HttpError(400, label + '은(는) ' + min + '~' + max + ' 사이의 정수여야 합니다.');
  return n;
}
const one = async (db, table, id, select) => (await db.select(table, { select: select || '*', filters: [['id', 'eq', id]], limit: 1 }))[0];
const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

const actions = {
  /** 관리 화면에 필요한 전부: 과정·구성·수강 현황 요약·배정에 쓸 회원/그룹 */
  async 'course.overview'({ db }) {
    const [courses, items, enrolls, users, groups, members, questions] = await Promise.all([
      db.selectAll('courses', { select: '*', order: 'created_at.desc,id' }),
      db.selectAll('course_items', { select: 'id,course_id,sort_order,title,file_type,file_size,duration_sec,min_sec,required,created_at', order: 'course_id,sort_order,created_at,id' }),
      db.selectAll('course_enrollments', { select: 'id,course_id,status', order: 'id' }),
      db.selectAll('users', { select: 'id,name,dept,role,status', order: 'id' }),
      db.selectAll('groups', { select: 'id,name', order: 'id' }),
      db.selectAll('group_members', { select: 'group_id,user_id', order: 'group_id,user_id' }),
      db.selectAll('course_questions', { select: 'id,course_id,sort_order,text,choices,answer_idx,points', order: 'course_id,sort_order,created_at,id' }),
    ]);
    const stat = new Map();
    for (const e of enrolls) {
      const s = stat.get(e.course_id) || { total: 0, completed: 0 };
      s.total++; if (e.status === 'completed') s.completed++;
      stat.set(e.course_id, s);
    }
    return {
      courses: courses.map(c => Object.assign({}, c, { enrollTotal: (stat.get(c.id) || {}).total || 0, enrollCompleted: (stat.get(c.id) || {}).completed || 0 })),
      items, questions, users: users.filter(u => u.status === 'active'), groups, members,
    };
  },

  async 'course.save'({ db, body }) {
    const row = {
      title: str(body.title, 200, '과정 이름'),
      description: str(body.description, 2000, '설명', true),
      kind: KINDS.includes(body.kind) ? body.kind : 'etc',
      due_days: intIn(body.dueDays, 1, 3650, '수료 기한(일)', true),
      require_exam: body.requireExam === true,
      exam_pass_score: intIn(body.examPassScore === undefined || body.examPassScore === '' ? 60 : body.examPassScore, 1, 100, '합격 점수'),
      exam_max_tries: intIn(body.examMaxTries === undefined || body.examMaxTries === '' ? 3 : body.examMaxTries, 1, 20, '응시 횟수'),
      cert_enabled: body.certEnabled !== false,
      cert_issuer: str(body.certIssuer, 100, '발급 기관', true),
      cert_hours: (() => { const n = Number(body.certHours === undefined || body.certHours === '' ? 1 : body.certHours); if (!Number.isFinite(n) || n < 0 || n > 999) throw new HttpError(400, '교육 시간이 올바르지 않습니다.'); return Math.round(n * 10) / 10; })(),
      updated_at: new Date().toISOString(),
    };
    if (body.id) {
      needUuid(body.id, '과정');
      const cur = await one(db, 'courses', body.id);
      if (!cur) throw new HttpError(404, '과정을 찾을 수 없습니다.');
      const upd = (await db.update('courses', [['id', 'eq', body.id]], row))[0];
      return { course: upd };
    }
    const created = (await db.insert('courses', [Object.assign({ status: 'draft' }, row)]))[0];
    return { course: created };
  },

  /** 공개 상태 바꾸기: draft(준비 중) → published(수강 가능) → stopped(중지) */
  async 'course.status'({ db, body }) {
    needUuid(body.id, '과정');
    if (!STATUSES.includes(body.status)) throw new HttpError(400, '상태가 올바르지 않습니다.');
    const cur = await one(db, 'courses', body.id);
    if (!cur) throw new HttpError(404, '과정을 찾을 수 없습니다.');
    if (body.status === 'published') {
      const items = await db.select('course_items', { select: 'id,required', filters: [['course_id', 'eq', body.id]] });
      if (!items.some(i => i.required)) throw new HttpError(400, '필수 항목이 하나 이상 있어야 공개할 수 있습니다. 영상이나 자료를 먼저 추가해 주세요.');
      if (cur.require_exam && !(await db.selectCount('course_questions', { select: 'id', filters: [['course_id', 'eq', body.id]] }))) throw new HttpError(400, '시험이 필수인 과정은 문제가 1개 이상 있어야 공개할 수 있습니다. "시험" 탭에서 문제를 추가해 주세요.');
    }
    return { course: (await db.update('courses', [['id', 'eq', body.id]], { status: body.status, updated_at: new Date().toISOString() }))[0] };
  },

  async 'course.delete'({ db, r2, body }) {
    needUuid(body.id, '과정');
    const cur = await one(db, 'courses', body.id, 'id');
    if (!cur) throw new HttpError(404, '과정을 찾을 수 없습니다.');
    const n = await db.selectCount('course_enrollments', { filters: [['course_id', 'eq', body.id]] });
    if (n > 0) throw new HttpError(409, '수강 기록이 있는 과정은 삭제할 수 없습니다. "중지"로 바꿔 주세요.', null, { enrollments: n });
    const items = await db.select('course_items', { select: 'r2_key', filters: [['course_id', 'eq', body.id]] });
    await db.remove('courses', [['id', 'eq', body.id]]);                      // 항목은 함께 지워진다
    for (const it of items) { try { await r2.remove(it.r2_key); } catch (e) { console.error('[course] 파일 삭제 실패', it.r2_key); } }
    return { ok: true };
  },

  /* ── 구성(영상·자료) ── */
  async 'item.add'({ db, r2, body }) {
    needUuid(body.courseId, '과정');
    if (!(await one(db, 'courses', body.courseId, 'id'))) throw new HttpError(404, '과정을 찾을 수 없습니다.');
    const r2Key = typeof body.r2Key === 'string' ? body.r2Key : '';
    if (!KEY_RE.test(r2Key)) throw new HttpError(400, '업로드된 파일 정보가 올바르지 않습니다.');
    const fileType = FILE_TYPE_BY_EXT[r2Key.split('.').pop().toLowerCase()];
    const head = await r2.head(r2Key);
    if (!head.exists) throw new HttpError(400, '파일이 아직 업로드되지 않았거나 만료되었습니다. 다시 올려 주세요.');
    let dur = null;
    if (fileType === 'video') dur = intIn(Math.round(Number(body.durationSec)), 1, 24 * 3600, '영상 길이(초)');
    const last = await db.select('course_items', { select: 'sort_order', filters: [['course_id', 'eq', body.courseId]], order: 'sort_order.desc', limit: 1 });
    const item = (await db.insert('course_items', [{
      course_id: body.courseId, sort_order: last.length ? last[0].sort_order + 1 : 0,
      title: str(body.title, 200, '항목 제목'), r2_key: r2Key, file_type: fileType, file_size: head.size, duration_sec: dur,
      min_sec: body.minSec === undefined ? 30 : intIn(body.minSec, 0, 3600, '최소 열람 시간(초)'), required: body.required !== false,
    }]))[0];
    return { item };
  },

  async 'item.update'({ db, body }) {
    needUuid(body.id, '항목');
    const cur = await one(db, 'course_items', body.id);
    if (!cur) throw new HttpError(404, '항목을 찾을 수 없습니다.');
    const patch = {};
    if (body.title !== undefined) patch.title = str(body.title, 200, '항목 제목');
    if (body.required !== undefined) patch.required = !!body.required;
    if (body.minSec !== undefined) patch.min_sec = intIn(body.minSec, 0, 3600, '최소 열람 시간(초)');
    if (!Object.keys(patch).length) return { item: cur };
    return { item: (await db.update('course_items', [['id', 'eq', body.id]], patch))[0] };
  },

  /** 위(-1)·아래(+1)로 한 칸 이동 */
  async 'item.move'({ db, body }) {
    needUuid(body.id, '항목');
    const cur = await one(db, 'course_items', body.id);
    if (!cur) throw new HttpError(404, '항목을 찾을 수 없습니다.');
    const list = await db.select('course_items', { select: 'id,sort_order', filters: [['course_id', 'eq', cur.course_id]], order: 'sort_order,created_at,id' });
    const i = list.findIndex(x => x.id === cur.id), j = i + (Number(body.dir) < 0 ? -1 : 1);
    if (j < 0 || j >= list.length) return { ok: true };
    [list[i], list[j]] = [list[j], list[i]];
    for (let k = 0; k < list.length; k++) if (list[k].sort_order !== k) await db.update('course_items', [['id', 'eq', list[k].id]], { sort_order: k });
    return { ok: true };
  },

  async 'item.delete'({ db, r2, body }) {
    needUuid(body.id, '항목');
    const cur = await one(db, 'course_items', body.id);
    if (!cur) throw new HttpError(404, '항목을 찾을 수 없습니다.');
    const n = await db.selectCount('course_progress', { select: 'item_id', filters: [['item_id', 'eq', body.id]] });
    if (n > 0 && body.force !== true) throw new HttpError(409, '이미 학습 기록이 있는 항목입니다. 삭제하면 그 기록도 사라집니다.', null, { progress: n });
    await db.remove('course_items', [['id', 'eq', body.id]]);
    try { await r2.remove(cur.r2_key); } catch (e) { console.error('[course] 파일 삭제 실패', cur.r2_key); }
    return { ok: true };
  },

  /* ── 배정 ── */
  /** 그룹(들)의 현재 구성원 + 개인을 수강자로 등록. 이미 등록된 사람은 건너뛴다. */
  async 'course.assign'({ db, body }) {
    needUuid(body.courseId, '과정');
    const course = await one(db, 'courses', body.courseId);
    if (!course) throw new HttpError(404, '과정을 찾을 수 없습니다.');
    const groupIds = Array.isArray(body.groupIds) ? body.groupIds.filter(x => typeof x === 'string' && x).slice(0, 200) : [];
    const userIds = new Set(Array.isArray(body.userIds) ? body.userIds.filter(x => typeof x === 'string' && x).slice(0, 5000) : []);
    if (!groupIds.length && !userIds.size) throw new HttpError(400, '그룹이나 사람을 선택해 주세요.');
    for (const g of chunks(groupIds, 50)) {
      const rows = await db.selectAll('group_members', { select: 'user_id', filters: [['group_id', 'in', g]], order: 'user_id' });
      rows.forEach(r => userIds.add(r.user_id));
    }
    const active = new Set((await db.selectAll('users', { select: 'id,status', order: 'id' })).filter(u => u.status === 'active').map(u => u.id));
    const targets = [...userIds].filter(id => active.has(id));
    const have = new Set((await db.selectAll('course_enrollments', { select: 'user_id', filters: [['course_id', 'eq', body.courseId]], order: 'user_id' })).map(r => r.user_id));
    const now = Date.now();
    const due = body.dueAt ? (() => { const t = new Date(body.dueAt); if (isNaN(t)) throw new HttpError(400, '기한 날짜가 올바르지 않습니다.'); return t.toISOString(); })() : dueAtFrom(course.due_days, now);
    const add = targets.filter(id => !have.has(id)).map(id => ({ course_id: body.courseId, user_id: id, source: 'admin', status: 'assigned', due_at: due }));
    for (const c of chunks(add, CHUNK)) await db.insert('course_enrollments', c);
    return { added: add.length, skipped: targets.length - add.length, inactive: userIds.size - targets.length };
  },

  async 'enroll.remove'({ db, body }) {
    needUuid(body.id, '수강');
    await db.remove('course_enrollments', [['id', 'eq', body.id]]);   // 진도는 함께 지워진다
    return { ok: true };
  },

  /** 수강 기록 초기화(처음부터 다시 듣게 하기) */
  async 'enroll.reset'({ db, body }) {
    needUuid(body.id, '수강');
    await db.remove('course_progress', [['enrollment_id', 'eq', body.id]]);
    await db.remove('course_attempts', [['enrollment_id', 'eq', body.id]]);
    await db.remove('course_certs', [['enrollment_id', 'eq', body.id]]);
    await db.update('course_enrollments', [['id', 'eq', body.id]], { status: 'assigned', started_at: null, completed_at: null });
    return { ok: true };
  },

  /* ── 시험 문제 ── */
  async 'q.save'({ db, body }) {
    needUuid(body.courseId, '과정');
    if (!(await one(db, 'courses', body.courseId, 'id'))) throw new HttpError(404, '과정을 찾을 수 없습니다.');
    const choices = Array.isArray(body.choices) ? body.choices.map(c => (typeof c === 'string' ? c.trim() : '')).filter(Boolean) : [];
    if (choices.length < 2 || choices.length > 5) throw new HttpError(400, '보기는 2~5개여야 합니다.');
    if (choices.some(c => c.length > 300)) throw new HttpError(400, '보기가 너무 깁니다. (300자 이하)');
    const ans = Number(body.answerIdx);
    if (!Number.isInteger(ans) || ans < 0 || ans >= choices.length) throw new HttpError(400, '정답을 선택해 주세요.');
    const row = { text: str(body.text, 1000, '문제'), choices, answer_idx: ans, points: body.points === undefined || body.points === '' ? 1 : intIn(body.points, 1, 100, '배점') };
    if (body.id) {
      needUuid(body.id, '문제');
      const cur = await one(db, 'course_questions', body.id);
      if (!cur || cur.course_id !== body.courseId) throw new HttpError(404, '문제를 찾을 수 없습니다.');
      return { question: (await db.update('course_questions', [['id', 'eq', body.id]], row))[0] };
    }
    const last = await db.select('course_questions', { select: 'sort_order', filters: [['course_id', 'eq', body.courseId]], order: 'sort_order.desc', limit: 1 });
    return { question: (await db.insert('course_questions', [Object.assign({ course_id: body.courseId, sort_order: last.length ? last[0].sort_order + 1 : 0 }, row)]))[0] };
  },
  async 'q.delete'({ db, body }) {
    needUuid(body.id, '문제');
    await db.remove('course_questions', [['id', 'eq', body.id]]);
    return { ok: true };
  },
  async 'q.move'({ db, body }) {
    needUuid(body.id, '문제');
    const cur = await one(db, 'course_questions', body.id);
    if (!cur) throw new HttpError(404, '문제를 찾을 수 없습니다.');
    const list = await db.select('course_questions', { select: 'id,sort_order', filters: [['course_id', 'eq', cur.course_id]], order: 'sort_order,created_at,id' });
    const i = list.findIndex(x => x.id === cur.id), j = i + (Number(body.dir) < 0 ? -1 : 1);
    if (j < 0 || j >= list.length) return { ok: true };
    [list[i], list[j]] = [list[j], list[i]];
    for (let k = 0; k < list.length; k++) if (list[k].sort_order !== k) await db.update('course_questions', [['id', 'eq', list[k].id]], { sort_order: k });
    return { ok: true };
  },
  /** 응시 횟수를 다 쓴 수강자가 다시 볼 수 있게 응시 기록을 지운다 */
  async 'exam.reset'({ db, body }) {
    needUuid(body.id, '수강');
    await db.remove('course_attempts', [['enrollment_id', 'eq', body.id]]);
    return { ok: true };
  },

  /* ── 수료증 ── */
  async 'cert.get'({ db, body }) {
    needUuid(body.enrollmentId, '수강');
    const e = await one(db, 'course_enrollments', body.enrollmentId);
    if (!e) throw new HttpError(404, '수강 기록을 찾을 수 없습니다.');
    if (e.status !== 'completed') throw new HttpError(400, '수료한 수강자만 수료증이 있습니다.');
    const c = await one(db, 'courses', e.course_id);
    if (!c.cert_enabled) throw new HttpError(404, '이 과정은 수료증을 발급하지 않습니다.');
    return { cert: pubCert(await issueCert(db, e, c)) };
  },
  async 'cert.reissue'({ db, body }) {
    needUuid(body.enrollmentId, '수강');
    const e = await one(db, 'course_enrollments', body.enrollmentId);
    if (!e || e.status !== 'completed') throw new HttpError(400, '수료한 수강자만 수료증을 재발급할 수 있습니다.');
    const c = await one(db, 'courses', e.course_id);
    if (!c.cert_enabled) throw new HttpError(404, '이 과정은 수료증을 발급하지 않습니다.');
    return { cert: pubCert(await reissueCert(db, e, c)) };
  },

  /** 과정별 이수 현황: 사람별 진도·시청 시간·수료일 */
  async 'course.report'({ db, body }) {
    needUuid(body.courseId, '과정');
    const course = await one(db, 'courses', body.courseId);
    if (!course) throw new HttpError(404, '과정을 찾을 수 없습니다.');
    const items = await db.select('course_items', { select: 'id,title,file_type,duration_sec,min_sec,required', filters: [['course_id', 'eq', body.courseId]], order: 'sort_order,created_at,id' });
    const enrolls = await db.selectAll('course_enrollments', { select: '*', filters: [['course_id', 'eq', body.courseId]], order: 'id' });
    const prog = items.length ? await db.selectAll('course_progress', { select: '*', filters: [['item_id', 'in', items.map(i => i.id)]], order: 'enrollment_id,item_id' }) : [];
    const users = new Map((await db.selectAll('users', { select: 'id,name,dept', order: 'id' })).map(u => [u.id, u]));
    const eids = enrolls.map(e => e.id);
    const attempts = course.require_exam && eids.length ? await db.selectAll('course_attempts', { select: 'enrollment_id,score,passed', filters: [['enrollment_id', 'in', eids]], order: 'enrollment_id,submitted_at' }) : [];
    const certs = eids.length ? await db.selectAll('course_certs', { select: 'enrollment_id,cert_no', filters: [['enrollment_id', 'in', eids]], order: 'enrollment_id' }) : [];
    const attBy = new Map(), certBy = new Map(certs.map(c => [c.enrollment_id, c.cert_no]));
    for (const a of attempts) { if (!attBy.has(a.enrollment_id)) attBy.set(a.enrollment_id, []); attBy.get(a.enrollment_id).push(a); }
    const byEnroll = new Map();
    for (const p of prog) { if (!byEnroll.has(p.enrollment_id)) byEnroll.set(p.enrollment_id, new Map()); byEnroll.get(p.enrollment_id).set(p.item_id, p); }
    const rows = enrolls.map(e => {
      const pm = byEnroll.get(e.id) || new Map();
      const st = courseStatus(items, pm);
      const u = users.get(e.user_id) || {};
      let watched = 0; pm.forEach(p => { watched += Number(p.watched_sec) || 0; });
      return {
        id: e.id, userId: e.user_id, name: u.name || '', dept: u.dept || '', status: e.status, pct: e.status === 'completed' || e.status === 'exam_pending' ? 100 : st.pct,
        tries: (attBy.get(e.id) || []).length, bestScore: (attBy.get(e.id) || []).length ? Math.max(...attBy.get(e.id).map(a => a.score)) : null, certNo: certBy.get(e.id) || null,
        doneCount: st.doneCount, total: st.total, watchedSec: Math.round(watched), assignedAt: e.assigned_at, dueAt: e.due_at, startedAt: e.started_at, completedAt: e.completed_at,
      };
    }).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ko'));
    return { course, rows };
  },
};

/** 관리 함수에서 호출: 'course.*' / 'item.*' / 'enroll.*' 이면 처리하고, 아니면 undefined */
async function handle(ctx) {
  const fn = actions[ctx.body && ctx.body.action];
  if (!fn) return undefined;
  try { return await fn(ctx); }
  finally { require('./course-cache').clear(); }   // 관리자가 바꾼 내용이 수강자 쪽 기억에 남지 않도록 (같은 서버에서는 바로)
}

module.exports = { handle, actions, KEY_RE };
