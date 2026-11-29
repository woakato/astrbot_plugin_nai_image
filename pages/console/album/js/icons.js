/* icons.js — 内联 SVG 图标（24×24，1.5 描边，currentColor）。
 * 不用外部 sprite：插件页面在 sandbox iframe 里，外部引用会多一层路径不确定性。
 */

const P = {
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx=".5"/><rect x="13.5" y="3.5" width="7" height="7" rx=".5"/><rect x="3.5" y="13.5" width="7" height="7" rx=".5"/><rect x="13.5" y="13.5" width="7" height="7" rx=".5"/>',
  masonry: '<rect x="3.5" y="3.5" width="7" height="10" rx=".5"/><rect x="13.5" y="3.5" width="7" height="6" rx=".5"/><rect x="3.5" y="16.5" width="7" height="4" rx=".5"/><rect x="13.5" y="12.5" width="7" height="8" rx=".5"/>',
  timeline: '<path d="M3.5 5.5h17M3.5 12h11M3.5 18.5h17"/><circle cx="18.5" cy="12" r="1.6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5"/>',
  close: '<path d="M5.5 5.5l13 13M18.5 5.5l-13 13"/>',
  'chevron-left': '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  'chevron-right': '<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
  'chevron-down': '<path d="M5.5 9.5 12 16l6.5-6.5"/>',
  'chevron-up': '<path d="M5.5 14.5 12 8l6.5 6.5"/>',
  'arrow-right': '<path d="M4 12h15M13.5 6.5 19.5 12l-6 5.5"/>',
  'arrow-up-right': '<path d="M7 17 17 7M8.5 7H17v8.5"/>',
  star: '<path d="M12 4.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 9.9l5.4-.8z"/>',
  'star-fill': '<path d="M12 4.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 9.9l5.4-.8z" fill="currentColor" stroke="none"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.8a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8V7M6.5 7l.9 12.2a1 1 0 0 0 1 .8h7.2a1 1 0 0 0 1-.8L18.5 7"/><path d="M10 11v5.5M14 11v5.5"/>',
  restore: '<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5"/><path d="M4 4.5V9h4.5"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="9.5" rx="1"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
  unlock: '<rect x="4.5" y="10.5" width="15" height="9.5" rx="1"/><path d="M8 10.5V7.8a4 4 0 0 1 7.4-2"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 0 1-12.9 5.2M4.5 12a7.5 7.5 0 0 1 12.9-5.2"/><path d="M17.5 2.8v4.3h-4.3M6.5 21.2v-4.3h4.3"/>',
  folder: '<path d="M3.5 7.5a1 1 0 0 1 1-1h4.2l1.7 2h9.1a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z"/>',
  layers: '<path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8z"/><path d="m3.5 12.5 8.5 4.5 8.5-4.5"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  command: '<path d="M9 6.5a2.5 2.5 0 1 0-2.5 2.5H15a2.5 2.5 0 1 0-2.5-2.5v11a2.5 2.5 0 1 0 2.5-2.5H6.5A2.5 2.5 0 1 0 9 17.5z"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2M12 18.5v2M4.9 7.8l1.7 1M17.4 15.2l1.7 1M4.9 16.2l1.7-1M17.4 8.8l1.7-1"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 6.5"/>',
  alert: '<path d="M12 4.5 21 19.5H3z"/><path d="M12 10v4.2M12 17.2v.3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8v.3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="1"/><path d="M15 6.5V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h1.5"/>',
  eye: '<path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M4 4l16 16"/><path d="M9.6 9.7A3 3 0 0 0 14.3 14.4"/><path d="M6.3 6.6C4 8.2 2.5 12 2.5 12S6 18.2 12 18.2c1.7 0 3.2-.4 4.5-1M17.7 15.4c2.3-1.6 3.8-3.4 3.8-3.4S18 5.8 12 5.8c-.9 0-1.7.1-2.5.4"/>',
  more: '<circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="1"/><circle cx="9" cy="10" r="1.8"/><path d="m4.5 17.5 4.6-4.6 3.4 3.4 3-3 3.9 3.9"/>',
  external: '<path d="M13.5 4.5H19.5V10.5"/><path d="M19.5 4.5 11 13"/><path d="M18.5 14v5a1 1 0 0 1-1 1h-12a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1h5"/>',
  download: '<path d="M12 3.5v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4.5 17.5v2a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="1"/><path d="M9 4.5v15"/>',
  panel: '<rect x="3.5" y="4.5" width="17" height="15" rx="1"/><path d="M15 4.5v15"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="1.2"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7.5 14h9"/>',
  filter: '<path d="M3.5 5.5h17l-6.5 7.4V20l-4-2.2v-4.9z"/>',
  crosshair: '<circle cx="12" cy="12" r="7.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
  'dot-grid': '<circle cx="6" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="18" cy="6" r="1" fill="currentColor" stroke="none"/><circle cx="6" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="6" cy="18" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="18" r="1" fill="currentColor" stroke="none"/><circle cx="18" cy="18" r="1" fill="currentColor" stroke="none"/>',
  'check-square': '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="m8.5 12.5 2.6 2.6 4.6-5.2"/>',
  square: '<rect x="4" y="4" width="16" height="16" rx="1"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  calendar: '<rect x="3.5" y="5.5" width="17" height="15" rx="1"/><path d="M3.5 10h17M8 3.5v4M16 3.5v4"/>',
  'rotate-ccw': '<path d="M3.5 5.5v5h5"/><path d="M4.6 13.6A8 8 0 1 0 12 4a8 8 0 0 0-6.7 3.7"/>',
  'zoom-in': '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5M10.5 7.5v6M7.5 10.5h6"/>',
  'zoom-out': '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5M7.5 10.5h6"/>',
  scan: '<path d="M4 8V5.4a1.4 1.4 0 0 1 1.4-1.4H8M16 4h2.6A1.4 1.4 0 0 1 20 5.4V8M20 16v2.6a1.4 1.4 0 0 1-1.4 1.4H16M8 20H5.4A1.4 1.4 0 0 1 4 18.6V16"/><path d="M8 12h8"/>',
  hash: '<path d="M9.5 4 7 20M17 4l-2.5 16M4.5 9h15M3.5 15h15"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.4M12 19v2.4M2.6 12H5M19 12h2.4M5.4 5.4 7 7M17 17l1.6 1.6M18.6 5.4 17 7M7 17l-1.6 1.6"/>',
  moon: '<path d="M20 14.4A8.2 8.2 0 0 1 9.6 4a8.5 8.5 0 1 0 10.4 10.4z"/>',
  auto: '<rect x="2.8" y="4.2" width="18.4" height="12.4" rx="1"/><path d="M8.5 20.4h7M12 16.6v3.8"/><path d="M12 4.2v12.4" opacity=".45"/>',
  'arrow-left': '<path d="M20 12H5M10.5 6.5 4.5 12l6 5.5"/>',
  'external-link': '<path d="M14 4.5h5.5V10"/><path d="M19.5 4.5 11.5 12.5"/><path d="M18 13.5v5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1v-11.5a1 1 0 0 1 1-1h5"/>',
  'maximize': '<path d="M8.5 3.5h-4a1 1 0 0 0-1 1v4M15.5 3.5h4a1 1 0 0 1 1 1v4M20.5 15.5v4a1 1 0 0 1-1 1h-4M3.5 15.5v4a1 1 0 0 0 1 1h4"/>',
  'minimize': '<path d="M3.5 8.5h4a1 1 0 0 0 1-1v-4M20.5 8.5h-4a1 1 0 0 1-1-1v-4M20.5 15.5h-4a1 1 0 0 0-1 1v4M3.5 15.5h4a1 1 0 0 1 1 1v4"/>',
};

export const ICON_NAMES = Object.keys(P);

/** 返回 SVG 字符串（用于 innerHTML）；名称未知时返回空串。 */
export function icon(name, cls = 'ico') {
  const body = P[name];
  if (!body) return '';
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

/** 返回 SVG 元素（用于 DOM 构建）。 */
export function iconEl(name, cls = 'ico') {
  const tpl = document.createElement('template');
  tpl.innerHTML = icon(name, cls);
  return tpl.content.firstElementChild || document.createElement('span');
}

/** 把页面里的 <span class="ico-slot" data-icon="x"> 就地替换成 SVG。
 * 放在 icons.js 是因为它只做图标替换、不依赖其它模块。 */
export function hydrateIcons(root = document) {
  root.querySelectorAll('.ico-slot[data-icon]').forEach((slot) => {
    const markup = icon(slot.dataset.icon);
    if (!markup) return;
    slot.outerHTML = markup;
  });
}
