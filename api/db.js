'use strict';
// POST /api/db  { method, path, query, prefer, accept, body }
// 화면의 supabase-js 요청을 받아, 로그인한 사람의 권한을 확인한 뒤 서버 키로 Supabase 에 대신 보낸다.
// 응답은 Supabase(PostgREST)가 주는 모양 그대로 돌려준다 → 화면 코드는 바꾸지 않아도 된다.
// 규칙: api/_lib/dbproxy.js
const { HttpError, authenticate, readBody } = require('./_lib/http');
const { makeDb } = require('./_lib/db');
const { plan, execute } = require('./_lib/dbproxy');
const { handleAi } = require('./_lib/ai');

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const fail = (status, message, code) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify({ message, code: code || 'PG' + status })); };
  try {
    if (req.method !== 'POST') throw new HttpError(405, '허용되지 않는 요청입니다.');
    const body = await readBody(req, 4 * 1024 * 1024);
    if (body && body.request && body.model && !body.path) return handleAi(req, res, body);   // /api/ai (vercel.json)
    const db = makeDb();
    const user = await authenticate(req, db);
    const p = plan(body, user);
    const out = await execute(p, user, { db });
    res.statusCode = out.status;
    Object.entries(out.headers).forEach(([k, v]) => res.setHeader(k, v));
    res.setHeader('Access-Control-Expose-Headers', 'content-range, x-next-offset');
    res.end(out.body || '');
  } catch (e) {
    if (e instanceof HttpError) {
      if (e.detail) console.error('[db]', e.status, e.message, JSON.stringify(e.detail));
      return fail(e.status, e.message, e.extra && e.extra.code);
    }
    console.error('[db] unexpected', e && e.stack || e);
    fail(500, '서버 오류가 발생했습니다.');
  }
};
