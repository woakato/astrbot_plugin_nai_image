/* motion.js — 动效引擎。
 * 优先使用浏览器原生 View Transitions（跨状态快照，能做真正的共享元素）；
 * 不支持或用户要求减弱动效时，直接改 DOM，不做假的「淡入替代」。
 */

const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

export const reducedMotion = () => reducedQuery.matches;

export const supportsViewTransition =
  typeof document.startViewTransition === 'function';

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 包裹一次 DOM 变化。variant:
 *   'route' 路由/模块切换（纵向扫描擦除）
 *   'view'  视图切换（仅交叉，保持空间连续）
 *   'menu'  轻量（弹层/抽屉由 CSS 自己动）
 */
export async function runTransition(mutate, { variant = 'route', timeout = 520 } = {}) {
  if (!supportsViewTransition || reducedMotion()) {
    mutate();
    return;
  }
  const root = document.documentElement;
  root.dataset.vt = variant;
  let transition;
  try {
    transition = document.startViewTransition(() => {
      mutate();
    });
  } catch (error) {
    delete root.dataset.vt;
    mutate();
    return;
  }
  // View Transitions 的三条 promise 在「被新转场打断」时都会 reject：
  // finished 由下面的 race 接住，ready / updateCallbackDone 必须同样接住，
  // 否则会冒泡成 unhandledrejection（连续快速切换视图时必现 AbortError）。
  transition.ready?.catch?.(() => {});
  transition.updateCallbackDone?.catch?.(() => {});
  try {
    await Promise.race([transition.finished, wait(timeout)]);
  } catch {
    /* 被新的转场打断是正常情况 */
  } finally {
    delete root.dataset.vt;
  }
}

/**
 * 两端共享元素转场：旧状态由 fromEl 持有 name，新状态交给 toEl。
 * 关键在于回调里必须同时「摘掉 from、戴上 to」——
 * 同一时刻页面里只能有一个元素拥有 shared-asset 这个 view-transition-name。
 */
export async function sharedSwap(fromEl, toEl, mutate, { timeout = 520 } = {}) {
  if (!supportsViewTransition || reducedMotion() || !fromEl || !toEl) {
    mutate();
    return;
  }
  fromEl.classList.add('is-shared');
  await runTransition(
    () => {
      fromEl.classList.remove('is-shared');
      toEl.classList.add('is-shared');
      mutate();
    },
    { variant: 'shared', timeout }
  );
  toEl.classList.remove('is-shared');
  fromEl.classList.remove('is-shared');
}

/* ── 数字滚动 ─────────────────────────────────────────────────── */

export function countUp(el, to, { duration = 520, format = String } = {}) {
  if (!el) return;
  const target = Number(to) || 0;
  const from = Number(el.dataset.countValue || 0);
  if (reducedMotion() || from === target) {
    el.textContent = format(target);
    el.dataset.countValue = String(target);
    return;
  }
  const start = performance.now();
  el.classList.add('is-ticking');
  const tick = (now) => {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    const value = from + (target - from) * eased;
    el.textContent = format(value);
    if (t < 1) {
      requestAnimationFrame(tick);
    } else {
      el.textContent = format(target);
      el.dataset.countValue = String(target);
      el.classList.remove('is-ticking');
    }
  };
  el.dataset.countValue = String(target);
  requestAnimationFrame(tick);
}

/** 一次性把页面上所有 [data-count] 的目标值滚动到新值 */
export function tickCounters(root = document, values = {}) {
  root.querySelectorAll('[data-count]').forEach((el) => {
    const key = el.dataset.count;
    if (!(key in values)) return;
    const decimals = Number(el.dataset.countDecimals || 0);
    const format =
      decimals > 0
        ? (n) => n.toFixed(decimals)
        : (n) => String(Math.round(n));
    countUp(el, values[key], { format });
  });
}

/* ── 逐批入场 ─────────────────────────────────────────────────── */

const revealObserver =
  typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(
        (entries) => {
          let i = 0;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target;
            const delay = Number(el.dataset.revealDelay || i * 22);
            setTimeout(() => el.classList.add('is-in'), delay);
            revealObserver.unobserve(el);
            i += 1;
          }
        },
        { rootMargin: '160px 0px 240px 0px', threshold: 0.01 }
      )
    : null;

export function reveal(elements, { baseDelay = 0 } = {}) {
  const list = Array.from(elements);
  if (!revealObserver || reducedMotion()) {
    list.forEach((el) => el.classList.add('is-in'));
    return;
  }
  list.forEach((el, index) => {
    if (el.classList.contains('is-in')) return;
    el.classList.add('is-enter');
    el.dataset.revealDelay = String(baseDelay + Math.min(index, 12) * 22);
    revealObserver.observe(el);
  });
}

/** 重新观察容器内所有未入场卡片（渲染新批次后调用） */
export function revealWithin(root, selector = '.media-card') {
  reveal(root.querySelectorAll(selector));
}

/* ── 滚动：进度条 + 背景视差 ─────────────────────────────────── */

export function bindScrollFx(scrollEl, { progressEl = null, maxShift = 26 } = {}) {
  if (!scrollEl) return () => {};
  let raf = 0;
  const apply = () => {
    raf = 0;
    const { scrollTop, scrollHeight, clientHeight } = scrollEl;
    const max = Math.max(1, scrollHeight - clientHeight);
    const ratio = Math.min(1, Math.max(0, scrollTop / max));
    if (progressEl) {
      progressEl.style.width = `${(ratio * 100).toFixed(2)}%`;
    }
    const shift = reducedMotion() ? 0 : Math.min(maxShift, scrollTop * 0.045);
    document.body.style.setProperty('--bg-shift', `${shift.toFixed(1)}px`);
  };
  const onScroll = () => {
    if (raf) return;
    raf = requestAnimationFrame(apply);
  };
  scrollEl.addEventListener('scroll', onScroll, { passive: true });
  apply();
  return () => {
    scrollEl.removeEventListener('scroll', onScroll);
    if (raf) cancelAnimationFrame(raf);
  };
}

/* ── 状态反馈 ─────────────────────────────────────────────────── */

export function flash(el, tone = 'ok') {
  if (!el) return;
  const cls = tone === 'err' ? 'flash-err' : 'flash-ok';
  el.classList.remove('flash-ok', 'flash-err');
  // 强制回流以重启动画
  void el.offsetWidth;
  el.classList.add(cls);
  el.addEventListener(
    'animationend',
    () => el.classList.remove(cls),
    { once: true }
  );
}

export function pulse(el) {
  if (!el) return;
  el.classList.remove('pulse-once');
  void el.offsetWidth;
  el.classList.add('pulse-once');
  el.addEventListener('animationend', () => el.classList.remove('pulse-once'), { once: true });
}

export function sweepOnce() {
  if (reducedMotion()) return;
  const node = document.createElement('div');
  node.className = 'sweep';
  document.body.append(node);
  setTimeout(() => node.remove(), 700);
}

/** 滚动到元素：容器内平滑滚动，带边界限制 */
export function scrollIntoView(scrollEl, el, { block = 'nearest' } = {}) {
  if (!scrollEl || !el) return;
  const elRect = el.getBoundingClientRect();
  const rootRect = scrollEl.getBoundingClientRect();
  const top = elRect.top - rootRect.top + scrollEl.scrollTop;
  const bottom = top + elRect.height;
  const viewTop = scrollEl.scrollTop;
  const viewBottom = viewTop + scrollEl.clientHeight;
  if (top < viewTop + 24) {
    scrollEl.scrollTo({ top: Math.max(0, top - 24), behavior: reducedMotion() ? 'auto' : 'smooth' });
  } else if (bottom > viewBottom - 24) {
    scrollEl.scrollTo({
      top: bottom - scrollEl.clientHeight + 24,
      behavior: reducedMotion() ? 'auto' : 'smooth',
    });
  }
}
