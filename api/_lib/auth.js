'use strict';
// 로그인 공통: 챗봇 로그인(/api/auth-login)과 자료실 로그인(/api/library-login)이 같은 확인을 쓴다.
// 비밀번호는 DB 안에서 암호화(bcrypt)되어 있고, 비교도 DB 함수(auth_login)가 한다. 이 파일은 비밀번호를 저장하거나 돌려주지 않는다.
const { HttpError, signToken, TOKEN_TTL_SEC, readMustChange } = require('./http');

const SUPER_ADMIN_ID = 'admin';    // 최종관리자: 관리자 권한을 줄 수 있는 유일한 계정

// 서버 인스턴스 안에서의 간단한 무차별 대입 완화 (인스턴스가 여러 개면 완전하지는 않음)
const fails = new Map();
const MAX_FAILS = 8, WINDOW_MS = 10 * 60 * 1000;
function tooMany(key, now) {
  const f = fails.get(key);
  return !!f && now - f.first < WINDOW_MS && f.n >= MAX_FAILS;
}
function noteFail(key, now) {
  const f = fails.get(key);
  if (!f || now - f.first >= WINDOW_MS) fails.set(key, { n: 1, first: now });
  else f.n++;
  if (fails.size > 5000) fails.clear();
}
function clientKey(id, req) {
  const ip = String((req && req.headers && (req.headers['x-forwarded-for'] || '')) || '').split(',')[0].trim();
  return String(id).toLowerCase() + '|' + ip;
}

// 비밀번호가 이름과 같은지 (처음 비밀번호 = 이름). 공백·대소문자·한글 조합 방식 차이는 같은 것으로 본다.
const nameKey = v => String(v == null ? '' : v).normalize('NFC').replace(/\s+/g, '').toLowerCase();
function sameAsName(pw, name) { const k = nameKey(name); return k !== '' && nameKey(pw) === k; }

/** 아이디·비밀번호 확인 → { token, expiresIn, user } (user에는 비밀번호가 없다) */
async function login(db, body, req, opts = {}) {
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  const pw = typeof body.pw === 'string' ? body.pw : '';
  if (!id || !pw || id.length > 100 || pw.length > 200) throw new HttpError(400, '아이디와 비밀번호를 입력해 주세요.');
  const now = Date.now(), key = clientKey(id, req);
  if (tooMany(key, now)) throw new HttpError(429, '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.');
  const u = await db.rpc('auth_login', { p_id: id, p_pw: pw });
  if (!u) {
    noteFail(key, now);
    await new Promise(r => setTimeout(r, opts.failDelayMs === undefined ? 300 : opts.failDelayMs));
    throw new HttpError(401, '아이디 또는 비밀번호가 올바르지 않습니다.');
  }
  if (u.status !== 'active') throw new HttpError(403, '비활성화된 계정입니다.');
  fails.delete(key);
  const role = u.role === 'admin' ? 'admin' : 'user';
  if (opts.recordLogin) { try { await db.update('users', [['id', 'eq', u.id]], { last_login: new Date(now).toISOString() }); } catch (e) { /* last_login 열이 없어도 로그인은 된다 */ } }
  const mustChangePw = await readMustChange(db, u.id);
  return { token: signToken({ uid: u.id, name: u.name, role }), expiresIn: TOKEN_TTL_SEC, user: { id: u.id, name: u.name, dept: u.dept || '', role, status: u.status, mustChangePw } };
}

module.exports = { login, sameAsName, SUPER_ADMIN_ID, tooMany, noteFail, clientKey, _fails: fails };
