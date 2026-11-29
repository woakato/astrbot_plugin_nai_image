/* ui.js — 浮层与通用片段：Toast / 弹窗 / 抽屉 / 弹出菜单 / 空状态。
 * 所有浮层都进统一栈：Esc 只关最上层，关闭后焦点回到触发元素。
 */

import { $, esc, icon } from './dom.js';

const stack = [];
let toastLayer = null;
let uidSeed = 0;

const nextId = (prefix) => `${prefix}-${++uidSeed}`;

function ensureToastLayer() {
  if (toastLayer) return toastLayer;
  toastLayer = document.createElement('div');
  toastLayer.className = 'toast-layer';
  toastLayer.id = 'toast-layer';
  toastLayer.setAttribute('aria-live', 'polite');
  toastLayer.setAttribute('aria-atomic', 'false');
  document.body.append(toastLayer);
  return toastLayer;
}

function rememberFocus() {
  const active = document.activeElement;
  return active instanceof HTMLElement ? active : null;
}

function restoreFocus(el) {
  if (el && document.contains(el)) {
    try {
      el.focus({ preventScroll: true });
    } catch {
      /* 元素可能已不可聚焦 */
    }
  }
}

function trapFocus(event, container) {
  if (event.key !== 'Tab') return;
  const nodes = Array.from(
    container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (nodes.length === 0) return;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  }
}

document.addEventListener('keydown', (event) => {
  const top = stack[stack.length - 1];
  if (!top) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    top.close('escape');
    return;
  }
  if (top.trap !== false) trapFocus(event, top.el);
});

/* ── Toast ───────────────────────────────────────────────────── */

const TOAST_ICON = { ok: 'check', err: 'alert', warn: 'alert', info: 'info' };

export function toast(message, { tone = 'info', title = '', duration = 3600 } = {}) {
  const layer = ensureToastLayer();
  const node = document.createElement('div');
  node.className = 'toast';
  node.dataset.tone = tone;
  node.setAttribute('role', tone === 'err' ? 'alert' : 'status');
  node.innerHTML = `
    ${icon(TOAST_ICON[tone] || 'info')}
    <div class="body">
      ${title ? `<b>${esc(title)}</b>` : ''}
      <span>${esc(message)}</span>
    </div>
    <button class="close" type="button" aria-label="关闭提示">${icon('close')}</button>
    <i class="life" style="--life:${duration}ms"></i>
  `;
  const close = () => {
    if (!node.isConnected) return;
    node.classList.remove('is-in');
    setTimeout(() => node.remove(), 220);
  };
  node.querySelector('.close').addEventListener('click', close);
  layer.append(node);
  while (layer.children.length > 4) layer.firstElementChild.remove();
  requestAnimationFrame(() => node.classList.add('is-in'));
  const timer = setTimeout(close, duration);
  node.addEventListener('pointerenter', () => clearTimeout(timer), { once: true });
  return close;
}

/* ── 弹窗 ───────────────────────────────────────────────────── */

export function modal({
  title,
  sub = '',
  body = '',
  footer = '',
  width = '',
  onMount = null,
  footerNode = null,
  bodyNode = null,
} = {}) {
  const titleId = nextId('dialog-title');
  const mask = document.createElement('div');
  mask.className = 'modal-mask';
  mask.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="${titleId}" ${width ? `style="width:${width}"` : ''}>
      <div class="modal-head">
        <div class="titles">
          <h2 id="${titleId}">${esc(title || '')}</h2>
          ${sub ? `<div class="sub">${esc(sub)}</div>` : ''}
        </div>
        <button class="btn is-icon is-quiet is-sm" type="button" data-close aria-label="关闭">${icon('close')}</button>
      </div>
      <div class="modal-body"></div>
      <div class="modal-foot"></div>
    </div>
  `;
  const bodyEl = mask.querySelector('.modal-body');
  if (bodyNode) bodyEl.append(bodyNode);
  else bodyEl.innerHTML = body;
  const footEl = mask.querySelector('.modal-foot');
  if (footerNode) footEl.append(footerNode);
  else footEl.innerHTML = footer;

  const previous = rememberFocus();
  document.body.append(mask);

  const close = (reason = 'dismiss') => {
    const index = stack.findIndex((item) => item.el === mask);
    if (index !== -1) stack.splice(index, 1);
    mask.classList.remove('is-open');
    setTimeout(() => {
      mask.remove();
      if (reason !== 'chain') restoreFocus(previous);
    }, 200);
  };

  const record = { el: mask, close, trap: true };
  stack.push(record);
  requestAnimationFrame(() => {
    mask.classList.add('is-open');
    const focusable = mask.querySelector(
      '[autofocus], button:not([disabled]), input:not([disabled])'
    );
    focusable?.focus({ preventScroll: true });
  });

  mask.addEventListener('mousedown', (event) => {
    if (event.target === mask) close();
  });
  mask.querySelector('[data-close]')?.addEventListener('click', () => close());

  if (onMount) onMount({ mask, body: bodyEl, footer: footEl, close });
  return { el: mask, close, body: bodyEl, footer: footEl };
}

export function confirmDialog({
  title = '确认操作',
  sub = '',
  body = '',
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  onConfirm = null,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const footer = document.createElement('div');
    footer.style.display = 'contents';
    footer.innerHTML = `
      <button class="btn" type="button" data-cancel>${esc(cancelLabel)}</button>
      <button class="btn ${danger ? 'is-danger' : 'is-primary'}" type="button" data-confirm>${esc(confirmLabel)}</button>
    `;
    const dialog = modal({ title, sub, body, footerNode: footer });
    footer.querySelector('[data-cancel]').addEventListener('click', () => {
      finish(false);
      dialog.close();
    });
    footer.querySelector('[data-confirm]').addEventListener('click', async () => {
      const button = footer.querySelector('[data-confirm]');
      button.setAttribute('aria-disabled', 'true');
      button.disabled = true;
      try {
        const result = onConfirm ? await onConfirm() : true;
        if (result === false) {
          button.disabled = false;
          button.removeAttribute('aria-disabled');
          return;
        }
        finish(true);
        dialog.close();
      } catch {
        button.disabled = false;
        button.removeAttribute('aria-disabled');
      }
    });
    dialog.el.addEventListener('transitionend', () => {
      if (!dialog.el.isConnected) finish(false);
    });
  });
}

/* ── 抽屉 ───────────────────────────────────────────────────── */

export function drawer({ title, sub = '', body = '', onClose = null } = {}) {
  const titleId = nextId('drawer-title');
  const mask = document.createElement('div');
  mask.className = 'drawer-mask';
  const panel = document.createElement('aside');
  panel.className = 'drawer';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', titleId);
  panel.innerHTML = `
    <div class="drawer-head">
      <div>
        <div class="u-label" id="${titleId}">${esc(title || '')}</div>
        ${sub ? `<div class="u-t4" style="font-size:var(--fs-xxs);margin-top:2px">${esc(sub)}</div>` : ''}
      </div>
      <div class="fill"></div>
      <button class="btn is-icon is-quiet is-sm" type="button" data-close aria-label="关闭">${icon('close')}</button>
    </div>
    <div class="drawer-body"></div>
  `;
  panel.querySelector('.drawer-body').innerHTML = body;
  document.body.append(mask, panel);
  const previous = rememberFocus();
  const bodyEl = panel.querySelector('.drawer-body');
	const close = () => {
    const index = stack.findIndex((item) => item.el === panel);
    if (index !== -1) stack.splice(index, 1);
    mask.classList.remove('is-open');
    panel.classList.remove('is-open');
    setTimeout(() => {
      panel.remove();
      mask.remove();
      restoreFocus(previous);
      onClose?.();
    }, 260);
  };
  stack.push({ el: panel, close, trap: true });
  requestAnimationFrame(() => {
    mask.classList.add('is-open');
    panel.classList.add('is-open');
    panel.querySelector('[data-close]')?.focus({ preventScroll: true });
  });
  mask.addEventListener('click', close);
  panel.querySelector('[data-close]')?.addEventListener('click', close);
  return { el: panel, close, body: bodyEl };
}

/* ── 弹出菜单 ───────────────────────────────────────────────── */

export function popmenu(anchor, items, { align = 'left' } = {}) {
  closePopmenu();
  const node = document.createElement('div');
  node.className = 'popmenu';
  node.setAttribute('role', 'menu');
  node.innerHTML = items
    .map((item) => {
      if (item.sep) return '<div class="popmenu-sep"></div>';
      return `
        <button class="popmenu-item ${item.danger ? 'is-danger' : ''}" type="button" role="menuitem" data-key="${esc(item.key)}">
          ${item.icon ? icon(item.icon) : ''}
          <span>${esc(item.label)}</span>
          ${item.hint ? `<span class="key">${esc(item.hint)}</span>` : ''}
        </button>`;
    })
    .join('');
  document.body.append(node);

  const rect = anchor.getBoundingClientRect();
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  let left = align === 'right' ? rect.right - width : rect.left;
  let top = rect.bottom + 6;
  if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
  if (left < 8) left = 8;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
  node.style.left = `${Math.round(left)}px`;
  node.style.top = `${Math.round(top)}px`;

  const close = () => {
    node.remove();
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const onOutside = (event) => {
    if (!node.contains(event.target) && !anchor.contains(event.target)) close();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      anchor.focus({ preventScroll: true });
    }
  };
  const onSelect = (event) => {
    const button = event.target.closest('[data-key]');
    if (!button) return;
    const item = items.find((entry) => entry.key === button.dataset.key);
    close();
    item?.onSelect?.(event);
  };
  node.addEventListener('click', onSelect);
  document.addEventListener('mousedown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  node.querySelector('button')?.focus({ preventScroll: true });
  return { el: node, close };
}

export function closePopmenu() {
  document.querySelectorAll('.popmenu').forEach((node) => node.remove());
}

export function closeTopOverlay() {
  const top = stack[stack.length - 1];
  if (top) {
    top.close();
    return true;
  }
  return false;
}

export function anyOverlayOpen() {
  return stack.length > 0;
}

/* ── 片段：空状态 / 骨架 ─────────────────────────────────────── */

export function emptyState({ code = '—', title, desc = '', tone = '', hint = '', actions = '' }) {
  return `
    <div class="state" ${tone ? `data-tone="${tone}"` : ''}>
      <div class="state-code">${esc(code)}</div>
      <div class="state-title">${esc(title)}</div>
      ${desc ? `<div class="state-desc">${desc}</div>` : ''}
      ${actions ? `<div class="state-actions">${actions}</div>` : ''}
      ${hint ? `<div class="state-hint">${esc(hint)}</div>` : ''}
      <span class="zmd-standby"><i class="zmd-led" data-state="idle"></i>STANDBY // READY</span>
    </div>`;
}

export function skeletonCards(count = 12) {
  return Array.from({ length: count })
    .map(
      () => `
      <div class="media-card" aria-hidden="true">
        <div class="media-frame"><div class="skeleton" style="position:absolute;inset:0"></div></div>
        <div class="media-meta">
          <span class="sk-line" style="width:52%"></span>
          <span class="fill"></span>
          <span class="sk-line" style="width:22%"></span>
        </div>
      </div>`
    )
    .join('');
}

/** 供页面内直接插入的图标按钮 */
export function iconBtn(name, { label, cls = '', attrs = '', tip = '' } = {}) {
  return `<button class="btn is-icon is-quiet is-sm ${cls}" type="button" aria-label="${esc(
    label
  )}" ${tip ? `data-tip="${esc(tip)}"` : ''} ${attrs}>${icon(name)}</button>`;
}

