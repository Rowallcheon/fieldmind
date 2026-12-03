'use strict';
// POST /api/auth-session  →  { user:{id,name,dept,role,status} }
// 새로고침 후 로그인 복원: 토큰이 유효하고 계정이 활성일 때만 최신 회원 정보를 돌려준다.
const { handler, HttpError } = require('./_lib/http');

async function run({ user, db }) {
  const rows = await db.select('users', { select: 'id,name,dept,role,status', filters: [['id', 'eq', user.id]], limit: 1 });
  const u = rows[0];
  if (!u || u.status !== 'active') throw new HttpError(401, '로그인이 필요합니다. 다시 로그인해 주세요.');
  return { user: { id: u.id, name: u.name, dept: u.dept || '', role: u.role === 'admin' ? 'admin' : 'user', status: u.status } };
}

module.exports = handler(run, { auth: 'user' });
module.exports.run = run;
