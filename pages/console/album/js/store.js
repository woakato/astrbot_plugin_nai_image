/* store.js — 单一状态源 + 事件总线。
 * 原则：所有数据都来自真实接口；UI 只在接口返回后改状态。
 */

import { api, ApiError } from './api.js';

const DEFAULT_FILTERS = () => ({
  q: '',
  nsfw: 'hide',
  source: null,
  sort: 'newest',
  days: null,
  orient: null,
  model: null,
  favorite: false,
});

const listeners = new Set();
let seq = 0; // 竞态守卫：只有最后一次请求能写回
let scanTimer = 0;

export const state = {
  ready: false,
  route: 'library', // library | sources | trash
  view: 'grid', // grid | masonry | timeline
  theme: 'auto', // auto | dark | light
  density: 'normal', // compact | normal | roomy
  filters: DEFAULT_FILTERS(),
  items: [],
  cursor: null,
  filtered: 0,
  allTotal: 0,
  stats: {},
  sources: [],
  scan: { running: false, last: {} },
  selection: new Set(),
  activeId: null,
  selectMode: false,
  loading: false,
  loadingMore: false,
  error: null,
  lastAppended: [],
  inspector: 'auto',
  sidebarCollapsed: false,
  drawer: false,
  lastSync: 0,
};

/* ── UI 状态持久化 ─────────────────────────────────────────────────
 * 记住「视图 / 密度 / 路由 / 侧栏 / 检查器 / 筛选条件」，下次打开还原。
 * 刻意不存：搜索词（一次性输入）、NSFW 显示（有独立开关语义）、选中项。
 * 沙箱 iframe 里 localStorage 可能抛异常，全部包 try/catch。
 * ------------------------------------------------------------------ */

const UI_KEY = 'gallery.ui.v1';
const UI_TOP_KEYS = ['route', 'view', 'density', 'inspector', 'sidebarCollapsed'];
const UI_FILTER_KEYS = ['sort', 'days', 'orient', 'model', 'source', 'favorite'];
let uiSaveTimer = 0;

function loadUiState() {
  try {
    const raw = localStorage.getItem(UI_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return;
    for (const key of UI_TOP_KEYS) {
      if (saved[key] !== undefined && saved[key] !== null) state[key] = saved[key];
    }
    if (saved.filters && typeof saved.filters === 'object') {
      for (const key of UI_FILTER_KEYS) {
        if (saved.filters[key] !== undefined) state.filters[key] = saved.filters[key];
      }
    }
  } catch {
    /* 无 localStorage 或内容损坏：按默认值走 */
  }
}

function buildUiPayload() {
  const filters = {};
  for (const key of UI_FILTER_KEYS) filters[key] = state.filters[key];
  const payload = { filters };
  for (const key of UI_TOP_KEYS) payload[key] = state[key];
  return payload;
}

function saveUiState() {
  window.clearTimeout(uiSaveTimer);
  uiSaveTimer = window.setTimeout(() => {
    const payload = buildUiPayload();
    // 沙箱 iframe 里 localStorage 会抛 SecurityError，主通道是服务端
    try {
      localStorage.setItem(UI_KEY, JSON.stringify(payload));
    } catch {
      /* 无 localStorage，忽略 */
    }
    api.uiStateSave(payload).catch(() => {
      /* 后端不可用时静默，不打断交互 */
    });
  }, 400);
}

/** 从服务端拉一次 UI 状态并合并；沙箱里 localStorage 不可用，这是唯一可靠来源。 */
export async function hydrateUiState() {
  let saved = null;
  try {
    saved = await api.uiStateGet();
  } catch {
    return false;
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return false;
  let changed = false;
  for (const key of UI_TOP_KEYS) {
    if (saved[key] !== undefined && saved[key] !== null && state[key] !== saved[key]) {
      state[key] = saved[key];
      changed = true;
    }
  }
  if (saved.filters && typeof saved.filters === 'object') {
    for (const key of UI_FILTER_KEYS) {
      if (saved.filters[key] !== undefined && state.filters[key] !== saved.filters[key]) {
        state.filters[key] = saved.filters[key];
        changed = true;
      }
    }
  }
  return changed;
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit(type = 'change', detail = null) {
  saveUiState();
  for (const fn of listeners) {
    try {
      fn({ type, detail, state });
    } catch (error) {
      console.error('[gallery] store listener failed', error);
    }
  }
}

/* ── 派生 ─────────────────────────────────────────────────────── */

export const isTrash = () => state.route === 'trash';

export function queryBody(cursor = null, limit = 24) {
  const f = state.filters;
  const body = { cursor, limit, nsfw: f.nsfw, sort: f.sort };
  if (f.q.trim()) body.q = f.q.trim();
  if (f.source !== null) body.source = f.source;
  if (f.days) body.days = f.days;
  if (f.orient) body.orient = f.orient;
  if (f.model) body.model = f.model;
  if (f.favorite) body.favorite = true;
  if (isTrash()) body.deleted = true;
  return body;
}

export function activeItem() {
  if (state.activeId === null) return null;
  return state.items.find((item) => item.id === state.activeId) || null;
}

export function activeCount() {
  return state.selection.size;
}

export function hasFilters() {
  const f = state.filters;
  return Boolean(
    f.q.trim() ||
      f.source !== null ||
      f.days ||
      f.orient ||
      f.model ||
      f.favorite ||
      f.nsfw !== 'hide'
  );
}

export function filterTokens() {
  const f = state.filters;
  const tokens = [];
  if (f.q.trim()) tokens.push({ key: 'q', label: '搜索', value: f.q.trim() });
  if (f.favorite) tokens.push({ key: 'favorite', label: '收藏', value: '仅收藏' });
  if (f.nsfw !== 'hide') {
    tokens.push({ key: 'nsfw', label: '敏感', value: f.nsfw === 'only' ? '仅敏感' : '显示' });
  }
  if (f.days) tokens.push({ key: 'days', label: '时间', value: `近 ${f.days} 天` });
  if (f.orient) {
    tokens.push({
      key: 'orient',
      label: '方向',
      value: { portrait: '竖图', landscape: '横图', square: '方形' }[f.orient] || f.orient,
    });
  }
  if (f.model) tokens.push({ key: 'model', label: '模型', value: f.model });
  if (f.source !== null) {
    const source = state.sources.find((s) => s.id === f.source);
    tokens.push({ key: 'source', label: '来源', value: source?.name || `#${f.source}` });
  }
  return tokens;
}

export function scanRunning() {
  return Boolean(state.scan?.running);
}

/* ── 写操作 ───────────────────────────────────────────────────── */

function patchItem(id, patch) {
  const index = state.items.findIndex((item) => item.id === id);
  if (index === -1) return null;
  state.items[index] = { ...state.items[index], ...patch };
  return state.items[index];
}

export function setFilter(key, value) {
  if (key === 'nsfw') {
    state.filters.nsfw = value;
  } else {
    state.filters[key] = value;
  }
  emit('filters', { key, value });
  return loadFirst();
}

export function resetFilters() {
  state.filters = DEFAULT_FILTERS();
  emit('filters', { reset: true });
  return loadFirst();
}

export function setView(view) {
  if (state.view === view) return;
  const prevSize = pageSize();
  state.view = view;
  emit('view', { view });
  // 时间线一页 96、瀑布 36、网格 24：页大小变了就必须重新取第一页，
  // 否则切到时间线时手里只有 24 条，按天分组只剩几组。
  if (pageSize() !== prevSize) return loadFirst();
  return undefined;
}

export function setDensity(density) {
  state.density = density;
  emit('density', { density });
}

export function setRoute(route) {
  if (state.route === route) return;
  state.route = route;
  state.selection.clear();
  state.activeId = null;
  state.items = [];
  state.cursor = null;
  state.error = null;
  if (route === 'trash') state.filters.deleted = true;
  emit('route', { route });
  if (route === 'sources') return refreshMeta();
  return loadFirst();
}

export function setSelectMode(on) {
  state.selectMode = Boolean(on);
  if (!state.selectMode) state.selection.clear();
  emit('selectmode', { on: state.selectMode });
}

export function toggleSelect(id) {
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  emit('selection', { id });
}

export function clearSelection() {
  state.selection.clear();
  emit('selection', { clear: true });
}

export function selectAllVisible() {
  state.items.forEach((item) => state.selection.add(item.id));
  emit('selection', { all: true });
}

export function setActive(id) {
  state.activeId = id;
  emit('active', { id });
}

/* ── 读取 ─────────────────────────────────────────────────────── */

export async function loadFirst() {
  if (state.route === 'sources') return refreshMeta();
  const mySeq = ++seq;
  state.loading = true;
  state.error = null;
  emit('loading', { loading: true });
  try {
    const data = await api.list(queryBody(null, pageSize()));
    if (mySeq !== seq) return;
    state.items = Array.isArray(data.items) ? data.items : [];
    state.lastAppended = state.items;
    state.cursor = data.next_cursor || null;
    state.filtered = Number(data.filtered) || 0;
    state.allTotal = Number(data.all_total) || 0;
    state.stats = { ...state.stats, ...(data.stats || {}) };
    state.sources = Array.isArray(data.sources) ? data.sources : [];
    state.scan = data.scan || { running: false, last: {} };
    state.lastSync = Date.now();
    state.loading = false;
    if (state.activeId !== null && !state.items.some((i) => i.id === state.activeId)) {
      state.activeId = null;
    }
    emit('data', { mode: 'first' });
    scheduleScanPoll();
    void refreshStats();
  } catch (error) {
    if (mySeq !== seq) return;
    state.loading = false;
    state.error = error instanceof ApiError ? error : new ApiError(error?.message || '加载失败');
    emit('error', { error: state.error });
  } finally {
    if (mySeq === seq) emit('loading', { loading: false });
  }
}

export async function loadMore() {
  if (state.loading || state.loadingMore || !state.cursor) return;
  const mySeq = seq;
  state.loadingMore = true;
  emit('loading', { more: true });
  try {
    const data = await api.list(queryBody(state.cursor, pageSize()));
    if (mySeq !== seq) return;
    const incoming = Array.isArray(data.items) ? data.items : [];
    const known = new Set(state.items.map((item) => item.id));
    const fresh = incoming.filter((item) => !known.has(item.id));
    state.items = state.items.concat(fresh);
    state.lastAppended = fresh;
    state.cursor = data.next_cursor || null;
    state.filtered = Number(data.filtered) || state.filtered;
    state.stats = { ...state.stats, ...(data.stats || {}) };
    emit('data', { mode: 'more' });
  } catch (error) {
    emit('error', { error });
  } finally {
    state.loadingMore = false;
    emit('loading', { more: false });
  }
}

function pageSize() {
  // 时间线按天分组，一页太小会只剩几个日期、看不到趋势
  if (state.view === 'timeline') return 96;
  if (state.view === 'masonry') return 36;
  return 24;
}

/* 完整统计只由 /stats 提供（含 cache_bytes）；/list 的 stats 是精简版。
 * 相册页只调 /list，所以侧栏「缓存」需要单独补一次 /stats。 */
let statsPulled = false;
export async function refreshStats() {
  if (statsPulled) return;
  statsPulled = true;
  try {
    const stats = await api.stats();
    if (stats) {
      state.stats = { ...state.stats, ...stats };
      if (stats.scan) state.scan = stats.scan;
      emit('chrome', { stats: true });
    }
  } catch {
    /* 统计失败不影响浏览；但要允许下次重试——否则一次失败就让「缩略图缓存」永远停在 0 B */
    statsPulled = false;
  }
}

export async function refreshMeta() {
  try {
    const data = await api.sources();
    state.sources = Array.isArray(data.items) ? data.items : [];
    state.scan = data.scan || state.scan;
    emit('meta', {});
    scheduleScanPoll();
    if (state.route === 'sources') {
      const stats = await api.stats();
      state.stats = stats || {};
      state.scan = stats.scan || state.scan;
      emit('meta', { stats: true });
    }
  } catch (error) {
    emit('error', { error });
  }
}

export async function mutateFavorite(id, value) {
  const item = state.items.find((row) => row.id === id);
  if (!item) return false;
  const prev = Boolean(item.favorite);
  if (prev === Boolean(value)) return true;
  const updateStats = (from, to) => {
    const delta = (to ? 1 : 0) - (from ? 1 : 0);
    state.stats = {
      ...state.stats,
      favorite: Math.max(0, (Number(state.stats.favorite) || 0) + delta),
    };
  };
  patchItem(id, { favorite: value });
  updateStats(prev, value);
  emit('item', { id, patch: { favorite: value } });
  try {
    await api.favorite(id, value);
    return true;
  } catch (error) {
    patchItem(id, { favorite: prev });
    updateStats(value, prev);
    emit('item', { id, patch: { favorite: prev } });
    emit('error', { error });
    return false;
  }
}

export async function mutateNsfw(id, value) {
  const item = state.items.find((row) => row.id === id);
  if (!item) return false;
  const prev = { nsfw: Boolean(item.nsfw), nsfw_src: item.nsfw_src };
  if (prev.nsfw === Boolean(value)) return true;
  const shift = (from, to) => {
    const delta = (to ? 1 : 0) - (from ? 1 : 0);
    state.stats = {
      ...state.stats,
      nsfw: Math.max(0, (Number(state.stats.nsfw) || 0) + delta),
      sfw: Math.max(0, (Number(state.stats.sfw) || 0) - delta),
    };
  };
  patchItem(id, { nsfw: value, nsfw_src: value ? 'manual' : 'none' });
  shift(prev.nsfw, value);
  emit('item', { id, patch: { nsfw: value } });
  try {
    await api.nsfw(id, value);
    return true;
  } catch (error) {
    patchItem(id, prev);
    shift(value, prev.nsfw);
    emit('item', { id, patch: prev });
    emit('error', { error });
    return false;
  }
}

export async function deleteItems(ids) {
  const list = ids.filter((id) => Number.isFinite(id));
  if (list.length === 0) return 0;
  const data = await api.remove(list);
  const removed = Number(data?.removed) || 0;
  if (isTrash()) {
    state.items = state.items.filter((item) => !list.includes(item.id));
  } else {
    state.items = state.items.filter((item) => !list.includes(item.id));
    state.filtered = Math.max(0, state.filtered - removed);
  }
  list.forEach((id) => state.selection.delete(id));
  if (list.includes(state.activeId)) state.activeId = null;
  state.stats = { ...state.stats, deleted: (Number(state.stats.deleted) || 0) + removed };
  emit('items', { action: 'delete', ids: list, removed });
  return removed;
}

export async function restoreItems(ids) {
  const list = ids.filter((id) => Number.isFinite(id));
  if (list.length === 0) return 0;
  const data = await api.restore(list);
  const restored = Number(data?.restored) || 0;
  state.items = state.items.filter((item) => !list.includes(item.id));
  list.forEach((id) => state.selection.delete(id));
  if (list.includes(state.activeId)) state.activeId = null;
  state.stats = { ...state.stats, deleted: Math.max(0, (Number(state.stats.deleted) || 0) - restored) };
  emit('items', { action: 'restore', ids: list, restored });
  return restored;
}

export async function triggerReindex() {
  try {
    const data = await api.reindex();
    state.scan = { ...state.scan, running: Boolean(data?.running) };
    emit('scan', { running: state.scan.running });
    scheduleScanPoll();
    return true;
  } catch (error) {
    emit('error', { error });
    return false;
  }
}

function scheduleScanPoll() {
  clearTimeout(scanTimer);
  if (!scanRunning()) return;
  scanTimer = setTimeout(async () => {
    try {
      const data = await api.sources();
      const wasRunning = scanRunning();
      state.sources = Array.isArray(data.items) ? data.items : state.sources;
      state.scan = data.scan || state.scan;
      emit('scan', { running: scanRunning() });
      if (wasRunning && !scanRunning()) {
        emit('scan-done', { last: state.scan.last });
        if (state.route !== 'sources') loadFirst();
        else refreshMeta();
      } else {
        scheduleScanPoll();
      }
    } catch (error) {
      emit('scan', { error });
    }
  }, 2000);
}

export function noteAction(message) {
  state.lastSync = Date.now();
  emit('action', { message });
}

// 模块加载时先把上次的 UI 状态还原到 state，再交给 app.js 渲染
loadUiState();
