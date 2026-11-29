/* shell.js — 应用外壳：图标水合、顶栏/侧栏/状态栏、页头/工具栏、检查器。 */

import { $, $$, esc, fmtBytes, fmtCount, fmtDate, fmtTime, icon, hydrateIcons, delegate, shortModel } from './dom.js';
import * as store from './store.js';
import { state } from './store.js';
import { toast, drawer, popmenu, anyOverlayOpen, confirmDialog } from './ui.js';
import { api } from './api.js';
import { countUp, flash, runTransition } from './motion.js';
import { emptyState } from './ui.js';
import { refreshAfterMutation } from './pages/library.js';

const ROUTES = {
  library: { code: '01', zh: '全部资产', en: 'Library', crumb: '全部资产' },
  sources: { code: '02', zh: '数据源', en: 'Sources', crumb: '数据源' },
  trash: { code: '03', zh: '回收站', en: 'Trash', crumb: '回收站' },
};

const NSFW_HINTS = {
  hide: '列表只列出 SFW，敏感项不参与分页。',
  show: '列出全部内容，敏感图不模糊。',
  only: '只列出敏感内容，逐张点击才解锁。',
};

/* 页头环形代号：弧长取模块序号（90/180/270 度），表达「处于第几段」，不是随机装饰 */
const ARC_BY_ROUTE = { library: '90deg', sources: '180deg', trash: '270deg' };
const SECTOR_BY_ROUTE = { library: 'LIB', sources: 'SRC', trash: 'TRS' };

const DENSITIES = [
  { key: 'compact', label: '紧凑密度', idx: 'S' },
  { key: 'normal', label: '标准密度', idx: 'M' },
  { key: 'roomy', label: '宽松密度', idx: 'L' },
];

/* ── 图标水合（实现见 icons.js，此处重新导出供 app 使用） ─────── */

export { hydrateIcons };

/* ── 明暗主题 ───────────────────────────────────────────────────
 * 宿主 AstrBot 会把 data-theme="dark"|"light" 写到 <html>，我们复用同一个属性：
 *   auto  —— 跟随宿主（无宿主时跟随系统 prefers-color-scheme）
 *   dark / light —— 用户手动锁定，宿主再推 context 也要覆盖回来
 * 沙箱 iframe 里 localStorage 会抛异常，所有访问都包 try/catch。
 * ------------------------------------------------------------------ */

const THEME_KEY = 'gallery.theme';
const THEMES = [
  { key: 'auto', label: '跟随宿主', icon: 'auto' },
  { key: 'dark', label: '深色', icon: 'moon' },
  { key: 'light', label: '浅色', icon: 'sun' },
];
let bridgeDark = null;

function readStoredTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    if (value === 'auto' || value === 'dark' || value === 'light') return value;
  } catch {
    /* sandbox 无 localStorage */
  }
  return 'auto';
}

/* 主题按钮可能有两个：独立相册页的 #btn-theme，控制台左栏的 #rail-theme。
   两处共用同一套状态，切换后都要同步图标与文案。 */
function themeButtons() {
  return ['btn-theme', 'rail-theme'].map((id) => document.getElementById(id)).filter(Boolean);
}

export function initTheme() {
  state.theme = readStoredTheme();
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  query.addEventListener?.('change', () => {
    if (state.theme === 'auto') applyTheme();
  });
  window.AstrBotPluginView?.onContext?.((context) => {
    if (typeof context?.isDark === 'boolean') bridgeDark = context.isDark;
    // 宿主刚写过 data-theme，这里按用户偏好再覆盖一次
    applyTheme();
  });
  themeButtons().forEach((btn) => btn.addEventListener('click', () => openThemeMenu(btn)));
  applyTheme();
}

function resolveTheme() {
  if (state.theme === 'dark' || state.theme === 'light') return state.theme;
  if (bridgeDark !== null) return bridgeDark ? 'dark' : 'light';
  // ZMD 规范：深色是默认介质。没有宿主上下文时不再跟随系统亮色偏好，
  // 否则同一套工业界面在亮色系统上会退化成普通白底后台。
  return 'dark';
}

export function applyTheme() {
  const resolved = resolveTheme();
  document.documentElement.dataset.theme = resolved;
  const current = THEMES.find((item) => item.key === state.theme) || THEMES[0];
  themeButtons().forEach((button) => {
    const host = button.querySelector('svg.ico') || button.querySelector('.ico-slot');
    if (host) host.outerHTML = icon(current.icon);
    button.dataset.themeMode = state.theme;
    button.setAttribute('data-tip', `主题：${current.label}`);
    button.setAttribute('aria-label', `明暗主题：${current.label}`);
  });
  const label = document.getElementById('theme-label');
  if (label) label.textContent = current.label;
  document.querySelectorAll('[data-theme-label]').forEach((el) => {
    el.textContent = current.label;
  });
  store.emit('theme', { theme: state.theme, resolved });
}

export function setTheme(mode) {
  if (!THEMES.some((item) => item.key === mode)) return;
  state.theme = mode;
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    /* 无法持久化时至少本次生效 */
  }
  applyTheme();
  const label = (THEMES.find((item) => item.key === mode) || THEMES[0]).label;
  toast(`主题：${label}`, { tone: 'info', duration: 1500 });
}

function openThemeMenu(anchor) {
  const button = anchor || document.getElementById('btn-theme') || document.getElementById('rail-theme');
  if (!button) return;
  const items = THEMES.map((item) => ({
    key: item.key,
    label: item.label,
    icon: item.icon,
    hint: state.theme === item.key ? '当前' : '',
    onSelect: () => setTheme(item.key),
  }));
  popmenu(button, items, { align: 'left' });
}

/* ── 外壳事件（只在启动时绑一次） ─────────────────────────────── */

let onAction = null; // 由 app.js 注入的操作分发（如打开命令面板、查看器）

export function setActionHandler(handler) {
  onAction = handler;
}

/* ── 命令面板焦点回收（AUD-36） ─────────────────────────────────
 * 面板只负责给 .palette-mask 加/去 is-open，没有「关闭」回调；
 * 这里在打开时记下焦点，观察 mask 的 class 变化来得知关闭时机并还原焦点，
 * 否则 opacity:0 的输入框会继续吃掉键盘输入。
 * ---------------------------------------------------------------- */

let paletteReturnFocus = null;
let paletteWatcher = null;

function openPaletteWithFocusReturn() {
  const active = document.activeElement;
  paletteReturnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
  onAction?.('palette');
  watchPaletteClose();
}

function watchPaletteClose() {
  const mask = document.querySelector('.palette-mask');
  if (!mask || paletteWatcher) return;
  paletteWatcher = new MutationObserver(() => {
    if (mask.classList.contains('is-open')) return;
    const target = paletteReturnFocus;
    paletteReturnFocus = null;
    if (!target) return;
    // 只有焦点还卡在已关闭的面板里（或已落到 body）才回收，
    // 避免命令执行后跳到新目标（例如刚打开的查看器）的焦点被抢走
    const active = document.activeElement;
    if (!active || active === document.body || mask.contains(active)) {
      target.focus({ preventScroll: true });
    }
  });
  paletteWatcher.observe(mask, { attributes: true, attributeFilter: ['class'] });
}

export function initShell() {
  hydrateIcons();

  // 导航
  delegate(document, 'click', '[data-route]', (event, el) => {
    if (el.dataset.route === state.route) {
      // 已经在目标路由：点「全部资产」顺手清筛选。否则从「收藏」点回来会一直卡在
      // 仅收藏（老相册侧栏就是这个行为，控制台左栏也复刻了这条导航，必须能退出）。
      if (state.route === 'library' && store.hasFilters()) store.resetFilters();
      return;
    }
    navigate(el.dataset.route);
  });

  // 快捷筛选（侧栏「收藏」「敏感内容」）
  delegate(document, 'click', '[data-quick]', (event, el) => {
    const kind = el.dataset.quick;
    if (kind === 'favorite') {
      if (state.route !== 'library') navigate('library');
      store.setFilter('favorite', !state.filters.favorite);
    } else if (kind === 'nsfw') {
      if (state.route !== 'library') navigate('library');
      store.setFilter('nsfw', state.filters.nsfw === 'show' ? 'hide' : 'show');
      toast(
        state.filters.nsfw === 'show'
          ? '敏感内容已显示（模糊遮罩解除）'
          : '敏感内容已隐藏',
        { tone: state.filters.nsfw === 'show' ? 'warn' : 'info', title: '可见性' }
      );
    }
  });

  // 顶部 / 侧栏动作
  $('#btn-refresh')?.addEventListener('click', () => doReindex());
  $('#btn-palette')?.addEventListener('click', () => openPaletteWithFocusReturn());
  $('#btn-sidebar')?.addEventListener('click', toggleSidebar);
  $('#btn-inspector')?.addEventListener('click', () => toggleInspector());
  $('#btn-inspector-close')?.addEventListener('click', () => toggleInspector(false));
  $('#drawer-scrim')?.addEventListener('click', () => {
    if (state.drawer) {
      state.drawer = false;
      $('#app').dataset.drawer = 'closed';
      store.emit('chrome', { drawer: false });
    }
  });
  hydrateIcons($('#btn-inspector'));

  // 搜索
  const input = $('#search-input');
  let timer = 0;
  input?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const value = input.value;
      if (value === state.filters.q) return;
      if (state.route !== 'library') navigate('library', { keepQuery: true });
      store.setFilter('q', value);
    }, 260);
  });
  input?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      input.value = '';
      input.blur();
      if (state.filters.q) store.setFilter('q', '');
    }
  });

  // 密度
  delegate(document, 'click', '[data-action="toggle-density"]', () => cycleDensity());

  // 页头 / 工具栏 / 检查器 内的动作统一在这里分发
  delegate(document, 'click', '[data-act]', (event, el) => {
    handleAction(el.dataset.act, el, event);
  });

  // 工具栏的委托只绑一次：#toolbar 是常驻容器，内容重建不影响委托。
  // 之前写在 renderToolbar 里，每渲染一次就多一层监听（同一次点击被放大成 N 次请求）。
  const toolbar = $('#toolbar');
  if (toolbar) {
    delegate(toolbar, 'click', '[data-view]', (event, el) => {
      if (state.view === el.dataset.view) return;
      runTransition(() => store.setView(el.dataset.view), { variant: 'view' });
      requestAnimationFrame(positionSegThumb);
    });
    delegate(toolbar, 'click', '[data-chip]', (event, el) => {
      applyChip(el.dataset.chip);
    });
  }

  // 选中项变化要更新右栏检查器详情：store 只发 active 事件，订阅表里没有消费者
  store.subscribe(({ type }) => {
    if (type === 'active') renderInspector();
  });

  bindKeyboard();
  window.addEventListener('resize', onResize, { passive: true });
  onResize();
  initTheme();
}

function bindKeyboard() {
  document.addEventListener('keydown', (event) => {
    const target = event.target;
    const editing =
      target instanceof HTMLElement &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    const meta = event.metaKey || event.ctrlKey;

    if (meta && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openPaletteWithFocusReturn();
      return;
    }
    if (meta && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      doReindex();
      return;
    }
    if (meta && event.key === '\\') {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (meta && event.key.toLowerCase() === 'i') {
      event.preventDefault();
      toggleInspector();
      return;
    }
    if (editing) return;
    if (event.key === '/') {
      event.preventDefault();
      $('#search-input')?.focus();
      return;
    }
    if (event.key === 'f' || event.key === 'F') {
      const item = store.activeItem();
      if (item) {
        event.preventDefault();
        store.mutateFavorite(item.id, !item.favorite).then((ok) => {
          if (ok) toast(ok ? `已${item.favorite ? '取消收藏' : '收藏'} #${item.id}` : '操作失败', { tone: 'ok' });
        });
      }
    }
    if (event.key === ' ' && store.activeItem()) {
      event.preventDefault();
      onAction?.('open-viewer', store.activeItem().id);
    }
  });
}

function onResize() {
  const width = window.innerWidth;
  const app = $('#app');
  const mobile = width < 768;
  app.dataset.viewport = mobile ? 'mobile' : 'desktop';
  if (!mobile && state.drawer) {
    state.drawer = false;
    app.dataset.drawer = 'closed';
  }
  // 让 data-sidebar 成为唯一真相：断点与 JS 状态必须一致，
  // 否则 CSS 已把栅格收窄、JS 仍以为展开，折叠样式就没套上（文字会溢出）。
  if (mobile) app.dataset.sidebar = 'expanded';
  else if (width < 1024) app.dataset.sidebar = 'collapsed';
  else app.dataset.sidebar = state.sidebarCollapsed ? 'collapsed' : 'expanded';
  // 移动端检查器是浮层，展开会盖住整屏内容；这个宽度下默认关闭，
  // 需要筛选时走 toggleInspector 的抽屉分支（<1440 走 open-inspector-drawer）。
  if (mobile && app.dataset.inspector === 'open') {
    app.dataset.inspector = 'closed';
    $('#btn-inspector')?.setAttribute('aria-pressed', 'false');
  }
  $('#btn-sidebar')?.setAttribute(
    'aria-label',
    app.dataset.sidebar === 'collapsed' ? '展开侧栏' : '折叠侧栏'
  );
}

/* ── 导航 ─────────────────────────────────────────────────────── */

export function navigate(route, { fromHash = false } = {}) {
  if (!ROUTES[route]) route = 'library';
  const apply = () => {
    store.setRoute(route);
    if (!fromHash) location.hash = `#/${route}`;
  };
  runTransition(apply, { variant: 'route' });
}

/** 由 app.js 的 hashchange 调用，避免二次写 hash */
export function applyHashRoute() {
  const raw = String(location.hash || '').replace(/^#\/?/, '').split('?')[0];
  const route = ROUTES[raw] ? raw : 'library';
  if (route !== state.route) {
    runTransition(() => store.setRoute(route), { variant: 'route' });
  }
}

/* ── 侧栏折叠 / 检查器 / 密度 ────────────────────────────────── */

export function toggleSidebar() {
  const app = $('#app');
  if (window.innerWidth < 768) {
    state.drawer = !state.drawer;
    app.dataset.drawer = state.drawer ? 'open' : 'closed';
    return;
  }
  state.sidebarCollapsed = app.dataset.sidebar !== 'collapsed';
  app.dataset.sidebar = state.sidebarCollapsed ? 'collapsed' : 'expanded';
  $('#btn-sidebar')?.setAttribute('aria-label', state.sidebarCollapsed ? '展开侧栏' : '折叠侧栏');
  store.emit('chrome', { sidebar: app.dataset.sidebar });
}

export function toggleInspector(force) {
  const app = $('#app');
  if (window.innerWidth < 1440) {
    onAction?.('open-inspector-drawer');
    return;
  }
  const open = typeof force === 'boolean' ? force : app.dataset.inspector !== 'open';
  app.dataset.inspector = open ? 'open' : 'closed';
  $('#btn-inspector')?.setAttribute('aria-pressed', String(open));
  store.emit('chrome', { inspector: app.dataset.inspector });
}

function cycleDensity() {
  const index = DENSITIES.findIndex((item) => item.key === state.density);
  const next = DENSITIES[(index + 1) % DENSITIES.length];
  store.setDensity(next.key);
  toast(next.label, { tone: 'info', title: '视图密度', duration: 1600 });
}

/* ── 动作分发 ─────────────────────────────────────────────────── */

export async function handleAction(act, el, event) {
  window.__lastAct = act;
  switch (act) {
    case 'reindex':
      return doReindex();
    case 'selectmode': {
      const on = !state.selectMode;
      store.setSelectMode(on);
      if (on) toast('已进入选择模式：点击卡片多选', { tone: 'info', duration: 2400 });
      return;
    }
    case 'select-all':
      store.selectAllVisible();
      return;
    case 'select-none':
      store.clearSelection();
      return;
    case 'bulk-delete':
      return bulkDelete();
    case 'bulk-restore':
      return bulkRestore();
    case 'bulk-favorite':
      return bulkFavorite();
    case 'open-inspector-drawer':
      return openInspectorDrawer();
    case 'open-viewer':
      return onAction?.('open-viewer', Number(el.dataset.id));
    case 'open-active':
      return onAction?.('open-viewer', state.activeId);
    case 'filter-reset':
      await store.resetFilters();
      return;
    case 'filter-source': {
      const id = Number(el.dataset.id);
      const target = state.filters.source === id ? null : id;
      if (state.route !== 'library') {
        state.filters.source = target;
        await navigate('library');
      } else {
        await store.setFilter('source', target);
      }
      return;
    }
    case 'restore-all-trash':
      return restoreAllTrash();
    case 'clear-q':
      return store.setFilter('q', '');
    case 'filter-favorite':
      return store.setFilter('favorite', !state.filters.favorite);
    case 'filter-nsfw': {
      const value = el.dataset.value || 'hide';
      return store.setFilter('nsfw', value);
    }
    case 'filter-orient': {
      const value = el.dataset.value || null;
      return store.setFilter('orient', state.filters.orient === value ? null : value);
    }
    case 'filter-days': {
      const value = Number(el.dataset.value) || null;
      return store.setFilter('days', state.filters.days === value ? null : value);
    }
    case 'copy-active-prompt': {
      const item = store.activeItem();
      if (!item?.prompt) return toast('该资产没有提示词', { tone: 'warn' });
      try {
        await navigator.clipboard.writeText(item.prompt);
        toast('提示词已复制', { tone: 'ok' });
      } catch {
        toast('剪贴板不可用（iframe 权限受限）', { tone: 'err' });
      }
      return;
    }
    case 'toggle-fav-active': {
      const item = store.activeItem();
      if (!item) return;
      const ok = await store.mutateFavorite(item.id, !item.favorite);
      if (ok) toast(item.favorite ? '已取消收藏' : '已收藏', { tone: 'ok' });
      return;
    }
    case 'toggle-nsfw-active': {
      const item = store.activeItem();
      if (!item) return;
      const ok = await store.mutateNsfw(item.id, !item.nsfw);
      if (ok) toast(item.nsfw ? '已标记为 SFW' : '已标记为敏感', { tone: 'ok' });
      return;
    }
    case 'delete-active': {
      const item = store.activeItem();
      if (!item) return;
      const removed = await confirmDelete([item.id], 1);
      if (removed > 0) toast('已移入回收站', { tone: 'ok' });
      return;
    }
    case 'restore-active': {
      const item = store.activeItem();
      if (!item) return;
      const restored = await store.restoreItems([item.id]);
      if (restored > 0) afterItemsMutation();
      else await store.loadFirst(); // 后端一条也没恢复：本地列表回到服务端真实状态
      toast('已恢复', { tone: 'ok' });
      return;
    }
    case 'delete-one': {
      const id = Number(el.dataset.id);
      const removed = await confirmDelete([id], 1);
      if (removed > 0) toast('已移入回收站', { tone: 'ok' });
      return;
    }
    case 'restore-one': {
      const id = Number(el.dataset.id);
      const restored = await store.restoreItems([id]);
      if (restored > 0) afterItemsMutation();
      else await store.loadFirst();
      toast('已恢复', { tone: 'ok' });
      return;
    }
    case 'fav-one': {
      const id = Number(el.dataset.id);
      const item = state.items.find((row) => row.id === id);
      if (!item) return;
      await store.mutateFavorite(id, !item.favorite);
      return;
    }
    case 'nsfw-one': {
      const id = Number(el.dataset.id);
      const item = state.items.find((row) => row.id === id);
      if (!item) return;
      await store.mutateNsfw(id, !item.nsfw);
      return;
    }
    case 'open-source-root':
      return onAction?.('reveal-source');
    case 'open-trash':
      return navigate('trash');
    case 'open-library':
      return navigate('library');
    case 'open-sources':
      return navigate('sources');
    case 'empty-reset':
      await store.resetFilters();
      return;
    case 'density': {
      const value = el.dataset.value;
      if (DENSITIES.some((item) => item.key === value)) store.setDensity(value);
      return;
    }
    case 'view': {
      const value = el.dataset.value;
      if (['grid', 'masonry', 'timeline'].includes(value)) {
        runTransition(() => store.setView(value), { variant: 'view' });
      }
      return;
    }
    default:
      onAction?.(act, el);
  }
}

async function doReindex() {
  const ok = await store.triggerReindex();
  if (ok) {
    toast('已开始重新扫描索引', { tone: 'info', title: '扫描' });
    sweepRefresh();
  } else {
    toast('扫描未能启动', { tone: 'err' });
  }
}

function sweepRefresh() {
  import('./motion.js').then((motion) => motion.sweepOnce());
}

async function confirmDelete(ids, count) {
  const { confirmDialog } = await import('./ui.js');
  const done = await confirmDialog({
    title: '移入回收站',
    sub: 'SOFT DELETE',
    body: `<p>将把 <b class="u-t1">${count}</b> 个资产移入回收站。图片文件本身不会被删除，可随时恢复。</p>`,
    confirmLabel: '移入回收站',
    danger: true,
  });
  if (!done) return 0;
  try {
    const removed = await store.deleteItems(ids);
    // removed 是后端真实生效条数（可能因 500 条截断或 id 已删而少于请求数）。
    // 与请求数不一致时本地乐观更新就不可信了，以服务端为准重新取第一页。
    if (removed > 0 && removed === ids.length) afterItemsMutation();
    else await store.loadFirst();
    return removed;
  } catch (error) {
    toast(error?.message || '删除失败', { tone: 'err' });
    return 0;
  }
}

/** 本地删除 / 恢复成功后刷新列表与统计：store 的 items 事件没有渲染层消费者 */
function afterItemsMutation() {
  renderChrome();
  refreshAfterMutation();
}

async function bulkDelete() {
  const ids = Array.from(state.selection);
  if (ids.length === 0) return;
  const removed = await confirmDelete(ids, ids.length);
  if (removed === 0) return;
  store.setSelectMode(false);
  if (removed < ids.length) {
    toast(`已移入回收站 ${removed} / ${ids.length} 项，其余未生效`, { tone: 'warn', title: '部分完成' });
    return;
  }
  toast(`已移入回收站 ${removed} 项`, { tone: 'ok' });
}

async function bulkRestore() {
  const ids = Array.from(state.selection);
  if (ids.length === 0) return;
  try {
    const restored = await store.restoreItems(ids);
    store.setSelectMode(false);
    // 真实恢复数由后端给出：少于请求数说明有 id 早已不在回收站，重取一页对齐
    if (restored < ids.length) {
      await store.loadFirst();
      toast(`已恢复 ${restored} / ${ids.length} 项，其余未生效`, { tone: 'warn', title: '部分完成' });
      return;
    }
    toast(`已恢复 ${restored} 项`, { tone: 'ok' });
  } catch (error) {
    toast(error?.message || '恢复失败', { tone: 'err' });
  }
}

async function bulkFavorite() {
  const ids = Array.from(state.selection);
  if (ids.length === 0) return;
  let ok = 0;
  for (const id of ids) {
    const item = state.items.find((row) => row.id === id);
    if (!item || item.favorite) continue;
    if (await store.mutateFavorite(id, true)) ok += 1;
  }
  toast(`已收藏 ${ok} 项`, { tone: ok > 0 ? 'ok' : 'warn' });
}

async function restoreAllTrash() {
  let cursor = null;
  const ids = [];
  try {
    for (let guard = 0; guard < 60; guard += 1) {
      const data = await api.list({ deleted: true, cursor, limit: 100, nsfw: 'show' });
      const rows = Array.isArray(data.items) ? data.items : [];
      rows.forEach((row) => ids.push(Number(row.id)));
      cursor = data.next_cursor;
      if (!cursor) break;
    }
  } catch (error) {
    toast(error?.message || '读取回收站失败', { tone: 'err' });
    return;
  }
  if (ids.length === 0) {
    toast('回收站是空的', { tone: 'info' });
    return;
  }
  const ok = await confirmDialog({
    title: '恢复回收站全部内容',
    sub: `${ids.length} ITEMS`,
    body: `<p>将把 <b class="u-t1">${ids.length}</b> 个资产从回收站恢复到相册。恢复后按原有筛选可见。</p>`,
    confirmLabel: '全部恢复',
  });
  if (!ok) return;
  try {
    const restored = await store.restoreItems(ids);
    if (restored < ids.length) {
      toast(`已恢复 ${restored} / ${ids.length} 项，其余未生效`, { tone: 'warn', title: '部分完成' });
    } else {
      toast(`已恢复 ${restored} 项`, { tone: 'ok' });
    }
    if (state.route === 'trash') store.loadFirst();
  } catch (error) {
    toast(error?.message || '恢复失败', { tone: 'err' });
  }
}

export function openInspectorDrawer() {
  const item = store.activeItem();
  if (item) {
    drawer({
      title: `资产 #${item.id}`,
      sub: 'INSPECTOR',
      body: renderInspectorDetail(item),
    });
    hydrateIcons(document);
    return;
  }
  const panel = drawer({
    title: '筛选与可见性',
    sub: 'FILTERS',
    body: renderFilterForm(),
  });
  hydrateIcons(panel.body);
  bindFilterForm(panel.body);
}

/* ── 页头 ─────────────────────────────────────────────────────── */

export function renderPageHead() {
  const host = $('#page-head');
  const route = ROUTES[state.route] || ROUTES.library;
  const stats = state.stats || {};
  const sources = state.sources || [];
  const scanning = store.scanRunning();

  let meta = '';
  if (state.route === 'library') {
    const src = sources.length === 1 ? esc(sources[0].name) : `${sources.length} 个来源`;
    meta = `
      <span class="kv"><b>${fmtCount(state.allTotal)}</b>ASSETS</span>
      <span class="sep" aria-hidden="true">·</span>
      <span class="kv"><b>${esc(fmtBytes(stats.bytes))}</b></span>
      <span class="sep" aria-hidden="true">·</span>
      <span class="kv">${src}</span>`;
  } else if (state.route === 'trash') {
    meta = `
      <span class="kv"><b>${fmtCount(stats.deleted || 0)}</b>IN TRASH</span>
      <span class="sep" aria-hidden="true">·</span>
      <span class="kv">软删除，文件仍在原处</span>`;
  } else {
    const last = sources.reduce((acc, s) => Math.max(acc, Number(s.last_scan) || 0), 0);
    meta = `
      <span class="kv"><b>${sources.length}</b>SOURCES</span>
      <span class="sep" aria-hidden="true">·</span>
      <span class="kv">LAST SCAN <b>${last ? esc(fmtTime(last)) : '—'}</b></span>`;
  }

  const actions =
    state.route === 'trash'
      ? `<button class="btn" type="button" data-act="selectmode" aria-pressed="${state.selectMode}">选择</button>
         <button class="btn" type="button" data-act="restore-all-trash"><span class="ico-slot" data-icon="restore"></span>恢复全部</button>`
      : state.route === 'sources'
        ? `<button class="btn" type="button" data-act="reindex"><span class="ico-slot" data-icon="scan"></span>重新扫描</button>`
        : `<button class="btn is-icon" type="button" data-act="selectmode" aria-pressed="${state.selectMode}" aria-label="批量选择" data-tip="批量选择 V">
           <span class="ico-slot" data-icon="check-square"></span>
         </button>
         <button class="btn" type="button" data-act="reindex"><span class="ico-slot" data-icon="scan"></span>重新扫描</button>`;

  const arc = ARC_BY_ROUTE[state.route] || '0deg';
  const sector = SECTOR_BY_ROUTE[state.route] || 'LIB';
  host.innerHTML = `
    <div class="page-title">
      <div class="page-code" style="--zmd-arc:${arc}"><b>${route.code}</b></div>
      <div class="page-title-main">
        <div class="page-tagline">
          <i aria-hidden="true"></i>ENDFIELD PROTOCOL <b>//</b> ARCHIVE ${sector} <b>//</b> ${route.code}
        </div>
        <h1>${route.zh}<span class="en">${route.en}</span></h1>
        <div class="meta">${meta}</div>
      </div>
      <div class="page-plate">
        <div class="zmd-plate" role="group" aria-label="模块识别">
          <span><em class="k">MOD</em><b>${route.code}</b></span>
          <span><em class="k">SEC</em><b>${sector}</b></span>
          <span>
            <i class="zmd-led" data-state="${scanning ? 'busy' : 'online'}"></i>
            ${scanning ? 'INDEXING' : 'OPERATIONAL'}
          </span>
        </div>
      </div>
    </div>
    <div class="page-head-actions">
      <div class="page-ruler" aria-hidden="true"></div>
      ${actions}
    </div>
  `;
  hydrateIcons(host);
}

/* ── 工具栏 ───────────────────────────────────────────────────── */

export function renderToolbar() {
  const host = $('#toolbar');
  if (state.route === 'sources') {
    const scanning = store.scanRunning();
    const last = state.sources.reduce((acc, s) => Math.max(acc, Number(s.last_scan) || 0), 0);
    host.innerHTML = `
      <div class="lib-toolbar">
        <span class="badge ${scanning ? 'is-accent' : 'is-quiet'}">
          <i class="status-dot ${scanning ? 'is-live' : 'is-ok'}"></i>${scanning ? '扫描中' : '索引就绪'}
        </span>
        <span class="counter"><span>源</span><b>${state.sources.length}</b></span>
        <span class="counter"><span>最近扫描</span><b>${last ? esc(fmtTime(last)) : '—'}</b></span>
        <div class="right">
          <span class="u-t4" style="font-family:var(--font-mono);font-size:var(--fs-xxs)">AUTO SYNC / READ ONLY</span>
        </div>
      </div>`;
    hydrateIcons(host);
    return;
  }

  const isTrash = state.route === 'trash';
  // 隐藏敏感模式下，被筛掉的敏感图在列表里是「不存在」的——用户会以为生图台的图
  // 没被索引。把数量直接挂在筛选按钮上，点一下就能看到。
  const hiddenNsfw = state.filters.nsfw === 'hide' ? Number(state.stats.nsfw ?? 0) : 0;
  const chips = isTrash
    ? `
      <button class="chip is-compact" type="button" data-chip="all" aria-pressed="${!store.hasFilters()}">全部回收项</button>
      <button class="chip is-compact" type="button" data-chip="favorite" aria-pressed="${state.filters.favorite}">收藏</button>
      <button class="chip is-compact" type="button" data-chip="days" aria-pressed="${state.filters.days === 7}">近 7 天</button>
      <span class="counter" style="margin-left:6px"><b>${state.filtered}</b><span>可恢复</span></span>`
    : `
      <button class="chip is-compact" type="button" data-chip="all" aria-pressed="${!store.hasFilters()}">全部 <span class="n" data-count="total">${state.allTotal}</span></button>
      <button class="chip is-compact" type="button" data-chip="favorite" aria-pressed="${state.filters.favorite}">收藏 <span class="n">${state.stats.favorite ?? 0}</span></button>
      <button class="chip is-compact" type="button" data-chip="days" aria-pressed="${state.filters.days === 7}">近 7 天</button>
      <button class="chip is-compact" type="button" data-chip="orient" aria-pressed="${state.filters.orient === 'portrait'}">竖图</button>
      <button class="chip is-compact" type="button" data-chip="nsfw" aria-pressed="${state.filters.nsfw !== 'hide'}"
              ${hiddenNsfw > 0 ? `data-tip="另有 ${hiddenNsfw} 张敏感内容未显示，点此显示"` : ''}>
        <span class="ico-slot" data-icon="${state.filters.nsfw === 'hide' ? 'eye-off' : 'eye'}"></span>
        ${state.filters.nsfw === 'only' ? '仅敏感' : state.filters.nsfw === 'show' ? '含敏感' : `隐藏敏感${hiddenNsfw > 0 ? ` <span class="n">${hiddenNsfw}</span>` : ''}`}
      </button>`;

  const viewSeg = `
    <div class="segctl is-sm" role="group" aria-label="视图切换" id="view-seg">
      <span class="thumb" aria-hidden="true"></span>
      <button type="button" data-view="grid" aria-pressed="${state.view === 'grid'}" aria-label="网格视图" data-tip="网格 G"><span class="ico-slot" data-icon="grid"></span></button>
      <button type="button" data-view="masonry" aria-pressed="${state.view === 'masonry'}" aria-label="瀑布视图" data-tip="瀑布 M"><span class="ico-slot" data-icon="masonry"></span></button>
      <button type="button" data-view="timeline" aria-pressed="${state.view === 'timeline'}" aria-label="时间线视图" data-tip="时间线 T"><span class="ico-slot" data-icon="timeline"></span></button>
    </div>`;

  host.innerHTML = `
    <div class="lib-toolbar">
      <div class="chips" role="group" aria-label="快捷筛选">${chips}</div>
      <div class="right">
        ${viewSeg}
        <label class="select is-sm" title="排序">
          <span class="lbl">SORT</span>
          <select id="sort-select" aria-label="排序方式">
            <option value="newest" ${state.filters.sort === 'newest' ? 'selected' : ''}>最新优先</option>
            <option value="oldest" ${state.filters.sort === 'oldest' ? 'selected' : ''}>最早优先</option>
          </select>
        </label>
        <button class="btn is-icon is-sm" type="button" data-act="toggle-density"
                aria-label="切换密度" data-tip="${DENSITIES.find((d) => d.key === state.density)?.label || ''}">
          <span class="ico-slot" data-icon="sliders"></span>
        </button>
      </div>
    </div>`;

  hydrateIcons(host);
  positionSegThumb();

  host.querySelector('#sort-select')?.addEventListener('change', (event) => {
    store.setFilter('sort', event.target.value);
  });
}

function positionSegThumb() {
  const seg = $('#view-seg');
  if (!seg) return;
  const active = seg.querySelector('[aria-pressed="true"]');
  const thumb = seg.querySelector('.thumb');
  if (!active || !thumb) return;
  const box = seg.getBoundingClientRect();
  const rect = active.getBoundingClientRect();
  thumb.style.width = `${rect.width}px`;
  thumb.style.transform = `translateX(${rect.left - box.left - 3}px)`;
}

function applyChip(chip) {
  switch (chip) {
    case 'all':
      return store.resetFilters();
    case 'favorite':
      return store.setFilter('favorite', !state.filters.favorite);
    case 'days':
      return store.setFilter('days', state.filters.days === 7 ? null : 7);
    case 'model':
      return store.setFilter('model', state.filters.model === '4-5' ? null : '4-5');
    case 'orient':
      return store.setFilter('orient', state.filters.orient === 'portrait' ? null : 'portrait');
    case 'nsfw':
      return store.setFilter('nsfw', state.filters.nsfw === 'hide' ? 'show' : 'hide');
    default:
      return undefined;
  }
}

/* ── 状态栏 / 侧栏计数 / 系统状态 ─────────────────────────────── */

export function renderChrome() {
  const stats = state.stats || {};
  const app = $('#app');

  app.dataset.nsfw = state.filters.nsfw;
  app.dataset.selectmode = state.selectMode ? 'on' : 'off';
  app.dataset.scanning = state.scan?.running ? '1' : '0';

  // 侧栏计数（控制台左栏的相册子导航用 [data-count] 复用同一批数字）
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
    for (const sub of $$(`#rail-sub [data-count="${id}"]`)) sub.textContent = value;
  };
  setText('nav-count-all', fmtCount(state.allTotal));
  setText('nav-count-fav', fmtCount(stats.favorite ?? 0));
  setText('nav-count-nsfw', fmtCount(stats.nsfw ?? 0));
  setText('nav-count-src', String(state.sources.length));
  setText('nav-count-trash', fmtCount(stats.deleted ?? 0));
  setText('rail-bytes', fmtBytes(stats.bytes ?? 0));
  setText('rail-cache', fmtBytes(stats.cache_bytes ?? 0));

  const meter = $('#rail-meter > i');
  if (meter) {
    const bytes = Number(stats.bytes) || 0;
    const cache = Number(stats.cache_bytes) || 0;
    const ratio = bytes > 0 ? Math.min(100, (cache / bytes) * 100) : 0;
    meter.style.setProperty('--v', `${ratio.toFixed(1)}%`);
    meter.parentElement?.setAttribute('data-tone', ratio > 60 ? 'warn' : 'ok');
  }

  // 侧栏选中态
  $$('[data-route]').forEach((el) => {
    if (el.dataset.route === state.route) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  // 选中态：控制台左栏也有一份同样的快捷筛选按钮，两处都要跟着状态走
  for (const favNav of $$('[data-quick="favorite"]')) {
    favNav.classList.toggle('is-on', state.filters.favorite && state.route === 'library');
  }
  for (const nsfwNav of $$('[data-quick="nsfw"]')) {
    nsfwNav.classList.toggle('is-on', state.filters.nsfw !== 'hide');
  }
  // 左栏的「敏感内容」入口只在右栏 VISIBILITY = 全部显示 / 仅敏感 时出现；
  // 隐藏敏感模式下没必要留一条通往敏感内容的入口（要开回来用右栏那三个按钮）。
  for (const nsfwNav of $$('#rail-sub [data-quick="nsfw"]')) {
    nsfwNav.hidden = state.filters.nsfw === 'hide';
  }

  const density = DENSITIES.find((d) => d.key === state.density) || DENSITIES[1];
  setText('density-label', density.label);
  setText('density-idx', density.idx);

  // 面包屑
  const route = ROUTES[state.route] || ROUTES.library;
  setText('crumb-root', state.route === 'library' ? '相册' : '相册');
  const crumb = $('#crumb-current');
  if (crumb) {
    let label = route.crumb;
    const tokens = store.filterTokens();
    if (state.route === 'library' && tokens.length > 0) {
      const head = `${tokens[0].label} ${tokens[0].value}`;
      label = tokens.length > 1 ? `${head} +${tokens.length - 1}` : head;
    }
    crumb.textContent = label;
  }

  // 系统状态
  const sys = $('#sys-status');
  const sysText = $('#sys-text');
  const scanning = store.scanRunning();
  if (sys) {
    sys.dataset.state = state.error ? 'error' : scanning ? 'scanning' : 'ready';
  }
  if (sysText) {
    sysText.textContent = state.error ? '连接异常' : scanning ? '扫描索引中' : '索引就绪';
  }
  $('#scanline')?.classList.toggle('is-on', scanning);

  const stateSeg = $('#status-state');
  const statusText = $('#status-state-text');
  if (stateSeg) stateSeg.classList.toggle('is-err', Boolean(state.error));
  if (statusText) statusText.textContent = state.error ? 'ERROR' : scanning ? 'INDEXING' : 'READY';
  $('#status-scan').hidden = !scanning;

  // 状态栏数值
  countUp($('#status-total'), state.allTotal, { format: (n) => String(Math.round(n)) });
  countUp($('#status-filtered'), state.filtered, { format: (n) => String(Math.round(n)) });
  countUp($('#status-nsfw'), stats.nsfw ?? 0, { format: (n) => String(Math.round(n)) });

  const selectedCount = state.selection.size;
  const selectedSeg = $('#status-selected');
  if (selectedSeg) selectedSeg.hidden = selectedCount === 0;
  countUp($('#status-selected-n'), selectedCount, { format: (n) => String(Math.round(n)) });

  renderSelectionBar();
}

function renderSelectionBar() {
  const bar = $('#selection-bar');
  if (!bar) return;
  const count = state.selection.size;
  const open = state.selectMode;
  bar.classList.toggle('is-open', open);
  if (!open) return;
  const isTrash = state.route === 'trash';
  bar.innerHTML = `
    <span class="count"><b>${count}</b>已选</span>
    <button class="btn is-sm is-quiet" type="button" data-act="select-all">全选本页</button>
    <button class="btn is-sm is-quiet" type="button" data-act="select-none">清空</button>
    <span class="sep" aria-hidden="true"></span>
    ${isTrash
      ? `<button class="btn is-sm is-primary" type="button" data-act="bulk-restore" ${count ? '' : 'aria-disabled="true"'}>恢复所选</button>`
      : `<button class="btn is-sm" type="button" data-act="bulk-favorite" ${count ? '' : 'aria-disabled="true"'}>收藏所选</button>
         <button class="btn is-sm is-danger" type="button" data-act="bulk-delete" ${count ? '' : 'aria-disabled="true"'}>移入回收站</button>`}
    <button class="btn is-sm is-quiet" type="button" data-act="selectmode">退出</button>
  `;
}

/* ── 检查器 ───────────────────────────────────────────────────── */

let inspectorMode = ''; // 'filters' | 'detail:<id>'

export function renderInspector() {
  const body = $('#inspector-body');
  const title = $('#inspector-title');
  if (!body) return;
  const item = store.activeItem();
  const nextMode = item ? `detail:${item.id}` : state.route === 'sources' ? 'index' : 'filters';

  if (nextMode === inspectorMode) {
    updateInspectorValues();
    return;
  }
  inspectorMode = nextMode;

  if (item) {
    if (title) title.textContent = 'Asset';
    body.innerHTML = renderInspectorDetail(item);
    hydrateIcons(body);
    return;
  }

  if (state.route === 'sources') {
    if (title) title.textContent = 'Index';
    body.innerHTML = renderIndexPanel();
    hydrateIcons(body);
    return;
  }

  if (title) title.textContent = 'Filters';
  body.innerHTML = renderFilterForm();
  hydrateIcons(body);
  bindFilterForm(body);
}

/** 数据源页的右栏：索引状态与存储，而不是筛选器 */
function renderIndexPanel() {
  const stats = state.stats || {};
  const scan = state.scan || { running: false, last: {} };
  const rows = state.sources
    .map(
      (source) => `
      <div class="kv-row">
        <span class="k">${esc(source.name)}</span>
        <span class="v">${fmtCount(source.count ?? 0)} 项 · ${esc(fmtTime(source.last_scan))}</span>
      </div>`
    )
    .join('');
  const lastRows = Object.keys(scan.last || {})
    .map((name) => {
      const row = scan.last[name] || {};
      return `<div class="kv-row"><span class="k">${esc(name)}</span><span class="v is-mono">${
        row.error ? '失败' : `+${row.added ?? 0} / ${row.elapsed ?? 0}s`
      }</span></div>`;
    })
    .join('');

  return `
    <div class="filter-form">
      <div class="insp-block" style="padding-top:0">
        <div class="insp-block-head"><span class="no">01</span><span class="u-label">Index State</span>
          <span class="spacer"></span>
          <span class="badge ${scan.running ? 'is-accent' : 'is-quiet'}">${scan.running ? 'RUNNING' : 'IDLE'}</span>
        </div>
        ${scan.running ? `<div class="progress is-live" style="margin-bottom:8px"><i style="--v:60%"></i></div>` : ''}
        <div class="kv-list">
          <div class="kv-row"><span class="k">索引总量</span><span class="v">${fmtCount(stats.total ?? 0)} 项</span></div>
          <div class="kv-row"><span class="k">索引字节</span><span class="v">${esc(fmtBytes(stats.bytes ?? 0))}</span></div>
          <div class="kv-row"><span class="k">缩略图缓存</span><span class="v">${esc(fmtBytes(stats.cache_bytes ?? 0))}</span></div>
        </div>
      </div>

      <div class="insp-block">
        <div class="insp-block-head"><span class="no">02</span><span class="u-label">Sources</span></div>
        <div class="kv-list">${rows || '<div class="u-t4">暂无来源</div>'}</div>
      </div>

      <div class="insp-block">
        <div class="insp-block-head"><span class="no">03</span><span class="u-label">Last Run</span></div>
        <div class="kv-list">${lastRows || '<div class="u-t4">还没有扫描记录</div>'}</div>
      </div>

      <div class="insp-block">
        <div class="insp-block-head"><span class="no">04</span><span class="u-label">Maintenance</span></div>
        <button class="btn is-sm" type="button" data-act="reindex" style="width:100%">
          <span class="ico-slot" data-icon="refresh"></span>重新扫描全部来源
        </button>
        <p class="filter-hint">扫描只读取来源目录，不会修改或删除任何图片文件。</p>
      </div>
    </div>
  `;
}

/**
 * 增量更新检查器：不重建 DOM，避免把「模型」输入框的焦点和光标位置冲掉，
 * 但要把按钮的按下态与统计数字同步到最新 state。
 */
function updateInspectorValues() {
  const body = $('#inspector-body');
  if (!body) return;
  if (inspectorMode === 'filters') {
    const f = state.filters;
    body.querySelectorAll('[data-act="filter-nsfw"]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.value === f.nsfw));
    });
    const hintEl = body.querySelector('[data-nsfw-hint]');
    if (hintEl) hintEl.textContent = NSFW_HINTS[f.nsfw];
    const nsfwBadge = body.querySelector('[data-nsfw-badge]');
    if (nsfwBadge) {
      nsfwBadge.textContent = f.nsfw === 'hide' ? 'SAFE' : f.nsfw === 'only' ? 'ONLY' : 'OPEN';
      nsfwBadge.className = `badge ${f.nsfw === 'hide' ? 'is-quiet' : 'is-warn'}`;
    }
    body.querySelectorAll('[data-act="filter-orient"]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String((btn.dataset.value || null) === f.orient));
    });
    body.querySelectorAll('[data-act="filter-days"]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.value) === f.days));
    });
    const fav = body.querySelector('#filter-favorite');
    if (fav) fav.checked = Boolean(f.favorite);
    const stats = state.stats || {};
    const cells = body.querySelectorAll('.stat-mini .cell b');
    const values = [stats.total, stats.sfw, stats.nsfw, stats.deleted];
    cells.forEach((cell, index) => {
      const next = fmtCount(Number(values[index]) || 0);
      if (cell.textContent !== next) cell.textContent = next;
    });
    const bar = body.querySelector('.ratio-bar');
    if (bar) {
      const total = Math.max(1, Number(stats.total) || 0);
      const sfw = bar.querySelector('.sfw');
      const nsfw = bar.querySelector('.nsfw');
      if (sfw) sfw.style.width = `${((Number(stats.sfw) || 0) / total) * 100}%`;
      if (nsfw) nsfw.style.width = `${((Number(stats.nsfw) || 0) / total) * 100}%`;
    }
    return;
  }
  const item = store.activeItem();
  if (item && inspectorMode !== `detail:${item.id}`) renderInspector();
}

/** 筛选面板（检查器与抽屉共用） */
export function renderFilterForm() {
  const f = state.filters;
  const stats = state.stats || {};
  const sourceOptions = state.sources
    .map(
      (source) =>
        `<option value="${source.id}" ${f.source === source.id ? 'selected' : ''}>${esc(source.name)}</option>`
    )
    .join('');
  const nsfwChips = [
    { value: 'hide', label: '隐藏敏感' },
    { value: 'show', label: '全部显示' },
    { value: 'only', label: '仅敏感' },
  ]
    .map(
      (opt) => `
      <button class="chip is-compact" type="button" data-act="filter-nsfw" data-value="${opt.value}"
              aria-pressed="${f.nsfw === opt.value}">${opt.label}</button>`
    )
    .join('');
  const nsfwHint = NSFW_HINTS[f.nsfw];

  return `
    <div class="filter-form">
      ${
        f.q
          ? `<div class="insp-block" style="padding-top:0">
               <div class="insp-block-head"><span class="no">00</span><span class="u-label">Query</span>
                 <span class="spacer"></span>
                 <button class="btn is-quiet is-sm" type="button" data-act="clear-q">清除</button>
               </div>
               <div class="query-chip" title="${esc(f.q)}">${esc(f.q)}</div>
             </div>`
          : ''
      }

      <div class="insp-block">
        <div class="insp-block-head"><span class="no">01</span><span class="u-label">Visibility</span>
          <span class="spacer"></span>
          <span class="badge ${f.nsfw === 'hide' ? 'is-quiet' : 'is-warn'}" data-nsfw-badge>${f.nsfw === 'hide' ? 'SAFE' : f.nsfw === 'only' ? 'ONLY' : 'OPEN'}</span>
        </div>
        <div class="chips">${nsfwChips}</div>
        <p class="filter-hint" data-nsfw-hint>${nsfwHint}</p>
      </div>

      <div class="insp-block">
        <div class="insp-block-head"><span class="no">02</span><span class="u-label">Filters</span>
          <span class="spacer"></span>
          <button class="btn is-quiet is-sm" type="button" data-act="filter-reset">重置</button>
        </div>
        <div class="filter-field">
          <span class="u-label">方向</span>
          <div class="chips">
            <button class="chip is-compact" type="button" data-act="filter-orient" data-value="portrait" aria-pressed="${f.orient === 'portrait'}">竖图</button>
            <button class="chip is-compact" type="button" data-act="filter-orient" data-value="landscape" aria-pressed="${f.orient === 'landscape'}">横图</button>
            <button class="chip is-compact" type="button" data-act="filter-orient" data-value="square" aria-pressed="${f.orient === 'square'}">方形</button>
          </div>
        </div>
        <div class="filter-field">
          <span class="u-label">时间</span>
          <div class="chips">
            <button class="chip is-compact" type="button" data-act="filter-days" data-value="7" aria-pressed="${f.days === 7}">7 天</button>
            <button class="chip is-compact" type="button" data-act="filter-days" data-value="30" aria-pressed="${f.days === 30}">30 天</button>
            <button class="chip is-compact" type="button" data-act="filter-days" data-value="90" aria-pressed="${f.days === 90}">90 天</button>
          </div>
        </div>
        <div class="filter-field">
          <span class="u-label">模型 / 来源</span>
          <label class="field is-sm">
            <input id="filter-model" type="text" value="${esc(f.model || '')}" placeholder="模型模糊匹配，如 4-5" autocomplete="off">
          </label>
          <label class="select is-sm" style="width:100%">
            <select id="filter-source" style="width:100%" aria-label="来源">
              <option value="">全部来源</option>
              ${sourceOptions}
            </select>
          </label>
        </div>
        <div class="filter-field">
          <label class="switch">
            <input type="checkbox" id="filter-favorite" ${f.favorite ? 'checked' : ''}>
            <span class="track"></span>
            <span class="switch-text">只看收藏</span>
          </label>
        </div>
      </div>

      <div class="insp-block">
        <div class="insp-block-head"><span class="no">03</span><span class="u-label">Statistics</span></div>
        <div class="stat-mini">
          <div class="cell"><b>${fmtCount(stats.total ?? 0)}</b><span>Total</span></div>
          <div class="cell"><b>${fmtCount(stats.sfw ?? 0)}</b><span>SFW</span></div>
          <div class="cell"><b>${fmtCount(stats.nsfw ?? 0)}</b><span>Sensitive</span></div>
          <div class="cell"><b>${fmtCount(stats.deleted ?? 0)}</b><span>Trash</span></div>
        </div>
        ${ratioBar(stats)}
      </div>

      <div class="insp-block">
        <div class="insp-block-head"><span class="no">04</span><span class="u-label">Storage</span></div>
        <div class="kv-list">
          <div class="kv-row"><span class="k">索引字节</span><span class="v">${esc(fmtBytes(stats.bytes ?? 0))}</span></div>
          <div class="kv-row"><span class="k">缩略图缓存</span><span class="v">${esc(fmtBytes(stats.cache_bytes ?? 0))}</span></div>
          <div class="kv-row"><span class="k">最近同步</span><span class="v is-mono">${state.lastSync ? esc(fmtTime(state.lastSync / 1000)) : '—'}</span></div>
        </div>
      </div>
    </div>
  `;
}

function ratioBar(stats) {
  const total = Number(stats.total) || 0;
  const nsfw = Number(stats.nsfw) || 0;
  const sfw = Number(stats.sfw) || 0;
  const sum = Math.max(1, total);
  return `
    <div style="margin-top:10px">
      <div class="ratio-bar" role="img" aria-label="SFW ${sfw} 张，敏感 ${nsfw} 张">
        <i class="sfw" style="width:${(sfw / sum) * 100}%"></i>
        <i class="nsfw" style="width:${(nsfw / sum) * 100}%"></i>
      </div>
      <div class="ratio-legend">
        <span><i style="background:var(--ok)"></i>SFW ${sfw}</span>
        <span><i style="background:var(--line-hi)"></i>敏感 ${nsfw}</span>
      </div>
    </div>`;
}

function bindFilterForm(root = document) {
  const model = root.querySelector('#filter-model');
  if (model) {
    let timer = 0;
    model.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        store.setFilter('model', model.value.trim() || null);
      }, 420);
    });
  }
  const source = root.querySelector('#filter-source');
  source?.addEventListener('change', () => {
    const value = source.value === '' ? null : Number(source.value);
    store.setFilter('source', value);
  });
  const favorite = root.querySelector('#filter-favorite');
  favorite?.addEventListener('change', () => store.setFilter('favorite', favorite.checked));
}

/** 选中项详情 */
function renderInspectorDetail(item) {
  const extra = item.extra && typeof item.extra === 'object' ? item.extra : {};
  const extraRows = Object.entries(extra)
    .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
    .slice(0, 12)
    .map(
      ([key, value]) => `
      <div class="kv-row"><span class="k">${esc(key)}</span><span class="v is-mono" title="${esc(value)}">${esc(
        Array.isArray(value) ? value.join(', ') : String(value)
      )}</span></div>`
    )
    .join('');

  return `
    <div class="insp-block" style="padding-top:0">
      <div class="insp-block-head">
        <span class="no">${esc(String(item.id).padStart(4, '0'))}</span>
        <span class="u-label">Selected</span>
        <span class="spacer"></span>
        <button class="btn is-icon is-quiet is-sm" type="button" data-act="open-active" aria-label="打开查看器" data-tip="打开查看器 ␣">
          <span class="ico-slot" data-icon="external"></span>
        </button>
      </div>
      <div class="kv-list">
        <div class="kv-row"><span class="k">尺寸</span><span class="v">${item.width && item.height ? `${item.width} × ${item.height}` : '—'}</span></div>
        <div class="kv-row"><span class="k">大小</span><span class="v">${esc(fmtBytes(item.size))}</span></div>
        <div class="kv-row"><span class="k">来源</span><span class="v">${esc(item.source || '—')}</span></div>
        <div class="kv-row"><span class="k">创建</span><span class="v is-mono">${esc(fmtTime(item.created_at))}</span></div>
        <div class="kv-row"><span class="k">状态</span><span class="v">${item.nsfw ? '敏感' : 'SFW'}${item.nsfw_src === 'manual' ? ' · 人工' : ''}${item.favorite ? ' · 收藏' : ''}</span></div>
      </div>
    </div>

    <div class="insp-block">
      <div class="insp-block-head"><span class="no">01</span><span class="u-label">Prompt</span><span class="spacer"></span>
        <button class="btn is-icon is-quiet is-sm" type="button" data-act="copy-active-prompt" aria-label="复制提示词" data-tip="复制">
          <span class="ico-slot" data-icon="copy"></span>
        </button>
      </div>
      <div class="text-box ${item.prompt ? '' : 'is-empty'}">${item.prompt ? esc(item.prompt) : '该资产没有提示词记录'}</div>
    </div>

    <div class="insp-block">
      <div class="insp-block-head"><span class="no">02</span><span class="u-label">Parameters</span></div>
      <div class="spec-grid">
        <div class="spec-cell"><b>Model</b><span>${esc(shortModel(item.model))}</span></div>
        <div class="spec-cell"><b>Steps</b><span>${item.steps ?? '—'}</span></div>
        <div class="spec-cell"><b>Scale</b><span>${item.scale ?? '—'}</span></div>
        <div class="spec-cell"><b>Sampler</b><span>${esc(item.sampler || '—')}</span></div>
        <div class="spec-cell"><b>Seed</b><span>${esc(item.seed ?? '—')}</span></div>
        <div class="spec-cell"><b>Transport</b><span>${esc(item.transport || '—')}</span></div>
      </div>
    </div>

    <div class="insp-block">
      <div class="insp-block-head"><span class="no">03</span><span class="u-label">File</span></div>
      <div class="kv-list">
        <div class="kv-row"><span class="k">Name</span><span class="v is-mono" title="${esc(item.name)}">${esc(item.name)}</span></div>
        <div class="kv-row"><span class="k">Ext</span><span class="v is-mono">${esc(item.ext || '—')}</span></div>
        <div class="kv-row"><span class="k">Modified</span><span class="v is-mono">${esc(fmtTime(item.mtime_ns / 1e6))}</span></div>
      </div>
    </div>

    ${extraRows ? `
    <div class="insp-block">
      <div class="insp-block-head"><span class="no">04</span><span class="u-label">Extra</span></div>
      <div class="kv-list">${extraRows}</div>
    </div>` : ''}

    <div class="insp-block">
      <div class="insp-block-head"><span class="no">05</span><span class="u-label">Actions</span></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
        <button class="btn is-sm" type="button" data-act="toggle-fav-active">
          <span class="ico-slot" data-icon="${item.favorite ? 'star-fill' : 'star'}"></span>${item.favorite ? '取消收藏' : '收藏'}
        </button>
        <button class="btn is-sm" type="button" data-act="toggle-nsfw-active">
          <span class="ico-slot" data-icon="${item.nsfw ? 'unlock' : 'lock'}"></span>${item.nsfw ? '标为 SFW' : '标为敏感'}
        </button>
        ${state.route === 'trash'
          ? `<button class="btn is-sm is-primary" style="grid-column:1/-1" type="button" data-act="restore-active">恢复此项</button>`
          : `<button class="btn is-sm is-danger" style="grid-column:1/-1" type="button" data-act="delete-active">移入回收站</button>`}
      </div>
    </div>
  `;
}

/* ── 辅助 ─────────────────────────────────────────────────────── */

export function setBootSub(text) {
  const el = $('#boot-sub');
  if (el) el.textContent = text;
}

export function failState(message) {
  return emptyState({
    code: 'ERR',
    title: '无法读取相册数据',
    desc: esc(message || '未知错误'),
    tone: 'error',
    hint: 'ASTRBOT / PLUGIN BRIDGE',
    actions: `<button class="btn" type="button" data-act="open-library">重试</button>`,
  });
}








