/* pages/library.js — 相册工作台：网格 / 瀑布流 / 时间线。 */

import { $, $$, esc, fmtBytes, fmtCount, fmtDay, fmtTime, icon, hydrateIcons, aspectOf, sizeLabel, codeOf, shortModel, delegate, clamp } from '../dom.js';
import * as store from '../store.js';
import { state } from '../store.js';
import { loadThumbs, thumbError } from '../assets.js';
import { reveal, bindScrollFx, scrollIntoView } from '../motion.js';
import { emptyState, skeletonCards } from '../ui.js';

let content = null;
let scrollEl = null;
let progressEl = null;
let sentinel = null;
let thumbObserver = null;
let loadObserver = null;
// 视口外标记：只用于让「不可见卡片的骨架微光」暂停重绘（见 zmd-media.css），
// 不改变任何可见状态；卡片进入 600px 预取带即恢复原动画。
let visObserver = null;
let imgIndex = new Map(); // id -> { img, card, frame }
let pendingBatch = new Set();
let unbindScroll = null;

export function initLibrary() {
  content = $('#content');
  scrollEl = $('#scroll');
  progressEl = $('#scroll-progress');
  unbindScroll = bindScrollFx(scrollEl, { progressEl });

  // 内容区宽度变化（窗口缩放 / 侧栏折叠 / 检查器开关）后重算占位尺寸。
  // 必须观察 #content 本身：它在相册隐藏时宽度为 0，切回相册那一刻才会变成真实宽度，
  // 只观察外层滚动容器拿不到这次 0→宽 的变化（占位尺寸会停留在旧宽度上）。
  if (typeof ResizeObserver === 'function' && content) {
    new ResizeObserver(() => scheduleIntrinsicResync()).observe(content);
  }
  window.addEventListener('resize', scheduleIntrinsicResync);

  // 卡片：点击 / 键盘 / 内部按钮
  delegate(content, 'click', '.media-card', (event, card) => {
    const actBtn = event.target.closest('[data-act]');
    if (actBtn) return; // 交给统一动作分发
    handleCardClick(card);
  });

  delegate(content, 'keydown', '.media-card', (event, card) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleCardClick(card);
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      moveFocus(card, event.key === 'ArrowRight' ? 1 : -1);
    }
  });

  delegate(content, 'focusin', '.media-card', (event, card) => {
    const id = Number(card.dataset.id);
    if (Number.isFinite(id)) store.setActive(id);
  });

  // 空状态里的按钮由 shell 的分发处理；这里只处理「清除筛选」的本地快捷
  sentinel = document.createElement('div');
  sentinel.className = 'more-sentinel';
  sentinel.innerHTML = `<span class="line"></span><span>End of Index</span><span class="line"></span>`;

  if (typeof IntersectionObserver === 'function') {
    thumbObserver = new IntersectionObserver(
      (entries) => {
        const ids = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target;
          thumbObserver.unobserve(card);
          const id = Number(card.dataset.id);
          if (Number.isFinite(id)) ids.push(id);
        }
        if (ids.length) queueThumbs(ids);
      },
      { root: scrollEl, rootMargin: '420px 0px' }
    );

    loadObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) store.loadMore();
      },
      { root: scrollEl, rootMargin: '600px 0px' }
    );

    visObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const off = !entry.isIntersecting;
          if (entry.target.classList.contains('is-offscreen') !== off) {
            entry.target.classList.toggle('is-offscreen', off);
          }
        }
      },
      { root: scrollEl, rootMargin: '600px 0px' }
    );
  }
}

function handleCardClick(card) {
  const id = Number(card.dataset.id);
  if (!Number.isFinite(id)) return;
  // 不再有「首点只解锁」分支：仅敏感模式下遮罩本来就是透明的（zmd-media.css），
  // 第一次点击就该直接打开查看器。
  if (state.selectMode) {
    store.toggleSelect(id);
    syncSelection();
    return;
  }
  store.setActive(id);
  openViewer(id);
}

function moveFocus(card, delta) {
  const cards = $$('.media-card', content);
  const index = cards.indexOf(card);
  const next = cards[clamp(index + delta, 0, cards.length - 1)];
  next?.focus();
}

function openViewer(id) {
  window.__galleryOpenViewer?.(id);
}

/* ── 渲染入口 ─────────────────────────────────────────────────── */

export function renderLibrary() {
  if (!content) return;
  const items = state.items;

  if (state.error) {
    content.innerHTML = emptyState({
      code: 'ERR',
      title: '数据读取失败',
      desc: esc(state.error.message || '未知错误'),
      tone: 'error',
      hint: 'CHECK BRIDGE / SESSION',
      actions: `<button class="btn" type="button" data-act="reload">重新加载</button>`,
    });
    hydrateIcons(content);
    return;
  }

  if (state.loading && items.length === 0) {
    content.innerHTML = `<div class="media-surface"><div class="view-grid">${skeletonCards(12)}</div></div>`;
    return;
  }

  if (items.length === 0) {
    content.innerHTML = renderEmpty();
    hydrateIcons(content);
    return;
  }

  const surface = renderSurface(items);
  content.innerHTML = surface;
  hydrateIcons(content);
  imgIndex = new Map();
  $$('.media-card', content).forEach((card) => {
    const img = card.querySelector('img');
    if (img) imgIndex.set(Number(card.dataset.id), { img, card, frame: card.querySelector('.media-frame') });
  });

  if (state.view === 'masonry') layoutMasonry();

  syncCardIntrinsicSize();
  observeCards();
  reveal($$('.media-card', content));
  appendSentinel();
  observeMasonry();
  syncSelection();
}

function renderEmpty() {
  const hasFilter = store.hasFilters();
  if (state.route === 'trash') {
    return emptyState({
      code: 'EMPTY',
      title: '回收站是空的',
      desc: '被移入回收站的资产会出现在这里，图片文件始终保持原样。',
      hint: 'SOFT DELETE / RECOVERABLE',
      actions: `<button class="btn" type="button" data-act="open-library">返回相册</button>`,
    });
  }
  if (hasFilter) {
    const tokens = store.filterTokens();
    return emptyState({
      code: '0',
      title: '没有符合条件的资产',
      desc: `当前筛选：${tokens.map((token) => `${esc(token.label)} ${esc(token.value)}`).join(' / ')}。清理筛选后重试。`,
      hint: 'FILTER YIELD ZERO',
      actions: `<button class="btn is-primary" type="button" data-act="empty-reset">清除筛选</button>`,
    });
  }
  return emptyState({
    code: '∅',
    title: '索引里还没有图片',
    desc: '数据源目录为空，或者尚未扫描。点击右上角「重新扫描」让索引器读取磁盘。',
    hint: 'NO ASSETS INDEXED',
    actions: `<button class="btn is-primary" type="button" data-act="reindex">开始扫描</button>`,
  });
}

function renderSurface(items) {
  if (state.view === 'timeline') return renderTimeline(items);
  if (state.view === 'masonry') return renderMasonry(items);
  return renderGrid(items);
}

function renderGrid(items) {
  return `
    <div class="media-surface">
      <div class="view-grid" data-density="${state.density}" role="list">
        ${items.map((item, i) => cardMarkup(item, i)).join('')}
      </div>
      <div class="more-foot"></div>
    </div>`;
}

function renderMasonry(items) {
  return `
    <div class="media-surface">
      <div class="view-masonry" style="min-height:320px">
        ${items.map((item, i) => cardMarkup(item, i)).join('')}
      </div>
    </div>`;
}

function renderTimeline(items) {
  const groups = new Map();
  for (const item of items) {
    const day = fmtDay(item.created_at);
    if (!groups.has(day.key)) groups.set(day.key, { day, items: [] });
    groups.get(day.key).items.push(item);
  }
  const sections = Array.from(groups.values())
    .map(
      (group) => `
      <section class="tl-group">
        <div class="tl-date">
          <div class="d">${esc(group.day.day)}</div>
          <div class="m">${esc(group.day.month)} · ${esc(group.day.weekday)}</div>
          <div class="n">${group.items.length} 项</div>
          <div class="bar" aria-hidden="true"></div>
        </div>
        <div class="tl-rail">
          <div class="tl-row" role="list">
            ${group.items.map((item, i) => cardMarkup(item, i)).join('')}
          </div>
        </div>
      </section>`
    )
    .join('');
  return `<div class="view-timeline">${sections}</div>`;
}

/* ── 卡片模板 ─────────────────────────────────────────────────── */

function cardMarkup(item, index = 0) {
  const id = Number(item.id);
  const ar = aspectOf(item);
  const sensitive = Boolean(item.nsfw);
  const prompt = String(item.prompt || '').trim();
  const selected = state.selection.has(id);
  const label = prompt ? prompt.slice(0, 70) : `${item.name}`;
  const flags = [
    item.favorite
      ? `<span class="media-flag is-fav" title="已收藏">${icon('star-fill')}</span>`
      : '',
    sensitive ? `<span class="media-flag is-sensitive" title="敏感内容">${icon('lock')}</span>` : '',
    state.route === 'trash'
      ? `<span class="media-flag is-deleted" title="已删除">${icon('trash')}</span>`
      : '',
  ].join('');

  const actions =
    state.route === 'trash'
      ? `<button class="media-act" type="button" data-act="restore-one" data-id="${id}" aria-label="恢复">
           ${icon('restore')}
         </button>`
      : `<button class="media-act" type="button" data-act="fav-one" data-id="${id}" aria-label="${item.favorite ? '取消收藏' : '收藏'}" aria-pressed="${item.favorite}">
           ${icon('star')}
         </button>
         <button class="media-act" type="button" data-act="nsfw-one" data-id="${id}" aria-label="${sensitive ? '标记为 SFW' : '标记为敏感'}">
           ${icon(sensitive ? 'unlock' : 'lock')}
         </button>
         <span class="fill"></span>
         <button class="media-act is-danger" type="button" data-act="delete-one" data-id="${id}" aria-label="移入回收站">
           ${icon('trash')}
         </button>`;

  return `
    <article class="media-card" role="listitem" tabindex="0" style="--i:${Math.min(index, 12)}"
             data-id="${id}" data-ar="${ar.toFixed(4)}" data-nsfw="${sensitive}"
             aria-selected="${selected}" aria-label="${esc(codeOf(id))} ${esc(label).slice(0, 60)}">
      <div class="media-frame" style="--ar:${ar.toFixed(4)}">
        <img alt="" loading="lazy" decoding="async" draggable="false">
        <span class="media-index">${esc(codeOf(id))}</span>
        <div class="media-flags">${flags}</div>
        <div class="media-veil">
          <div class="veil-inner">
            ${icon('lock')}
            <span class="txt">Sensitive</span>
            <span class="sub">${
              state.filters.nsfw === 'hide' ? '在筛选中解锁' : '点击预览'
            }</span>
          </div>
        </div>
        <div class="media-check" aria-hidden="true"></div>
        <div class="media-actions">${actions}</div>
        <p class="media-prompt">${esc(prompt || item.name)}</p>
        <span class="zmd-card-frame" aria-hidden="true"></span>
        <div class="media-meta">
          <span>${esc(sizeLabel(item))}</span>
          <span class="dim">·</span>
          <span class="dim">${esc(fmtBytes(item.size))}</span>
          <span class="fill"></span>
          <span>${esc(fmtTime(item.created_at).slice(0, 5))}</span>
        </div>
      </div>
    </article>`;
}

/* ── 视口外跳渲染的占位尺寸 & 入场动画只播一次 ─────────────────── */

/** 给 grid / 时间线的卡片写入真实占位尺寸（--ci），供 content-visibility 跳过视口外渲染。
 *  尺寸必须与真实渲染一致，否则容器高度与滚动条长度会变（实测未写真实尺寸时
 *  时间线 8459→10563）。瀑布流不写：它用 offsetHeight 手算位置，占位尺寸会让测量失真。 */
let intrinsicRaf = 0;
export function syncCardIntrinsicSize() {
  if (state.view === 'masonry' || !content) return;
  const cards = $$('.media-card', content).filter((card) => !card.hidden);
  if (!cards.length) return;
  const first = cards.find((card) => card.getClientRects().length > 0);
  if (!first) return;

  const width = Math.round(first.getBoundingClientRect().width);
  if (width < 40) return;
  const cs = getComputedStyle(first);
  const borderX = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
  const borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
  // 卡片总高 = floor(卡宽 / 宽高比)（实测：194/0.6842→283、194/0.75→258，与真实 offsetHeight 一致）；
  // contain-intrinsic-size 描述的是**内容盒**，所以再减掉上下边框。
  for (const card of cards) {
    const ar = Number(card.dataset.ar) || 0.75;
    const contentH = Math.floor(width / ar) - borderY;
    card.style.setProperty('--ci', `${width - borderX}px ${contentH}px`);
  }
}

function scheduleIntrinsicResync() {
  if (intrinsicRaf) return;
  intrinsicRaf = requestAnimationFrame(() => {
    intrinsicRaf = 0;
    syncCardIntrinsicSize();
  });
}

/* 入场动画只播一次：结束后打标记，之后隐藏→显示不再重放（见 zmd-media.css）。*/
document.addEventListener(
  'animationend',
  (event) => {
    const card = event.target instanceof Element ? event.target.closest('.media-card') : null;
    if (card && event.animationName === 'zmd-layer-in') card.dataset.animDone = '1';
  },
  true
);

/* ── 缩略图按需加载 ───────────────────────────────────────────── */

function observeCards() {
  const cards = $$('.media-card', content);
  if (!thumbObserver) {
    queueThumbs(cards.map((card) => Number(card.dataset.id)));
  } else {
    cards.forEach((card) => thumbObserver.observe(card));
  }
  if (visObserver) {
    // 先断开再重观察：整表重绘后旧节点已脱离 DOM，继续挂着会让 IO 长期持有它们。
    // 重新观察的初始回调会在下一帧把所有在带内的卡片标记回来，暂停状态不会残留。
    visObserver.disconnect();
    cards.forEach((card) => visObserver.observe(card));
  }
}

/* 缩略图拿不到时：非敏感图直接不占位（隐藏卡片），
   敏感图保留占位卡——它的解锁遮罩与标记操作还需要一个可点的框。 */
function markThumbFailed(entry, hint) {
  entry.frame.dataset.failed = '1';
  if (hint) entry.img.alt = hint;
  if (entry.card.dataset.nsfw !== 'true') {
    entry.card.hidden = true;
    // 瀑布是 position:absolute + 手算 --my：卡片出流后不重算就会留下整卡高度的空洞
    scheduleMasonryRelayout();
  }
}

/** 失败卡出流后的重排：用 rAF 合并，一次渲染里多张同时失败也只重排一次 */
let masonryRelayoutRaf = 0;
function scheduleMasonryRelayout() {
  if (state.view !== 'masonry' || masonryRelayoutRaf) return;
  masonryRelayoutRaf = requestAnimationFrame(() => {
    masonryRelayoutRaf = 0;
    layoutMasonry();
  });
}

function skipThumb(id) {
  const entry = imgIndex.get(id);
  if (!entry) return true;
  if (entry.img.src && entry.frame.classList.contains('is-loaded')) return true;
  if (entry.frame.dataset.failed === '1') return true;
  return false;
}

function queueThumbs(ids) {
  const wanted = ids.filter((id) => {
    if (skipThumb(id)) return false;
    if (pendingBatch.has(id)) return false;
    const entry = imgIndex.get(id);
    if (entry && entry.card.dataset.nsfw === 'true' && state.filters.nsfw === 'hide') return false;
    pendingBatch.add(id);
    return true;
  });
  if (wanted.length === 0) return;

  loadThumbs(wanted)
    .then((map) => {
      for (const [id, src] of map) {
        pendingBatch.delete(id);
        const entry = imgIndex.get(id);
        if (!entry) continue;
        if (!src) {
          markThumbFailed(entry, '缩略图不可用');
          continue;
        }
        if (entry.img.src === src) continue;
        entry.img.addEventListener(
          'load',
          () => {
            entry.frame.classList.add('is-loaded');
            entry.card.classList.add('is-loaded');
          },
          { once: true }
        );
        entry.img.addEventListener(
          'error',
          () => {
            markThumbFailed(entry, thumbError(id));
          },
          { once: true }
        );
        entry.img.src = src;
      }
    })
    .catch(() => {
      wanted.forEach((id) => pendingBatch.delete(id));
    });
}

/* ── 选择状态 ─────────────────────────────────────────────────── */

export function syncSelection() {
  if (!content) return;
  $$('.media-card', content).forEach((card) => {
    const id = Number(card.dataset.id);
    card.setAttribute('aria-selected', String(state.selection.has(id)));
  });
}

/* ── 瀑布流布局 ───────────────────────────────────────────────── */

let masonryObserver = null;

function layoutMasonry(retry = 0) {
  const wrap = content?.querySelector('.view-masonry');
  if (!wrap) return;
  const width = wrap.getBoundingClientRect().width;
  if (width < 40) {
    // 视图刚切换时容器可能还没完成布局，等下一帧再量，避免把卡片全叠在原点
    if (retry < 4) requestAnimationFrame(() => layoutMasonry(retry + 1));
    return;
  }
  const cards = Array.from(wrap.querySelectorAll('.media-card')).filter((card) => !card.hidden);
  if (cards.length === 0) return;

  const gap = 10;
  const target = state.density === 'compact' ? 140 : state.density === 'roomy' ? 250 : 196;
  const cols = clamp(Math.floor((width + gap) / (target + gap)), 2, 6);
  const colW = (width - gap * (cols - 1)) / cols;

  // 一遍：设定宽度
  cards.forEach((card) => {
    card.style.setProperty('--mw', `${colW}px`);
  });
  // 二遍：读高度（此时卡片已按宽度布局）
  const heights = new Array(cols).fill(0);
  const positions = [];
  cards.forEach((card) => {
    const h = card.offsetHeight || 0;
    let col = 0;
    for (let i = 1; i < cols; i += 1) {
      if (heights[i] < heights[col] - 0.5) col = i;
    }
    const x = col * (colW + gap);
    const y = heights[col];
    positions.push({ x, y });
    heights[col] = y + h + gap;
  });
  // 三遍：写位置
  cards.forEach((card, index) => {
    const pos = positions[index];
    card.style.setProperty('--mx', `${pos.x.toFixed(1)}px`);
    card.style.setProperty('--my', `${pos.y.toFixed(1)}px`);
  });
  wrap.style.height = `${Math.max(0, Math.max(...heights) - gap).toFixed(1)}px`;
}

/** 宽度变化时重排（窗口缩放 / 检查器开关都会改内容宽度） */
function observeMasonry() {
  if (typeof ResizeObserver !== 'function' || !content) return;
  const wrap = content.querySelector('.view-masonry');
  if (!wrap) {
    masonryObserver?.disconnect();
    masonryObserver = null;
    return;
  }
  if (masonryObserver) masonryObserver.disconnect();
  let lastWidth = wrap.getBoundingClientRect().width;
  masonryObserver = new ResizeObserver(() => {
    const next = wrap.getBoundingClientRect().width;
    if (Math.abs(next - lastWidth) < 1) return;
    lastWidth = next;
    layoutMasonry();
  });
  masonryObserver.observe(wrap);
}

export function relayout() {
  if (state.view === 'masonry') layoutMasonry();
}
/* ── 无限滚动 ─────────────────────────────────────────────────── */

function appendSentinel() {
  if (!sentinel) return;
  content.append(sentinel);
  if (loadObserver) {
    loadObserver.disconnect();
    if (state.cursor) loadObserver.observe(sentinel);
    sentinel.innerHTML = state.cursor
      ? `<span class="spinner" aria-hidden="true"></span><span>Loading next block</span>`
      : `<span class="line"></span><span>End of Index · ${fmtCount(state.filtered)} assets</span><span class="line"></span>`;
  }
}

/* ── 局部更新 API（供 app.js 在 item 事件时调用） ─────────────── */

/**
 * 本地删除 / 恢复成功后重绘列表。
 * store 只发 `items` 事件、没有渲染层消费者（app.js 的订阅表没有该分支），
 * 所以由「确实改动了列表」的调用方（shell.js / viewer.js 的成功回调）显式触发。
 */
export function refreshAfterMutation() {
  renderLibrary();
}

export function patchCard(id, patch) {
  const entry = imgIndex.get(id);
  if (!entry) return;
  const { card } = entry;
  if ('favorite' in patch) {
    const flagHost = card.querySelector('.media-flags');
    const existing = flagHost.querySelector('.is-fav');
    const button = card.querySelector('[data-act="fav-one"]');
    if (patch.favorite && !existing) {
      flagHost.insertAdjacentHTML('afterbegin', `<span class="media-flag is-fav" title="已收藏">${icon('star-fill')}</span>`);
    } else if (!patch.favorite && existing) {
      existing.remove();
    }
    button?.setAttribute('aria-pressed', String(Boolean(patch.favorite)));
    button?.setAttribute('aria-label', patch.favorite ? '取消收藏' : '收藏');
  }
  if ('nsfw' in patch) {
    card.dataset.nsfw = String(Boolean(patch.nsfw));
    const flagHost = card.querySelector('.media-flags');
    const existing = flagHost.querySelector('.is-sensitive');
    if (patch.nsfw && !existing) {
      flagHost.insertAdjacentHTML('beforeend', `<span class="media-flag is-sensitive" title="敏感内容">${icon('lock')}</span>`);
    } else if (!patch.nsfw && existing) {
      existing.remove();
    }
    const nsfwBtn = card.querySelector('[data-act="nsfw-one"]');
    if (nsfwBtn) {
      nsfwBtn.innerHTML = icon(patch.nsfw ? 'unlock' : 'lock');
      nsfwBtn.setAttribute('aria-label', patch.nsfw ? '标记为 SFW' : '标记为敏感');
    }
    if (!patch.nsfw) queueThumbs([id]);
  }
}

export function scrollToCard(id) {
  const entry = imgIndex.get(id);
  if (entry) scrollIntoView(scrollEl, entry.card);
}

/* ── 追加渲染（无限滚动专用，避免整表重绘丢状态） ─────────────── */

export function appendCards(items) {
  if (!content || !items || items.length === 0) return;
  if (state.view === 'timeline') {
    const top = scrollEl.scrollTop;
    renderLibrary();
    scrollEl.scrollTop = top;
    return;
  }
  const grid = content.querySelector('.view-grid, .view-masonry');
  if (!grid) {
    renderLibrary();
    return;
  }
  grid.insertAdjacentHTML('beforeend', items.map((item, i) => cardMarkup(item, i)).join(''));
  const cards = $$('.media-card', grid);
  const fresh = cards.slice(-items.length);
  fresh.forEach((card) => {
    const img = card.querySelector('img');
    if (img) {
      imgIndex.set(Number(card.dataset.id), { img, card, frame: card.querySelector('.media-frame') });
    }
  });
  if (state.view === 'masonry') layoutMasonry();
  observeCards();
  reveal(fresh);
  // 新追加的卡片也要写占位尺寸（否则 content-visibility 会按默认 196×283 占位）
  scheduleIntrinsicResync();
  appendSentinel();
  observeMasonry();
  syncSelection();
}

export function refreshMetaLabels() {
  // 数据条里的数字随本地操作变化时，不需重绘整个列表（徽章/计数在 shell 层）
}
