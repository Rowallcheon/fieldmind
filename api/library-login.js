'use strict';
// POST /api/library-login  { id, pw }  →  { token, expiresIn, user }
// 챗봇 로그인과 같은 아이디/비밀번호를 서버에서 확인하고, 자료실용 토큰을 발급합니다. (확인은 api/_lib/auth.js 공통)
const { handler } = require('./_lib/http');
const { login } = require('./_lib/auth');

async function run({ body, db, req }) {
  const r = await login(db, body, req);
  return { token: r.token, expiresIn: r.expiresIn, user: { id: r.user.id, name: r.user.name, role: r.user.role } };
}

module.exports = handler(run, { auth: 'none' });
module.exports.run = run;
