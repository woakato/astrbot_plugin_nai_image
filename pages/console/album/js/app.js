/* app.js — 启动、路由、渲染调度。 */

import { $ } from './dom.js';
import * as store from './store.js';
import { state } from './store.js';
import {
  initShell,
  renderChrome,
  renderPageHead,
  renderToolbar,
  renderInspector,
  setActionHandler,
  navigate,
  setTheme,
  toggleInspector,
  toggleSidebar,
  openInspectorDrawer,
  hydrateIcons,
} from './shell.js';
import { initLibrary, renderLibrary, syncSelection, patchCard, relayout, appendCards, syncCardIntrinsicSize } from './pages/library.js';
import { renderSources } from './pages/sources.js';
import { initViewer, openViewer } from './pages/viewer.js';
import { initPalette, openPalette, closePalette } from './pages/palette.js';
import { toast, drawer, emptyState } from './ui.js';
import { setBootSub } from './shell.js';

let scheduled = false;
let pendingFull = false;
let booted = false;
let errorShown = false;
let lastRenderAt = 0;

/* ── 启动 ─────────────────────────────────────────────────────── */

async function boot() {
  const startedAt = performance.now();
  setBootSub('Initializing Index…');

  initShell();
  initLibrary();
  initViewer();
  initPalette();

  // 给页面模块用的钩子（避免循环 import）
  window.__galleryOpenViewer = (id) => openViewer(Number(id));
  window.__galleryNavigate = (route) => navigate(route);
  window.__galleryToggleInspector = () => toggleInspector();
  window.__galleryToggleSidebar = () => toggleSidebar();

  // 沙箱 iframe 里没有 localStorage：异步拉一次服务端 UI 状态，
  // 拿到且与当前不同就重渲染一次。绝不阻塞首屏。
  store
    .hydrateUiState()
    .then((changed) => {
      if (changed) store.emit("ui-hydrated", null);
    })
    .catch(() => {
      /* 读不到就按默认值走 */
    });

  setActionHandler(globalAction);
  store.subscribe(onStoreChange);
  window.addEventListener('hashchange', () => {
    const route = parseHash();
    if (route !== state.route) navigate(route, { fromHash: true });
  });
  window.addEventListener('error', (event) => {
    console.error('[gallery] runtime error', event.error || event.message);
    if (!errorShown) {
      errorShown = true;
      toast(event.message || '脚本运行错误', { tone: 'err', title: '运行错误', duration: 6000 });
    }
  });
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[gallery] unhandled rejection', event.reason);
  });

  const route = parseHash();
  if (route !== state.route) state.route = route;

  setBootSub(store.isTrash() ? 'Reading Trash…' : 'Loading Assets…');
  try {
    if (route === 'sources') await store.refreshMeta();
    else await store.loadFirst();
  } catch (error) {
    console.error('[gallery] boot load failed', error);
  }

  renderAll();
  booted = true;
  finishBoot(startedAt);
}

function parseHash() {
  const raw = String(location.hash || '')
    .replace(/^#\/?/, '')
    .split('?')[0];
  if (raw === 'sources' || raw === 'trash' || raw === 'library') return raw;
  return 'library';
}

function finishBoot(startedAt) {
  const elapsed = performance.now() - startedAt;
  const wait = Math.max(0, 460 - elapsed);
  setTimeout(() => {
    $('#boot')?.classList.add('is-done');
    document.body.classList.add('is-ready');
    // 首屏后把焦点交给内容区，键盘用户可以直接操作
    setTimeout(() => $('#scroll')?.focus({ preventScroll: true }), 60);
  }, wait);
}

/* ── 渲染调度 ─────────────────────────────────────────────────── */

function onStoreChange({ type, detail }) {
  if (!booted) return;
  switch (type) {
    case 'item':
      if (detail?.id) patchCard(detail.id, detail.patch || {});
      renderChrome();
      renderInspector();
      return;
    case 'selection':
      syncSelection();
      renderChrome();
      return;
    case 'chrome':
      renderChrome();
      return;
    case 'loading':
      if (detail?.more) {
        // 追加加载只更新尾部提示
        const sentinel = document.querySelector('.more-sentinel');
        if (sentinel) {
          sentinel.innerHTML = detail.more
            ? `<span class="spinner" aria-hidden="true"></span><span>Loading next block</span>`
            : '';
        }
      }
      return;
    case 'filters':
    case 'view':
    case 'density':
    case 'selectmode':
    case 'route':
    case 'error':
      schedule({ full: true, resetScroll: true });
      return;
    case 'data':
      if (detail?.mode === 'more') {
        appendCards(state.lastAppended || []);
        renderChrome();
        renderPageHead();
        return;
      }
      schedule({ full: true, resetScroll: true });
      return;
    case 'meta':
      schedule({ full: state.route === 'sources', resetScroll: false });
      return;
    case 'scan':
      renderChrome();
      schedule({ full: false, resetScroll: false });
      return;
    case 'scan-done':
      toast('索引扫描完成', { tone: 'ok', title: '扫描' });
      schedule({ full: true, resetScroll: false });
      return;
    case 'action':
      return;
    default:
      return;
  }
}

function schedule({ full = true, resetScroll = false } = {}) {
  pendingFull = pendingFull || full;
  if (resetScroll) state.__resetScroll = true;
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    const shouldFull = pendingFull;
    const reset = Boolean(state.__resetScroll);
    pendingFull = false;
    state.__resetScroll = false;
    renderAll({ full: shouldFull, resetScroll: reset });
  });
}

function renderAll({ full = true, resetScroll = false } = {}) {
  renderChrome();
  renderPageHead();
  renderToolbar();
  renderInspector();
  if (!full) return;
  if (resetScroll) {
    const scroll = $('#scroll');
    if (scroll) scroll.scrollTop = 0;
  }
  if (state.route === 'sources') {
    renderSources();
  } else {
    renderLibrary();
  }
  if (state.route === 'trash') {
    decorateTrash();
  }
  lastRenderAt = performance.now();
}

function decorateTrash() {
  const content = $('#content');
  if (!content || content.querySelector('.trash-banner')) return;
  const banner = document.createElement('div');
  banner.className = 'trash-banner';
  banner.innerHTML = `
    <span class="ico-slot" data-icon="info"></span>
    <div>
      <b>回收站是软删除</b>：这里只会移除索引标记，图片文件仍留在磁盘原处。
      恢复后立即回到相册；如需彻底清理磁盘，请直接操作来源目录。
    </div>`;
  content.prepend(banner);
  hydrateIcons(banner);
}

/* ── 全局动作 ─────────────────────────────────────────────────── */

function globalAction(act, payload) {
  switch (act) {
    case 'palette':
      return openPalette();
    case 'open-viewer': {
      const id = typeof payload === 'number' ? payload : Number(payload?.dataset?.id);
      if (Number.isFinite(id)) return openViewer(id);
      return undefined;
    }
    case 'open-inspector-drawer':
      return openInspectorDrawer();
    case 'reveal-source':
      return toast('数据源路径可在「数据源」页查看', { tone: 'info' });
    case 'reload':
      return window.location.reload();
    default:
      return undefined;
  }
}

/* ── 样式钩子：让状态驱动 CSS 的部分保持一致 ─────────────────── */

store.subscribe(({ type }) => {
  if (type === 'route' || type === 'filters') {
    document.documentElement.dataset.nsfw = state.filters.nsfw;
  }
});

boot().catch((error) => {
  console.error('[gallery] boot failed', error);
  const host = $('#content');
  if (host) {
    host.innerHTML = emptyState({
      code: 'FATAL',
      title: '界面初始化失败',
      desc: String(error?.message || error),
      tone: 'error',
      actions: `<button class="btn" type="button" onclick="location.reload()">重新加载</button>`,
    });
  }
  $('#boot')?.classList.add('is-done');
});

/* 切回相册视图时自动重取首页。
   相册只 boot 一次，之后在生图台生成的图即使已经入库也不会出现在列表里，
   用户会以为「没被扫到」。这里监听视图面板的可见性变化，从隐藏变为可见时
   重新取第一页 + 刷新统计；首次 boot 已取过，不会重复。
   刷新必须让开「切视图那几帧」：同步发起会和 96 张卡的重新布局抢主线程，
   所以推到 requestIdleCallback（没有则延时 200ms）。 */
function scheduleIdle(task) {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(task, { timeout: 800 });
    return;
  }
  setTimeout(task, 200);
}

function watchViewResume() {
  const panel = document.getElementById('view-album');
  if (!panel || typeof IntersectionObserver !== 'function') return;
  let wasVisible = !panel.hidden;
  const observer = new IntersectionObserver((entries) => {
    const visible = entries.some((entry) => entry.isIntersecting);
    if (visible && !wasVisible && booted) {
      // 面板刚由隐藏变可见：此时才有真实宽度，重算一次 content-visibility 的占位尺寸
      // （隐藏期间量到的是 0 或旧宽度，写进去容器高度就对不上）。
      requestAnimationFrame(() => syncCardIntrinsicSize());
      scheduleIdle(() => {
        store.loadFirst().catch(() => {});
        store.refreshStats().catch(() => {});
      });
    }
    wasVisible = visible;
  }, { threshold: 0.01 });
  observer.observe(panel);
}

watchViewResume();

// 供调试/验证脚本读取的真实运行时状态
window.__gallery = {
  get state() {
    return state;
  },
  store,
  openPalette,
  closePalette,
  openViewer,
  setTheme,
  lastRenderAt: () => lastRenderAt,
};
