'use strict';
// POST /api/user-admin  { op, ... }  — 관리자 전용 회원 관리 (브라우저가 회원 표를 직접 고치지 못하게 서버가 대신 한다)
//  op 'create'  { users:[{id,pw,name,dept,role}] }          → { inserted:[id…], skipped:[id…] }  (만든 계정은 모두 첫 로그인 때 비밀번호 변경 필요)
//  op 'update'  { id, changes:{name,dept,role,status,newId,pw} } → { ok:true }
//  op 'delete'  { ids:[…] }                                  → { deleted:n }
//  op 'status'  { ids:[…], status:'active'|'inactive' }      → { changed:n }
// 규칙: 관리자 권한(role=admin)을 주거나 관리자 계정을 고치는 것은 최종관리자(admin)만 할 수 있다.
//       본인 계정은 삭제·비활성화·권한 변경을 할 수 없고, 최종관리자 계정의 아이디는 바꿀 수 없다.
const { handler, HttpError, clearAuthCache, hasMustChangeColumn } = require('./_lib/http');
const { SUPER_ADMIN_ID, sameAsName } = require('./_lib/auth');

const MAX_CREATE = 200, MAX_IDS = 500, CHUNK = 100;

function needId(v, label = '아이디') {
  if (typeof v !== 'string') throw new HttpError(400, label + '가 올바르지 않습니다.');
  const s = v.trim();
  if (!s || s.length > 100 || /[\s\u0000-\u001f]/.test(s)) throw new HttpError(400, label + '가 올바르지 않습니다. (공백 없이 100자 이하)');
  return s;
}
function str(v, max, label, optional = false) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s && !optional) throw new HttpError(400, label + '을(를) 입력해 주세요.');
  if (s.length > max) throw new HttpError(400, label + '이(가) 너무 깁니다.');
  return s;
}
function pwOk(v, label = '비밀번호') {
  if (typeof v !== 'string' || v.length < 1) throw new HttpError(400, label + '를 입력해 주세요.');
  if (v.length > 100) throw new HttpError(400, label + '가 너무 깁니다.');
  return v;
}
const chunks = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

// 이 관리자가 이 대상 계정을 고쳐도 되는지: 최종관리자는 모두, 그 밖의 관리자는 일반 회원(과 본인)만
function mayTouch(actor, target) {
  if (actor.id === SUPER_ADMIN_ID) return true;
  if (target.id === SUPER_ADMIN_ID) return false;
  return target.role !== 'admin' || target.id === actor.id;
}
async function loadTargets(db, ids) {
  const rows = [];
  for (const part of chunks(ids, CHUNK)) rows.push(...await db.select('users', { select: 'id,name,role,status', filters: [['id', 'in', part]] }));
  return rows;
}
function idList(v) {
  if (!Array.isArray(v) || !v.length) throw new HttpError(400, '대상을 선택해 주세요.');
  if (v.length > MAX_IDS) throw new HttpError(400, '한 번에 ' + MAX_IDS + '명까지 처리할 수 있습니다.');
  return [...new Set(v.map(x => needId(x)))];
}

const ops = {
  async create({ db, user, body }) {
    const list = Array.isArray(body.users) ? body.users : [];
    if (!list.length) throw new HttpError(400, '등록할 회원이 없습니다.');
    if (list.length > MAX_CREATE) throw new HttpError(400, '한 번에 ' + MAX_CREATE + '명까지 등록할 수 있습니다.');
    // 형식이 틀린 줄은 건너뛰고(invalid) 나머지를 저장한다. 권한(관리자 지정)을 어기면 전체를 거절한다.
    const rows = [], invalid = [], seen = new Set();
    for (const u of list) {
      const role = u && u.role === 'admin' ? 'admin' : 'user';
      if (role === 'admin' && user.id !== SUPER_ADMIN_ID) throw new HttpError(403, '관리자 권한은 최종관리자(admin)만 줄 수 있습니다.');
      try {
        const row = { id: needId(u && u.id), pw: pwOk(u && u.pw), name: str(u && u.name, 100, '이름'), dept: str(u && u.dept, 200, '소속', true), role };
        if (seen.has(row.id)) { invalid.push(row.id); continue; }
        row.must_change = true;   // 새로 만든 계정은 모두 첫 로그인 때 비밀번호를 바꾸게 한다(이름과 같은 값으로는 못 바꿈)
        seen.add(row.id); rows.push(row);
      } catch (e) { if (!(e instanceof HttpError)) throw e; invalid.push(String(u && u.id || '')); }
    }
    if (rows.length && !(await hasMustChangeColumn(db))) throw new HttpError(503, '데이터베이스 준비(첫 비밀번호 변경 기능)가 끝나지 않아 계정을 만들 수 없습니다. 관리자에게 문의해 주세요.');   // 표시 없이 만들어지는 계정이 없도록
    const inserted = rows.length ? ((await db.rpc('auth_create_users', { p_rows: rows })) || []) : [];
    const got = new Set(inserted);
    return { ok: true, inserted, skipped: rows.map(r => r.id).filter(i => !got.has(i)), invalid };
  },

  async update({ db, user, body }) {
    const id = needId(body.id), ch = body.changes && typeof body.changes === 'object' ? body.changes : {};
    const target = (await loadTargets(db, [id]))[0];
    if (!target) throw new HttpError(404, '회원을 찾을 수 없습니다.');
    if (!mayTouch(user, target)) throw new HttpError(403, '관리자 계정은 최종관리자(admin)만 수정할 수 있습니다.');
    const patch = {};
    if (ch.name !== undefined) patch.name = str(ch.name, 100, '이름');
    if (ch.dept !== undefined) patch.dept = str(ch.dept, 200, '소속', true);
    if (ch.role !== undefined) {
      if (ch.role !== 'admin' && ch.role !== 'user') throw new HttpError(400, '권한 값이 올바르지 않습니다.');
      if (ch.role !== target.role) {
        if (id === user.id) throw new HttpError(403, '본인 권한은 변경할 수 없습니다.');
        if (user.id !== SUPER_ADMIN_ID) throw new HttpError(403, '관리자 권한은 최종관리자(admin)만 줄 수 있습니다.');
        patch.role = ch.role;
      }
    }
    if (ch.status !== undefined) {
      if (ch.status !== 'active' && ch.status !== 'inactive') throw new HttpError(400, '상태 값이 올바르지 않습니다.');
      if (ch.status === 'inactive' && id === user.id) throw new HttpError(403, '본인 계정을 비활성화할 수 없습니다.');
      patch.status = ch.status;
    }
    let finalId = id;
    if (ch.newId !== undefined && needId(ch.newId, '새 아이디') !== id) {
      const nid = needId(ch.newId, '새 아이디');
      if (id === SUPER_ADMIN_ID || nid === SUPER_ADMIN_ID) throw new HttpError(403, '최종관리자 아이디는 바꿀 수 없고, 다른 계정이 쓸 수도 없습니다.');
      if ((await loadTargets(db, [nid])).length) throw new HttpError(409, '이미 사용 중인 아이디입니다.');
      patch.id = nid; finalId = nid;
    }
    if (Object.keys(patch).length) {
      const rows = await db.update('users', [['id', 'eq', id]], patch);
      if (!rows.length) throw new HttpError(404, '회원을 찾을 수 없습니다.');
    }
    if (ch.pw !== undefined && ch.pw !== '') {
      pwOk(ch.pw);
      const toName = sameAsName(ch.pw, patch.name !== undefined ? patch.name : target.name);
      if (ch.pw.length < 4 && !toName) throw new HttpError(400, '비밀번호는 4자 이상이어야 합니다.');   // 이름(처음 비밀번호)은 3글자여도 된다
      if (toName && !(await hasMustChangeColumn(db))) throw new HttpError(503, '데이터베이스 준비(첫 비밀번호 변경 기능)가 끝나지 않아 비밀번호를 이름으로 지정할 수 없습니다.');
      if (!(await db.rpc('auth_set_password', { p_id: finalId, p_pw: ch.pw }))) throw new HttpError(500, '비밀번호 변경에 실패했습니다.');
      if (toName) await db.update('users', [['id', 'eq', finalId]], { must_change_pw: true });   // 이름으로 되돌리면 다시 첫 로그인 때 바꾸게 한다
    }
    return { ok: true, id: finalId };
  },

  async delete({ db, user, body }) {
    const ids = idList(body.ids);
    if (ids.includes(user.id)) throw new HttpError(403, '본인 계정은 삭제할 수 없습니다.');
    const targets = await loadTargets(db, ids);
    if (targets.some(t => t.id === SUPER_ADMIN_ID)) throw new HttpError(403, '최종관리자 계정은 삭제할 수 없습니다.');
    if (targets.some(t => !mayTouch(user, t))) throw new HttpError(403, '관리자 계정은 최종관리자(admin)만 삭제할 수 있습니다.');
    let n = 0;
    for (const part of chunks(targets.map(t => t.id), CHUNK)) n += (await db.remove('users', [['id', 'in', part]])).length;
    return { ok: true, deleted: n };
  },

  async status({ db, user, body }) {
    const status = body.status;
    if (status !== 'active' && status !== 'inactive') throw new HttpError(400, '상태 값이 올바르지 않습니다.');
    const ids = idList(body.ids);
    if (status === 'inactive' && ids.includes(user.id)) throw new HttpError(403, '본인 계정을 비활성화할 수 없습니다.');
    const targets = await loadTargets(db, ids);
    if (status === 'inactive' && targets.some(t => t.id === SUPER_ADMIN_ID)) throw new HttpError(403, '최종관리자 계정은 비활성화할 수 없습니다.');
    if (targets.some(t => !mayTouch(user, t))) throw new HttpError(403, '관리자 계정은 최종관리자(admin)만 수정할 수 있습니다.');
    let n = 0;
    for (const part of chunks(targets.map(t => t.id), CHUNK)) n += (await db.update('users', [['id', 'in', part]], { status })).length;
    return { ok: true, changed: n };
  },
};

async function run(ctx) {
  const op = ctx.body && ctx.body.op;
  if (typeof op !== 'string' || !Object.prototype.hasOwnProperty.call(ops, op)) throw new HttpError(400, '지원하지 않는 요청입니다.');
  try { return await ops[op](ctx); } finally { clearAuthCache(); }   // 권한·상태·아이디를 바꿨을 수 있으니 로그인 확인 기억을 비운다
}

module.exports = handler(run, { auth: 'admin' });
module.exports.run = run;
