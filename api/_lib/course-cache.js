'use strict';
// 과정·항목 정보를 서버 안에서 잠깐(기본 20초) 기억한다. 학습 신호가 몰릴 때 신호마다 같은 과정을 다시 읽지 않도록 하려는 것.
// 관리자가 과정을 바꾸면 같은 서버에서는 바로 비워진다(다른 서버에서는 최대 이 시간만큼 늦게 반영 — 공개 중지가 늦어도 20초).
const TTL_MS = Number(process.env.COURSE_CACHE_MS === undefined ? 20000 : process.env.COURSE_CACHE_MS);
const store = new Map();

async function getCourse(db, courseId) {
  const now = Date.now(), hit = TTL_MS > 0 ? store.get(courseId) : null;
  if (hit && hit.exp > now) return hit.val;
  const course = (await db.select('courses', { select: '*', filters: [['id', 'eq', courseId]], limit: 1 }))[0] || null;
  const items = course ? await db.select('course_items', { select: '*', filters: [['course_id', 'eq', courseId]], order: 'sort_order,created_at,id' }) : [];
  const val = { course, items };
  if (TTL_MS > 0) { if (store.size > 500) store.clear(); store.set(courseId, { val, exp: now + TTL_MS }); }
  return val;
}
const clear = () => store.clear();

module.exports = { getCourse, clear };
