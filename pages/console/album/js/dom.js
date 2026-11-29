/* dom.js — 查询、模板、格式化、节流。无依赖，全部纯函数。 */

// 图标统一从这里取，页面模块无需分别 import 两个模块
export { icon, iconEl, hydrateIcons, ICON_NAMES } from './icons.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/** 转义插值：所有进入 innerHTML 的用户数据必须过这里。 */
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 建元素：h('div', { class: 'x', onclick: fn }, child1, child2) */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key === 'html') el.innerHTML = value;
      else if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** 把 HTML 字符串解析为单个节点（多处使用可复用 DocumentFragment）。 */
export function fromHTML(markup) {
  const tpl = document.createElement('template');
  tpl.innerHTML = markup.trim();
  return tpl.content;
}

export function frag(markup) {
  return fromHTML(markup).cloneNode(true);
}

/** 事件委托：在 root 上监听，匹配 selector 时触发。 */
export function delegate(root, type, selector, handler) {
  root.addEventListener(type, (event) => {
    const target = event.target.closest(selector);
    if (!target || !root.contains(target)) return;
    handler(event, target);
  });
}

export function debounce(fn, ms = 180) {
  let timer = 0;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function rafThrottle(fn) {
  let queued = false;
  let lastArgs = null;
  return (...args) => {
    lastArgs = args;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn(...lastArgs);
    });
  };
}

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 格式化 ────────────────────────────────────────────────────── */

export function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

export function fmtCount(n) {
  const v = Number(n) || 0;
  if (v >= 100000) return `${(v / 1000).toFixed(0)}K`;
  if (v >= 10000) return `${(v / 1000).toFixed(1)}K`;
  return String(v);
}

const pad2 = (n) => String(n).padStart(2, '0');

export function toDate(ts) {
  if (ts === null || ts === undefined) return null;
  const num = Number(ts);
  if (!Number.isFinite(num)) return null;
  // 兼容秒 / 毫秒 / 纳秒
  let ms = num;
  if (num > 1e17) ms = num / 1e6;
  else if (num > 1e12) ms = num;
  else if (num > 1e9) ms = num * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function fmtTime(ts) {
  const d = toDate(ts);
  if (!d) return '—';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fmtDate(ts) {
  const d = toDate(ts);
  if (!d) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function fmtDay(ts) {
  const d = toDate(ts);
  if (!d) return { day: '——', month: 'UNKNOWN', key: 'unknown' };
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  return {
    day: pad2(d.getDate()),
    month: `${d.getFullYear()} / ${pad2(d.getMonth() + 1)}`,
    weekday: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][d.getDay()],
    key: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    isToday: sameDay,
  };
}

export function fmtDim(w, h) {
  if (!w || !h) return '尺寸未知';
  return `${w} × ${h}`;
}

export function aspectOf(item) {
  const w = Number(item?.width);
  const h = Number(item?.height);
  if (!w || !h) return 3 / 4;
  return Math.max(0.28, Math.min(3.4, w / h));
}

/** 把模型名压缩成可读的短代号：nai-diffusion-4-5-full → V4.5 Full */
export function shortModel(model) {
  const raw = String(model || '').trim();
  if (!raw) return '—';
  const m = raw.match(/diffusion[-_ ]?(\d+)[-_ .]?(\d+)?/i);
  if (m) {
    const ver = m[2] ? `${m[1]}.${m[2]}` : m[1];
    const full = /full/i.test(raw) ? ' Full' : '';
    return `V${ver}${full}`;
  }
  if (raw.length > 22) return `${raw.slice(0, 20)}…`;
  return raw;
}

export function adaptLabel(adapter) {
  return adapter === 'nai' ? 'NAI' : 'DIR';
}

export function sizeLabel(item) {
  const w = Number(item?.width);
  const h = Number(item?.height);
  return w && h ? `${w}×${h}` : '—';
}

/** 生成 8 位稳定序号：id 不足补零 */
export function codeOf(id) {
  return `#${String(id).padStart(4, '0')}`;
}
