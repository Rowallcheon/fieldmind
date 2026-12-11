'use strict';
// POST /api/auth-password  { current, next }  →  { ok:true }
// 내 비밀번호 바꾸기 (현재 비밀번호를 다시 확인한다).
const { handler, HttpError } = require('./_lib/http');
const { clearAuthCache } = require('./_lib/http');
const { tooMany, noteFail, clientKey, sameAsName } = require('./_lib/auth');

async function run({ body, user, db, req }) {
  const current = typeof body.current === 'string' ? body.current : '';
  const next = typeof body.next === 'string' ? body.next : '';
  if (!current || !next) throw new HttpError(400, '모든 항목을 입력해 주세요.');
  if (next.length > 100) throw new HttpError(400, '새 비밀번호가 너무 깁니다.');
  if (sameAsName(next, user.name)) throw new HttpError(400, '비밀번호는 이름과 같게 할 수 없습니다. 다른 비밀번호를 입력해 주세요.');
  if (next.length < 4) throw new HttpError(400, '새 비밀번호는 4자 이상이어야 합니다.');
  if (next === current) throw new HttpError(400, '현재 비밀번호와 동일한 비밀번호입니다.');
  const now = Date.now(), key = 'pw|' + clientKey(user.id, req);
  if (tooMany(key, now)) throw new HttpError(429, '시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.');
  const ok = await db.rpc('auth_login', { p_id: user.id, p_pw: current });
  if (!ok) { noteFail(key, now); throw new HttpError(403, '현재 비밀번호가 올바르지 않습니다.'); }
  const done = await db.rpc('auth_set_password', { p_id: user.id, p_pw: next });
  if (!done) throw new HttpError(500, '변경에 실패했습니다. 다시 시도해 주세요.');
  if (user.mustChangePw) { await db.update('users', [['id', 'eq', user.id]], { must_change_pw: false }); clearAuthCache(); }   // 처음 비밀번호를 바꿨으니 제한을 푼다
  return { ok: true };
}

// /api/auth-session 도 여기로 온다(vercel.json). 비밀번호 변경은 항상 current·next 를 보내고, 로그인 복원은 빈 요청이다.
const session = require('./_lib/auth-session');
async function dispatch(ctx) {
  const b = ctx.body || {};
  return ('current' in b || 'next' in b) ? run(ctx) : session.run(ctx);
}
module.exports = handler(dispatch, { auth: 'user', allowMustChange: true });   // 비밀번호를 바꿔야 하는 회원도 이 함수만은 쓸 수 있다
module.exports.run = run;
