/* pages/palette.js — 命令面板（⌘K）：导航 / 筛选 / 操作 / 资产搜索。 */

import { $, esc, icon } from '../dom.js';
import * as store from '../store.js';
import { state } from '../store.js';
import { api } from '../api.js';
import { runTransition } from '../motion.js';

let mask = null;
let input = null;
let list = null;
let open = false;
let items = [];
let activeIndex = 0;
let searchTimer = 0;
let searchResults = [];
let searching = false;

const COMMANDS = [
  { key: 'go-library', group: '导航', label: '全部资产', hint: 'G L', icon: 'grid', run: () => navigate('library') },
  { key: 'go-sources', group: '导航', label: '数据源', hint: 'G S', icon: 'layers', run: () => navigate('sources') },
  { key: 'go-trash', group: '导航', label: '回收站', hint: 'G T', icon: 'trash', run: () => navigate('trash') },
  { key: 'fav', group: '筛选', label: '只看收藏', icon: 'star', run: () => applyFilter('favorite', true) },
  { key: 'recent', group: '筛选', label: '最近 7 天', icon: 'clock', run: () => applyFilter('days', 7) },
  { key: 'model45', group: '筛选', label: '模型 V4.5', icon: 'filter', run: () => applyFilter('model', '4-5') },
  { key: 'portrait', group: '筛选', label: '只看竖图', icon: 'image', run: () => applyFilter('orient', 'portrait') },
  { key: 'show-nsfw', group: '筛选', label: '显示敏感内容', icon: 'eye', run: () => applyFilter('nsfw', 'show') },
  { key: 'hide-nsfw', group: '筛选', label: '隐藏敏感内容', icon: 'eye-off', run: () => applyFilter('nsfw', 'hide') },
  { key: 'reindex', group: '操作', label: '重新扫描索引', hint: '⌘R', icon: 'scan', run: () => store.triggerReindex() },
  { key: 'view-grid', group: '视图', label: '切到网格视图', icon: 'grid', run: () => runTransition(() => store.setView('grid'), { variant: 'view' }) },
  { key: 'view-masonry', group: '视图', label: '切到瀑布视图', icon: 'masonry', run: () => runTransition(() => store.setView('masonry'), { variant: 'view' }) },
  { key: 'view-timeline', group: '视图', label: '切到时间线视图', icon: 'timeline', run: () => runTransition(() => store.setView('timeline'), { variant: 'view' }) },
  { key: 'select', group: '操作', label: '批量选择模式', icon: 'check-square', run: () => store.setSelectMode(true) },
  { key: 'panel', group: '操作', label: '开关属性面板', hint: '⌘I', icon: 'panel', run: () => window.__galleryToggleInspector?.() },
  { key: 'sidebar', group: '操作', label: '折叠 / 展开侧栏', hint: '⌘\\', icon: 'sidebar', run: () => window.__galleryToggleSidebar?.() },
];

function navigate(route) {
  window.__galleryNavigate?.(route);
}

function applyFilter(key, value) {
  if (state.route !== 'library') navigate('library');
  store.setFilter(key, value);
}

export function initPalette() {
  mask = document.createElement('div');
  mask.className = 'palette-mask';
  mask.innerHTML = `
    <div class="palette" role="dialog" aria-modal="true" aria-label="命令面板">
      <div class="palette-search">
        ${icon('search')}
        <input id="palette-input" type="text" autocomplete="off" spellcheck="false"
               placeholder="输入命令或搜索资产…" aria-label="命令或搜索">
        <span class="esc">ESC</span>
      </div>
      <div class="palette-list" id="palette-list" role="listbox" aria-label="命令列表"></div>
      <div class="palette-foot">
        <span>↑↓ 选择</span><span>ENTER 执行</span><span>ESC 关闭</span>
        <span style="margin-left:auto" id="palette-count"></span>
      </div>
    </div>
  `;
  document.body.append(mask);
  input = $('#palette-input');
  list = $('#palette-list');

  mask.addEventListener('mousedown', (event) => {
    if (event.target === mask) closePalette();
  });
  input.addEventListener('input', () => {
    activeIndex = 0;
    scheduleSearch();
    renderList();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runActive();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closePalette();
    }
  });
  list.addEventListener('click', (event) => {
    const row = event.target.closest('[data-index]');
    if (!row) return;
    activeIndex = Number(row.dataset.index);
    runActive();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      closePalette();
    }
  });
}

export function openPalette() {
  if (!mask) initPalette();
  open = true;
  mask.classList.add('is-open');
  input.value = '';
  searchResults = [];
  activeIndex = 0;
  renderList();
  setTimeout(() => input.focus({ preventScroll: true }), 30);
}

export function closePalette() {
  if (!mask) return;
  open = false;
  mask.classList.remove('is-open');
  searchTimer && clearTimeout(searchTimer);
}

function renderList() {
  const query = input.value.trim();
  const commands = COMMANDS.filter((command) => {
    if (!query) return true;
    return (
      command.label.includes(query) ||
      command.group.includes(query) ||
      command.key.includes(query.toLowerCase())
    );
  });

  const blocks = [];
  const entries = [];
  let index = 0;

  const pushGroup = (groupLabel, source, kind) => {
    if (source.length === 0) return;
    blocks.push(`<div class="palette-group">${esc(groupLabel)}</div>`);
    for (const entry of source) {
      const idx = index++;
      const selected = idx === activeIndex;
      entries.push(kind === 'command' ? { kind: 'command', command: entry } : { kind: 'asset', row: entry });
      const label =
        kind === 'command'
          ? entry.label
          : String(entry.prompt || entry.name || '').slice(0, 54);
      const sub =
        kind === 'command'
          ? entry.hint || ''
          : `${entry.width && entry.height ? `${entry.width}×${entry.height}` : ''} · #${entry.id}`;
      blocks.push(`
        <div class="palette-item" role="option" data-index="${idx}" aria-selected="${selected}">
          ${icon(kind === 'command' ? entry.icon || 'chevron-right' : 'image')}
          <span>${esc(label)}</span>
          <span class="sub">${esc(sub)}</span>
        </div>`);
    }
  };

  for (const group of ['导航', '筛选', '视图', '操作']) {
    pushGroup(group, commands.filter((command) => command.group === group), 'command');
  }
  pushGroup('资产匹配', searchResults, 'asset');

  if (query && commands.length === 0 && searchResults.length === 0) {
    blocks.push(`<div class="palette-group">无结果</div>
      <div class="palette-item" style="cursor:default">${icon('alert')}<span>没有匹配的命令或资产</span></div>`);
  }

  items = entries;
  if (activeIndex >= items.length) activeIndex = Math.max(0, items.length - 1);
  list.innerHTML = blocks.join('');
  const countEl = $('#palette-count');
  if (countEl) countEl.textContent = `${items.length} 项`;
  const selectedEl = list.querySelector('[aria-selected="true"]');
  selectedEl?.scrollIntoView({ block: 'nearest' });
}

function move(delta) {
  if (items.length === 0) return;
  activeIndex = (activeIndex + delta + items.length) % items.length;
  renderList();
}

function runActive() {
  const entry = items[activeIndex];
  if (!entry) return;
  if (entry.kind === 'command') {
    closePalette();
    entry.command.run();
    return;
  }
  if (entry.kind === 'asset') {
    closePalette();
    window.__galleryOpenViewer?.(entry.row.id);
  }
}

function scheduleSearch() {
  clearTimeout(searchTimer);
  const query = input.value.trim();
  searchResults = [];
  if (query.length < 2) {
    renderList();
    return;
  }
  searchTimer = setTimeout(async () => {
    if (!open) return;
    searching = true;
    try {
      const data = await api.list({
        q: query,
        limit: 6,
        nsfw: state.filters.nsfw,
        sort: 'newest',
      });
      searchResults = Array.isArray(data.items) ? data.items : [];
    } catch {
      searchResults = [];
    } finally {
      searching = false;
      if (open) renderList();
    }
  }, 220);
}
