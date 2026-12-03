'use strict';
// 구글 드라이브 연결 도구 단위 시험 (네트워크 없음). 실행: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { parseFolderId, signJwt, makeDrive, tokenCache } = require('../api/_lib/gdrive');

test('폴더 링크·아이디에서 폴더 아이디를 뽑는다', () => {
  const id = '1O64w-tC6iiws92DiZ4P8bjpATezGhxfH';
  assert.equal(parseFolderId('https://drive.google.com/drive/folders/' + id + '?usp=drive_link'), id);
  assert.equal(parseFolderId('https://drive.google.com/drive/u/0/folders/' + id), id);
  assert.equal(parseFolderId('https://drive.google.com/open?id=' + id), id);
  assert.equal(parseFolderId('  ' + id + '  '), id);
  assert.equal(parseFolderId(''), null); assert.equal(parseFolderId('폴더'), null); assert.equal(parseFolderId('a b'), null); assert.equal(parseFolderId(null), null);
});

test('서비스 계정 JWT는 RS256으로 서명되고 공개키로 검증된다', () => {
  const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const jwt = signJwt({ client_email: 'a@b.iam.gserviceaccount.com', private_key: kp.privateKey }, 'https://oauth2.googleapis.com/token', 1700000000);
  const [h, c, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  const claim = JSON.parse(Buffer.from(c, 'base64url'));
  assert.deepEqual(claim, { iss: 'a@b.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/drive.readonly', aud: 'https://oauth2.googleapis.com/token', iat: 1700000000, exp: 1700003600 });
  assert.equal(crypto.createVerify('RSA-SHA256').update(h + '.' + c).verify(kp.publicKey, Buffer.from(s, 'base64url')), true);
  assert.ok(!/[+/=]/.test(jwt), 'base64url 형식');
});

test('설정이 없거나 잘못되면 안내 메시지로 실패한다', () => {
  assert.throws(() => makeDrive({}), e => e.status === 500 && e.message.includes('설정되지 않았습니다'));
  assert.throws(() => makeDrive({ GOOGLE_SERVICE_ACCOUNT_JSON: '{not json' }), e => e.status === 500 && e.message.includes('올바르지 않습니다'));
  assert.throws(() => makeDrive({ GOOGLE_SERVICE_ACCOUNT_JSON: '{"client_email":"a"}' }), e => e.status === 500);
});

test('목록 쪽 나누기와 오류 번호별 안내, 토큰 재사용', async () => {
  tokenCache.clear();
  const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push(url);
    const json = (st, o) => ({ ok: st < 300, status: st, json: async () => o, arrayBuffer: async () => Buffer.from('x') });
    if (url.endsWith('/token')) return json(200, { access_token: 'T', expires_in: 3600 });
    if (opts.headers.Authorization !== 'Bearer T') return json(401, {});
    const u = new URL(url);
    if (u.pathname === '/drive/v3/files') return u.searchParams.get('pageToken') ? json(200, { files: [{ id: 'b', name: 'B', mimeType: 'application/pdf', size: '5' }] }) : json(200, { files: [{ id: 'a', name: 'A', mimeType: 'application/vnd.google-apps.folder' }], nextPageToken: 'p2' });
    if (u.pathname.endsWith('/nope')) return json(404, {});
    if (u.pathname.endsWith('/locked')) return json(403, {});
    return json(500, {});
  };
  const d = makeDrive({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'x@y', private_key: kp.privateKey }), GOOGLE_DRIVE_API: 'http://g/drive/v3', GOOGLE_TOKEN_URL: 'http://g/token' }, fakeFetch);
  const list = await d.children('F');
  assert.deepEqual(list, [{ id: 'a', name: 'A', mimeType: 'application/vnd.google-apps.folder', size: null }, { id: 'b', name: 'B', mimeType: 'application/pdf', size: 5 }]);
  assert.equal(calls.filter(u => u.endsWith('/token')).length, 1);
  await d.children('F'); assert.equal(calls.filter(u => u.endsWith('/token')).length, 1, '토큰 재사용');
  await assert.rejects(d.fileInfo('nope'), e => e.status === 404 && e.message.includes('공유'));
  await assert.rejects(d.fileInfo('locked'), e => e.status === 403 && e.message.includes('편집자'));
  await assert.rejects(d.fileInfo('boom'), e => e.status === 502);
});
