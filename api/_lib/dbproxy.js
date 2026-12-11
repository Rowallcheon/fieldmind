'use strict';
// 브라우저의 DB 요청을 서버가 대신 보낸다 (설계: docs/보안강화_설계.md 2·3단계).
// 화면은 예전처럼 supabase-js 로 요청을 만들지만, 그 요청은 Supabase 가 아니라 /api/db 로 온다.
// 여기서 로그인한 사람의 권한을 확인하고, 허용된 요청만 서비스 키로 Supabase(PostgREST)에 전달한다.
// 브라우저(anon)는 아래 표들에 직접 접근할 수 없다.
const { HttpError } = require('./http');

const SUPER_ADMIN_ID = 'admin';
const MAX_RESP_BYTES = 3 * 1024 * 1024;   // 서버 함수 응답 한도(4.5MB)보다 작게. 넘으면 나눠 보낸다
const PAGE = 1000;                        // PostgREST 기본 최대 행 수
const SOFT_RESP_BYTES = Math.floor(MAX_RESP_BYTES * 0.8);   // 큰 표를 모아 받다가 이만큼 차면 멈추고 나머지는 다음 요청으로
const USER_COLS = ['id', 'name', 'dept', 'role', 'status', 'created_at', 'last_login'];

// 권한 종류: user(로그인한 누구나) · own(관리자는 전체, 일반은 본인 행만) · scope(관리자는 전체, 일반은 내 그룹 범위만)
//            admin(관리자만) · super(최종관리자 admin 계정만) · none(아무도 — 전용 서버 함수 사용)
const TABLES = {
  products:       { select: 'scope', insert: 'admin', update: 'admin', delete: 'admin', pk: 'id', scope: ['id', 'pids'] },
  models:         { select: 'scope', insert: 'admin', update: 'admin', delete: 'admin', pk: 'id', scope: ['product_id', 'pids'] },
  documents:      { select: 'scope', insert: 'admin', update: 'admin', delete: 'admin', pk: 'id', scope: ['model_id', 'mids'], chunk: 100 },   // 본문이 커서 100줄씩 받아 모은다
  groups:         { select: 'scope', insert: 'admin', update: 'admin', delete: 'admin', pk: 'id', scope: ['id', 'gids'] },
  group_products: { select: 'scope', insert: 'admin', update: 'admin', delete: 'admin', pk: 'group_id,product_id', scope: ['group_id', 'gids'] },
  group_members:  { select: 'own',   insert: 'admin', update: 'admin', delete: 'admin', pk: 'group_id,user_id', owner: 'user_id' },
  notices:        { select: 'user',  insert: 'admin', update: 'admin', delete: 'admin', pk: 'id' },
  inquiries:      { select: 'own',   insert: 'own',   update: 'admin', delete: 'own',   pk: 'id', owner: 'user_id' },
  user_chat_logs: { select: 'own',   insert: 'own',   update: 'admin', delete: 'own',   pk: 'id', owner: 'user_id' },
  chat_logs:      { select: 'admin', insert: 'user',  update: 'admin', delete: 'admin', pk: 'id' },
  app_settings:   { select: 'user',  insert: 'super', update: 'super', delete: 'super', pk: 'key', secret: ['value'] },
  users:          { select: 'own',   insert: 'none',  update: 'none',  delete: 'none',  pk: 'id', owner: 'id', cols: USER_COLS, secret: ['pw', 'pw_hash', 'must_change_pw'] },
};
const RPCS = { get_db_usage: 'admin', get_storage_usage: 'admin' };
const HIDDEN_SETTINGS = ['gemini_api_key'];   // 값은 서버에만. 화면에는 앞 8자리만 보여 준다

const COL_RE = /^[a-z_][a-z0-9_]*$/;
const FILTER_RE = /^(eq|neq|gt|gte|lt|lte|in|is)\.([\s\S]*)$/;
const RESERVED = ['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'];
const PREFER_OK = /^(return=(minimal|representation|headers-only)|count=(exact|planned|estimated)|resolution=(merge-duplicates|ignore-duplicates)|missing=default)$/;

const bad = msg => new HttpError(400, msg || '허용되지 않는 요청입니다.');
const deny = () => new HttpError(403, '권한이 없습니다.');

function colList(s) {
  const v = String(s).replace(/\s+/g, '');
  if (!v || !/^[A-Za-z0-9_,*]+$/.test(v)) throw bad();
  const cols = v.split(',');
  cols.forEach(c => { if (c !== '*' && !COL_RE.test(c)) throw bad(); });
  return cols;
}

/** insert 에 붙는 columns 파라미터: supabase-js 는 여러 건을 한 번에 넣을 때 columns="id","model_id",… 처럼 이름마다 큰따옴표를 붙여 보낸다.
 *  이름 하나하나가 따옴표 없이 또는 따옴표로 감싼 영문·숫자·밑줄일 때만 허용하고, 따옴표를 벗겨 돌려준다. */
function columnsList(s) {
  const parts = String(s).replace(/\s+/g, '').split(',');
  if (!parts.length || parts.length > 100) throw bad();
  return parts.map(x => {
    const m = /^"([A-Za-z0-9_]+)"$|^([A-Za-z0-9_]+)$/.exec(x);
    if (!m) throw bad();
    const c = m[1] || m[2];
    if (!COL_RE.test(c)) throw bad();
    return c;
  });
}

function allowed(perm, user) {
  if (perm === 'none') return false;
  if (perm === 'super') return user.id === SUPER_ADMIN_ID && user.role === 'admin';
  if (perm === 'admin') return user.role === 'admin';
  return true;   // user · own · scope (own·scope 는 아래에서 범위를 좁힌다)
}

/**
 * 요청을 검사해 Supabase 로 보낼 내용을 만든다 (부수효과 없음 → 단위 시험 가능)
 * req: { method, path, query, prefer, accept, body }
 * 반환: { kind:'table'|'rpc', table, op, method, params(URLSearchParams), prefer, accept, body, post:{ scope, strip, mask } }
 */
function plan(req, user) {
  const method = String(req.method || 'GET').toUpperCase();
  const m = /^\/rest\/v1\/(rpc\/)?([a-z_]+)$/.exec(String(req.path || ''));
  if (!m) throw bad();
  const prefer = String(req.prefer || '').split(',').map(s => s.trim()).filter(Boolean);
  if (prefer.some(p => !PREFER_OK.test(p))) throw bad();
  const accept = /^application\/(json|vnd\.pgrst\.object\+json)$/.test(String(req.accept || '')) ? req.accept : 'application/json';
  let body = req.body == null || req.body === '' ? undefined : req.body;
  if (body !== undefined) {
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { throw bad(); } }
    if (typeof body !== 'object') throw bad();
  }

  if (m[1]) {   // DB 함수
    const perm = RPCS[m[2]];
    if (!perm || !allowed(perm, user) || (method !== 'POST' && method !== 'GET')) throw deny();
    return { kind: 'rpc', table: m[2], op: 'rpc', method: 'POST', params: new URLSearchParams(), prefer: [], accept: 'application/json', body: body || {}, post: {} };
  }

  const table = m[2], T = TABLES[table];
  if (!T) throw deny();
  const op = { GET: 'select', HEAD: 'select', POST: 'insert', PATCH: 'update', DELETE: 'delete' }[method];
  if (!op) throw bad();
  const upsert = op === 'insert' && prefer.some(p => p.startsWith('resolution='));
  const perms = upsert ? [T.insert, T.update] : [T[op]];
  if (!perms.every(p => allowed(p, user))) throw deny();
  const isAdmin = user.role === 'admin';
  const secret = T.secret || [];

  // 쿼리 검사: 열 이름·연산자만 허용 (or/and/not·관계 끌어오기·별칭 금지)
  const src = new URLSearchParams(String(req.query || ''));
  const params = new URLSearchParams();
  let hasFilter = false, sel = null;
  for (const [k, v] of src) {
    if (k === 'select') { sel = colList(v); continue; }
    if (k === 'columns') { params.append(k, columnsList(v).join(',')); continue; }
    if (k === 'on_conflict') { colList(v).forEach(c => { if (c === '*') throw bad(); }); params.append(k, v.replace(/\s+/g, '')); continue; }
    if (k === 'limit' || k === 'offset') { if (!/^\d{1,7}$/.test(v)) throw bad(); params.append(k, v); continue; }
    if (k === 'order') {
      const parts = v.split(',');
      parts.forEach(p => { const [c, ...mods] = p.split('.'); if (!COL_RE.test(c) || secret.includes(c) || mods.some(x => !/^(asc|desc|nullsfirst|nullslast)$/.test(x))) throw bad(); });
      params.append(k, v); continue;
    }
    if (RESERVED.includes(k) || !COL_RE.test(k)) throw bad();
    if (secret.includes(k) || (T.cols && !T.cols.includes(k))) throw deny();
    if (!FILTER_RE.test(v)) throw bad();
    params.append(k, v); hasFilter = true;
  }
  if ((op === 'update' || op === 'delete') && !hasFilter) throw bad('조건 없는 수정·삭제는 허용되지 않습니다.');

  const post = {};
  // 읽을 열
  if (op === 'select' || prefer.includes('return=representation')) {
    let cols = sel || ['*'];
    if (T.cols) cols = cols.includes('*') ? T.cols.slice() : cols;
    if (T.cols && cols.some(c => !T.cols.includes(c))) throw deny();
    if (cols.some(c => secret.includes(c)) && table !== 'app_settings') throw deny();
    // 일반 사용자의 그룹 범위: 범위 열을 같이 받아 서버에서 거른다
    if (T.scope && !isAdmin && op === 'select') {
      if (method === 'HEAD') throw deny();
      const [col, set] = T.scope;
      if (!cols.includes('*') && !cols.includes(col)) { cols = cols.concat(col); post.strip = col; }
      post.scope = { col, set };
    }
    if (table === 'app_settings') {
      if (!cols.includes('*') && cols.includes('value') && !cols.includes('key')) { cols = cols.concat('key'); post.stripKey = true; }
      post.mask = true;
    }
    if (op === 'select' || sel) params.set('select', cols.join(','));
  }
  // 본인 행만
  if (T.owner && !isAdmin) {
    if (op === 'insert') {
      const rows = Array.isArray(body) ? body : [body];
      if (!body || !rows.length) throw bad();
      rows.forEach(r => { if (!r || typeof r !== 'object') throw bad(); r[T.owner] = user.id; });
    } else params.append(T.owner, 'eq.' + user.id);
  }
  if (table === 'chat_logs' && op === 'insert' && !isAdmin) {
    (Array.isArray(body) ? body : [body]).forEach(r => { if (!r || typeof r !== 'object') throw bad(); r.user_name = user.name; });
  }
  if (op === 'select' && method === 'GET') {
    if (!params.has('order')) params.set('order', T.pk);   // 나눠 받을 때 빠짐·중복이 없도록 항상 정렬
    if (!params.has('limit')) params.set('limit', String(PAGE));
    if (T.chunk) post.chunk = T.chunk;
  }
  return { kind: 'table', table, op, method, params, prefer, accept, body, post };
}

function maskSettings(rows) {
  rows.forEach(r => {
    if (r && HIDDEN_SETTINGS.includes(r.key) && typeof r.value === 'string' && r.value) r.value = r.value.slice(0, 8) + '••••••••';
  });
}

/** 범위 계산: 내 그룹 → 제품군 → 모델 (필요한 것만) */
async function loadScope(db, user, need) {
  const s = {};
  const gm = await db.selectAll('group_members', { select: 'group_id', filters: [['user_id', 'eq', user.id]] });
  s.gids = new Set(gm.map(r => r.group_id));
  if (need === 'gids') return s;
  const gp = s.gids.size ? await db.selectAll('group_products', { select: 'product_id', filters: [['group_id', 'in', [...s.gids]]] }) : [];
  s.pids = new Set(gp.map(r => r.product_id));
  if (need === 'pids') return s;
  const ms = s.pids.size ? await db.selectAll('models', { select: 'id', filters: [['product_id', 'in', [...s.pids]]] }) : [];
  s.mids = new Set(ms.map(r => r.id));
  return s;
}

/**
 * 결과 다듬기: 큰 응답 자르기 → 범위 거르기 → 덧붙인 열 빼기 → 비밀 값 가리기
 * 반환: { rows, nextOffset }
 */
function shape(rows, p, scopeSet) {
  let nextOffset = null;
  if (p.op === 'select' && Array.isArray(rows)) {
    let size = 2, k = 0;
    for (; k < rows.length; k++) {
      size += Buffer.byteLength(JSON.stringify(rows[k])) + 1;
      if (size > MAX_RESP_BYTES && k > 0) break;
    }
    if (k < rows.length) {
      nextOffset = Number(p.params.get('offset') || 0) + k;
      rows = rows.slice(0, k);
    }
  }
  if (!Array.isArray(rows)) return { rows, nextOffset };
  if (p.post.scope) rows = rows.filter(r => scopeSet.has(r[p.post.scope.col]));
  if (p.post.mask) maskSettings(rows);
  if (p.post.strip || p.post.stripKey) rows.forEach(r => { if (p.post.strip) delete r[p.post.strip]; if (p.post.stripKey) delete r.key; });
  return { rows, nextOffset };
}

/**
 * 본문이 큰 표(문서)는 한 번에 1000줄을 읽어 3MB만 돌려주고 나머지를 버리면, 이어 받을 때마다 같은 데이터를 다시 읽게 된다.
 * 그래서 서버 안에서 작은 단위(chunk)로 이어 읽다가 응답 한도에 가까워지면 멈추고, 어디까지 줬는지(x-next-offset)만 알려 준다.
 * (서버와 DB는 같은 지역이라 작은 요청을 여러 번 해도 빠르다.)
 */
async function fetchChunked(p, base, headers, fetchImpl) {
  const want = Number(p.params.get('limit')), off0 = Number(p.params.get('offset') || 0);
  const rows = []; let size = 2, first = null, next = null;
  while (rows.length < want) {
    const lim = Math.min(p.post.chunk, want - rows.length);
    const q = new URLSearchParams(p.params); q.set('offset', String(off0 + rows.length)); q.set('limit', String(lim));
    const res = await fetchImpl(base + '?' + q.toString(), { method: 'GET', headers });
    const text = await res.text();
    if (!res.ok) return { res, text, next: null };            // 오류는 그대로 돌려준다
    first = first || res;
    let part;
    try { part = JSON.parse(text); } catch (e) { return { res, text, next: null }; }
    if (!Array.isArray(part)) return { res, text, next: null };
    for (let i = 0; i < part.length; i++) rows.push(part[i]);
    size += Buffer.byteLength(text);
    if (part.length < lim) break;                              // 표 끝
    if (rows.length < want && size >= SOFT_RESP_BYTES) { next = off0 + rows.length; break; }   // 가득 참 → 이어 받게 안내
  }
  return { res: first, text: JSON.stringify(rows), next };
}

/** 검사한 요청을 서비스 키로 보내고 { status, headers, body } 를 돌려준다 */
async function execute(p, user, { env = process.env, fetchImpl = (...a) => fetch(...a), db } = {}) {
  const url = env.SUPABASE_URL, key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new HttpError(500, '서버 설정이 완료되지 않았습니다.', { missing: 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' });
  let scopeSet = null;
  if (p.post.scope) {
    const s = await loadScope(db, user, p.post.scope.set);
    scopeSet = s[p.post.scope.set];
    if (!scopeSet.size) return { status: 200, headers: { 'content-type': 'application/json' }, body: '[]' };
  }
  const base = url.replace(/\/$/, '') + '/rest/v1/' + (p.kind === 'rpc' ? 'rpc/' : '') + p.table;
  const qs = p.params.toString();
  const headers = { apikey: key, 'Content-Type': 'application/json', Accept: p.accept };
  if (!key.startsWith('sb_')) headers.Authorization = 'Bearer ' + key;
  if (p.prefer.length) headers.Prefer = p.prefer.join(',');
  let res, text, forcedNext = null;
  if (p.post.chunk && p.method === 'GET') {
    const got = await fetchChunked(p, base, headers, fetchImpl);
    res = got.res; text = got.text; forcedNext = got.next;
  } else {
    res = await fetchImpl(base + (qs ? '?' + qs : ''), { method: p.method, headers, body: p.body === undefined ? undefined : JSON.stringify(p.body) });
    text = p.method === 'HEAD' ? '' : await res.text();
  }
  const out = { 'content-type': (res.headers.get && res.headers.get('content-type')) || 'application/json' };
  const cr = res.headers.get && res.headers.get('content-range');
  if (cr) out['content-range'] = cr;
  if (!res.ok || !text || p.kind === 'rpc') return { status: res.status, headers: out, body: text };
  let json;
  try { json = JSON.parse(text); } catch (e) { return { status: res.status, headers: out, body: text }; }
  if (!Array.isArray(json)) {   // .single() 등 한 건
    if (p.post.scope && json && !scopeSet.has(json[p.post.scope.col])) return { status: 406, headers: out, body: JSON.stringify({ message: '권한이 없습니다.', code: 'PGRST116' }) };
    const one = shape([json], Object.assign({}, p, { op: 'one' }), scopeSet).rows[0];
    return { status: res.status, headers: out, body: JSON.stringify(one) };
  }
  const shaped = shape(json, p, scopeSet), rows = shaped.rows;
  const nextOffset = shaped.nextOffset !== null ? shaped.nextOffset : forcedNext;
  if (nextOffset !== null) out['x-next-offset'] = String(nextOffset);
  return { status: res.status, headers: out, body: JSON.stringify(rows) };
}

module.exports = { plan, execute, shape, loadScope, TABLES, RPCS, USER_COLS, MAX_RESP_BYTES };
