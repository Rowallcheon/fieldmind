'use strict';
// POST /api/auth-login  { id, pw }  →  { token, expiresIn, user:{id,name,dept,role,status} }
// 챗봇 화면 로그인. 같은 토큰으로 자료실도 쓴다. 마지막 로그인 시각을 기록한다.
const { handler } = require('./_lib/http');
const { login } = require('./_lib/auth');

async function run({ body, db, req }) {
  return login(db, body, req, { recordLogin: true });
}

module.exports = handler(run, { auth: 'none' });
module.exports.run = run;
