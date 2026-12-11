'use strict';
// POST /api/ai (→ vercel.json 이 /api/db 로 보냄, 서버 함수 개수 제한 12개 때문)  { model, request }  →  Gemini generateContent 응답 그대로
// Gemini API 키는 서버에만 있다(Vercel 환경변수 GEMINI_API_KEY, 없으면 잠긴 app_settings 표). 화면은 키를 받지 않는다.
const { HttpError, authenticate } = require('./http');
const { makeDb } = require('./db');

const MODEL_RE = /^gemini-[a-z0-9.\-]{1,60}$/;
let cache = { key: '', at: 0 };

async function getKey(db, env = process.env) {
  if (env.GEMINI_API_KEY) return env.GEMINI_API_KEY;
  if (cache.key && Date.now() - cache.at < 60 * 1000) return cache.key;
  const rows = await db.select('app_settings', { select: 'value', filters: [['key', 'eq', 'gemini_api_key']], limit: 1 });
  cache = { key: (rows[0] && rows[0].value) || '', at: Date.now() };
  return cache.key;
}

async function handleAi(req, res, body0) {
  res.setHeader('Cache-Control', 'no-store');
  const send = (status, text) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(text); };
  try {
    if (req.method !== 'POST') throw new HttpError(405, '허용되지 않는 요청입니다.');
    const db = makeDb();
    const body = body0;
    await authenticate(req, db);
    const model = String(body.model || '');
    if (!MODEL_RE.test(model) || !body.request || typeof body.request !== 'object') throw new HttpError(400, '요청 형식이 올바르지 않습니다.');
    const key = await getKey(db);
    if (!key) throw new HttpError(503, 'Gemini API 키가 설정되지 않았습니다.');
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body.request),
    });
    send(r.status, await r.text());
  } catch (e) {
    if (e instanceof HttpError) {
      if (e.detail) console.error('[ai]', e.status, e.message, JSON.stringify(e.detail));
      return send(e.status, JSON.stringify({ error: { message: e.message, code: e.extra && e.extra.code } }));
    }
    console.error('[ai] unexpected', e && e.stack || e);
    send(500, JSON.stringify({ error: { message: '서버 오류가 발생했습니다.' } }));
  }
}
module.exports = { handleAi, getKey, _resetCache: () => { cache = { key: '', at: 0 }; } };
