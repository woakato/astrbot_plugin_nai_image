/* assets.js — 图片通道。
 *
 * 内嵌 iframe（sandbox 无 same-origin）里 <img src="/api/..."> 不带凭据，
 * 所以只能经 bridge 取 data URL；独立打开时同源 cookie 可用，直接给原生 URL 最快。
 * 两边对上层的接口一致：先问缓存，没有就排进批量队列。
 */

import { api, mode, thumbUrl, imageUrl } from './api.js';

const THUMB_LIMIT = 420; // 420 × 约 20KB ≈ 8MB 内存上限
const FULL_LIMIT = 5;

const thumbCache = new Map();
const thumbErrors = new Map();
const fullCache = new Map();
const fullInflight = new Map();

function lruGet(map, key) {
  if (!map.has(key)) return undefined;
  const value = map.get(key);
  map.delete(key);
  map.set(key, value);
  return value;
}

function lruSet(map, key, value, limit) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

export function cachedThumb(id) {
  return lruGet(thumbCache, id);
}

export function thumbError(id) {
  return thumbErrors.get(id) || null;
}

/* ── 批量取缩略图 ─────────────────────────────────────────────── */

const queue = new Set();
let flushTimer = 0;
let flushing = false;
let resolveBatch = new Map(); // id -> [resolve...]

function scheduleFlush() {
  if (flushTimer || flushing) return;
  flushTimer = setTimeout(flushQueue, 24);
}

async function flushQueue() {
  flushTimer = 0;
  if (flushing || queue.size === 0) return;
  flushing = true;
  const batch = Array.from(queue).slice(0, 48);
  batch.forEach((id) => queue.delete(id));
  try {
    const data = await api.thumbs(batch);
    const rows = Array.isArray(data?.items) ? data.items : [];
    const seen = new Set();
    for (const row of rows) {
      const id = Number(row?.id);
      if (!Number.isFinite(id)) continue;
      seen.add(id);
      if (row?.data_url) {
        lruSet(thumbCache, id, row.data_url, THUMB_LIMIT);
        thumbErrors.delete(id);
        finish(id, row.data_url);
      } else {
        thumbErrors.set(id, row?.error || '读取失败');
        finish(id, null);
      }
    }
    for (const id of batch) {
      if (!seen.has(id)) finish(id, null);
    }
  } catch (error) {
    const message = error?.message || '缩略图请求失败';
    for (const id of batch) {
      thumbErrors.set(id, message);
      finish(id, null);
    }
  } finally {
    flushing = false;
    if (queue.size > 0) scheduleFlush();
  }
}

function finish(id, src) {
  const waiters = resolveBatch.get(id);
  if (!waiters) return;
  resolveBatch.delete(id);
  waiters.forEach((resolve) => resolve(src));
}

/**
 * 请求一批缩略图。返回 Map<id, src|null>。
 * 顶格模式直接给原生 URL（不发请求）；iframe 模式走批量 data URL。
 */
export async function loadThumbs(ids) {
  const unique = Array.from(new Set(ids.map(Number).filter(Number.isFinite)));
  const out = new Map();
  if (unique.length === 0) return out;

  if (mode === 'fetch') {
    for (const id of unique) out.set(id, thumbUrl(id));
    return out;
  }

  const need = [];
  for (const id of unique) {
    const hit = lruGet(thumbCache, id);
    if (hit) {
      out.set(id, hit);
      continue;
    }
    need.push(id);
  }
  if (need.length === 0) return out;
  // 先把等待队列登记好，再触发 flush；顺序反了会互相等待（flush 永远等不到 batch）
  const waiting = need.map(
    (id) =>
      new Promise((resolve) => {
        const list = resolveBatch.get(id) || [];
        list.push((src) => {
          out.set(id, src);
          resolve();
        });
        resolveBatch.set(id, list);
        queue.add(id);
      })
  );
  scheduleFlush();
  await Promise.all(waiting);
  return out;
}

/* ── 原图 ─────────────────────────────────────────────────────── */

export function cacheFull(id, src) {
  if (src) lruSet(fullCache, id, src, FULL_LIMIT);
}

export function cachedFull(id) {
  return lruGet(fullCache, id);
}

/** 取原图 src（顶格给 URL，iframe 给 data URL）。带内存缓存与并发去重。 */
export async function loadFull(item) {
  const id = Number(item?.id);
  if (!Number.isFinite(id)) return null;
  if (mode === 'fetch') {
    const src = imageUrl(id);
    cacheFull(id, src);
    return src;
  }
  const hit = lruGet(fullCache, id);
  if (hit) return hit;
  if (fullInflight.has(id)) return fullInflight.get(id);
  const task = api
    .imageData(id)
    .then((data) => {
      const src = data?.data_url || null;
      if (src) cacheFull(id, src);
      return src;
    })
    .catch((error) => {
      console.warn('[gallery] 原图读取失败', id, error);
      return null;
    })
    .finally(() => fullInflight.delete(id));
  fullInflight.set(id, task);
  return task;
}

/** 预热：灯箱打开前把相邻项的原图排进队列（只做 1 张，避免抢带宽）。 */
export function prefetchAdjacent(item) {
  if (mode !== 'bridge' || !item) return;
  if (fullCache.has(item.id) || fullInflight.has(item.id)) return;
  setTimeout(() => {
    loadFull(item);
  }, 260);
}
