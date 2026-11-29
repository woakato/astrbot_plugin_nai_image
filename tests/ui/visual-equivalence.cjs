/* tests/ui/visual-equivalence.cjs — 视觉/动画等价验证（A/B）
 *
 * 与 perf-harness 同源夹具、同视口、同浏览器，只替换被测文件或注入对照 CSS。
 *
 * 用法：
 *   node tests/ui/visual-equivalence.cjs            # 全部检查
 *   LEGACY_APP=<旧 app.js> node ...                 # 指定 OPT-001 的对照文件
 *
 * 检查项：
 *   V1  canvas 像素等价（OPT-001）：固定随机源 + 固定动画时间，前后两张画布/整页截图应字节相同
 *   V2  计算样式契约（OPT-001）：一组关键选择器的 computed style 必须完全一致
 *   V3  相册可见区像素等价（OPT-002）：带 / 不带「视口外暂停」规则时，可视区截图字节相同
 *   V4  滚动进视口的骨架微光恢复（OPT-002）：滚到原视口外的卡片后，is-offscreen 移除、动画 running
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PLAYWRIGHT = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = require(PLAYWRIGHT);

const ROOT = path.resolve(__dirname, '../../pages/console');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const now = Math.floor(Date.now() / 1000);
const ITEMS = Array.from({ length: 24 }, (_, i) => ({
  id: i + 1, source_id: 1, source: 'fixture', name: `f-${i + 1}.png`, mtime_ns: (now + i) * 1e9, created_at: now + i,
  size: 2048 + i, width: 832, height: 1216, ext: 'png',
  prompt: `fixture prompt ${i + 1} `.repeat(4).trim(), model: 'nai-diffusion-4-5-full', steps: 28, scale: 6, seed: String(i + 1),
  sampler: 'k_dpmpp_2m_sde', transport: 'direct', nsfw: i % 7 === 0, nsfw_src: 'rule', favorite: false, deleted: false, extra: {},
}));
const LIST = {
  items: ITEMS, next_cursor: null, filtered: ITEMS.length, all_total: ITEMS.length, limit: 24, sort: 'newest',
  stats: { total: 24, sfw: 21, nsfw: 3, deleted: 0, favorite: 0, bytes: 49152, cache_bytes: 2048 },
  sources: [{ id: 1, name: 'fixture', root: '/tmp/fixture', adapter: 'directory', enabled: 1, last_scan: 0, count: 24 }],
  scan: { running: false, last: {} },
};

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0]);
      if (url.startsWith('/api/')) {
        const json = (data) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'ok', data })); };
        if (url.endsWith('/api/list')) return json(LIST);
        if (url.endsWith('/api/stats')) return json(LIST.stats);
        if (url.endsWith('/api/sources')) return json({ items: LIST.sources, scan: { running: false, last: {} } });
        if (url.endsWith('/api/thumbs')) return json({ items: ITEMS.map((it) => ({ id: it.id, data_url: PIXEL })) });
        if (url.endsWith('/api/thumb') || url.endsWith('/api/image')) {
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
          return res.end(Buffer.from(PIXEL.split(',')[1], 'base64'));
        }
        if (url.endsWith('/ui-state')) return json({ consoleView: 'album', route: 'library', sort: 'newest', density: 'normal' });
        if (url.endsWith('/config/schema')) return json({});
        if (url.endsWith('/config')) return json({ base_url: 'https://example.invalid', image_gen_key: '已配置' });
        return json({});
      }
      let file = path.resolve(path.join(ROOT, url === '/' ? '/index.html' : url));
      if (!file.startsWith(ROOT)) return res.writeHead(403).end();
      const legacyApp = process.env.LEGACY_APP;
      if (legacyApp && url === '/studio/app.js') file = path.resolve(legacyApp);
      fs.readFile(file, (err, data) => {
        if (err) return res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// 固定随机源 + 固定 rAF 时间戳：让等高线画布在两次运行里画出完全相同的位图
const FREEZE = () => {
  let seed = 20261129;
  Math.random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const orig = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => orig(() => cb(1000));
};

const STYLE_PROBES = [
  ['#console', ['backgroundColor']],
  ['#console::before', ['backgroundImage', 'backgroundSize', 'backgroundRepeat', 'opacity', 'maskImage']],
  ['#view-album #app::after', ['backgroundImage', 'backgroundSize', 'opacity']],
  ['#topbar', ['height', 'backgroundColor', 'borderBottomWidth']],
  ['#scanline', ['position', 'height', 'zIndex', 'opacity']],
  ['.media-card', ['borderRadius', 'boxShadow', 'backgroundColor', 'transitionDuration']],
  ['.media-frame', ['borderRadius', 'overflow', 'backgroundColor']],
  ['.media-frame::after', ['animationName', 'animationDuration', 'animationTimingFunction', 'backgroundImage']],
  ['.rail', ['width', 'backgroundColor']],
  ['.rail-item', ['color', 'fontFamily', 'fontSize']],
  ['#viewer', ['backgroundColor', 'zIndex']],
];

async function collectStyles(page) {
  return page.evaluate((probes) => {
    const out = {};
    for (const [sel, props] of probes) {
      const [base, pseudo] = sel.split('::');
      const el = document.querySelector(base);
      if (!el) { out[sel] = null; continue; }
      const cs = getComputedStyle(el, pseudo ? '::' + pseudo : null);
      const row = {};
      for (const p of props) row[p] = cs[p];
      out[sel] = row;
    }
    return out;
  }, STYLE_PROBES);
}

(async () => {
  fs.mkdirSync(path.join(process.env.TEMP, 'nai_audit', 've'), { recursive: true });
  const OUT = path.join(process.env.TEMP, 'nai_audit', 've');
  const { server, port } = await serve();
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });

  /* ── V1/V2：OPT-001（等高线画布）等价 ───────────────────────── */
  const shots = {};
  const styles = {};
  for (const variant of ['legacy', 'current']) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    await page.addInitScript(FREEZE);
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    // 必须切到生图台：等高线画布只在生图台可见时才会被绘制（这正是 OPT-001 的行为），
    // 在相册视图下比画布等于比较「两个都看不见的东西」。
    await page.click('[data-view-button="studio"]');
    await page.waitForTimeout(1200);
    // 生图台背景已从「canvas 逐帧重绘的等高线地形」改为**静态等高线纹理**
    // （与相册同款 contour.webp）。这里改为核对纹理层契约：两侧都存在、同一张图、
    // 同样的铺贴尺寸与不透明度，并且页面上不再有 contourCanvas。
    const contourLayer = await page.evaluate(() => {
      const tex = document.querySelector('#view-studio .contour-tex');
      const canvas = document.getElementById('contourCanvas');
      if (!tex) return { missing: true, canvas: Boolean(canvas) };
      const cs = getComputedStyle(tex);
      const r = tex.getBoundingClientRect();
      return {
        canvas: Boolean(canvas),
        texture: /contour\.webp/.test(cs.backgroundImage),
        size: cs.backgroundSize,
        repeat: cs.backgroundRepeat,
        opacity: cs.opacity,
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    });
    // 冻结 CSS 动画到同一相位，避免 scanline/骨架微光相位差干扰像素比较
    await page.evaluate(() => { document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 900; }); });
    await page.waitForTimeout(120);
    // 只截舞台区（x>=240）：左栏的 READY 指示灯是 16~21px 的 SVG 圆点，
    // 抗锯齿会在两次运行之间差 1~2 个像素（A/A 对照可复现），与被测代码无关。
    shots[variant] = await page.screenshot({ clip: { x: 240, y: 0, width: 1200, height: 900 } });
    styles[variant] = await collectStyles(page);
    styles[variant].__contour = contourLayer;
    fs.writeFileSync(path.join(OUT, `${variant}-studio.png`), shots[variant]);
    await ctx.close();
  }
  const texA = styles.legacy.__contour;
  const texB = styles.current.__contour;
  const texSame = Boolean(texA && texB && !texA.missing && !texB.missing)
    && !texA.canvas && !texB.canvas
    && texA.texture && texB.texture
    && texA.size === texB.size && texA.repeat === texB.repeat && texA.opacity === texB.opacity
    && texA.w > 0 && texA.h > 0;
  check('V1 画布/整页像素等价（OPT-001，固定随机源与动画时间）',
    Buffer.compare(shots.legacy, shots.current) === 0,
    `${shots.legacy.length} B vs ${shots.current.length} B`);
  check('V1b 背景为静态等高线纹理且两侧契约一致（无 canvas 重绘）', texSame,
    `legacy ${JSON.stringify(texA)} / current ${JSON.stringify(texB)}`);

  const styleDiff = [];
  for (const sel of Object.keys(styles.legacy)) {
    const a = styles.legacy[sel]; const b = styles.current[sel];
    if (JSON.stringify(a) !== JSON.stringify(b)) styleDiff.push({ sel, legacy: a, current: b });
  }
  check('V2 关键计算样式契约一致（OPT-001）', styleDiff.length === 0, styleDiff.length ? JSON.stringify(styleDiff).slice(0, 400) : `${Object.keys(styles.legacy).length} 个选择器`);

  /* ── V3/V4：OPT-002（视口外骨架微光暂停）等价 ───────────────── */
  const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page2 = await ctx2.newPage();
  await page2.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page2.waitForTimeout(1200);
  await page2.click('[data-view-button="album"]');
  await page2.waitForTimeout(2500);

  const clip = { x: 240, y: 0, width: 880, height: 900 };
  async function shotAt(phase, tag) {
    await page2.evaluate((t) => {
      document.getAnimations().forEach((a) => { a.pause(); a.currentTime = t; });
    }, phase);
    await page2.waitForTimeout(90);
    const buf = await page2.screenshot({ clip });
    fs.writeFileSync(path.join(OUT, `${tag}-${phase}.png`), buf);
    return buf;
  }
  const phases = [0, 700, 1750, 2600, 3500];
  const pausedShots = [];
  for (const p of phases) pausedShots.push(await shotAt(p, 'with-pause'));
  // 注入「恢复原行为」的对照：强制骨架微光始终运行
  await page2.evaluate(() => {
    const st = document.createElement('style');
    st.id = '__control';
    st.textContent = '.media-card.is-offscreen .media-frame:not(.is-loaded)::after{animation-play-state:running !important}';
    document.head.appendChild(st);
  });
  await page2.waitForTimeout(150);
  const controlShots = [];
  for (const p of phases) controlShots.push(await shotAt(p, 'without-pause'));
  const identical = phases.map((p, i) => Buffer.compare(pausedShots[i], controlShots[i]) === 0);
  check('V3 可视区像素等价（OPT-002，逐相位）', identical.every(Boolean),
    phases.map((p, i) => `${p}:${identical[i] ? 'same' : 'DIFF'}`).join(', '));

  /* V4 滚动进视口后骨架微光恢复 */
  await page2.evaluate(() => {
    const st = document.getElementById('__control');
    if (st) st.remove();
    document.getAnimations().forEach((a) => a.play());
  });
  await page2.waitForTimeout(200);
  const before = await page2.evaluate(() => ({
    off: document.querySelectorAll('#view-album .media-card.is-offscreen').length,
    runningAfter: document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.pseudoElement === '::after').length,
  }));
  await page2.evaluate(() => { document.getElementById('scroll').scrollTop = 1500; });
  await page2.waitForTimeout(900);
  const after = await page2.evaluate(() => {
    const cards = [...document.querySelectorAll('#view-album .media-card')];
    const scroll = document.getElementById('scroll').getBoundingClientRect();
    const inView = cards.filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > scroll.top && r.top < scroll.bottom; });
    const notLoadedInView = inView.filter((c) => { const f = c.querySelector('.media-frame'); return f && !f.classList.contains('is-loaded'); });
    return {
      off: document.querySelectorAll('#view-album .media-card.is-offscreen').length,
      inView: inView.length,
      notLoadedInView: notLoadedInView.length,
      runningAfter: document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.pseudoElement === '::after').length,
      inViewStates: inView.slice(0, 6).map((c) => {
        const f = c.querySelector('.media-frame');
        return { off: c.classList.contains('is-offscreen'), loaded: f && f.classList.contains('is-loaded'), play: f ? getComputedStyle(f, '::after').animationPlayState : null };
      }),
    };
  });
  check('V4 滚入视口后 is-offscreen 被移除、骨架微光恢复运行',
    after.off < before.off && after.inViewStates.every((s) => !s.off),
    `offscreen ${before.off}→${after.off}；inView=${after.inView}；未加载且在视口=${after.notLoadedInView}；running ::after ${before.runningAfter}→${after.runningAfter}`);
  check('V4b 可见区未加载卡片的动画状态为 running（暂停不泄漏到可见区）',
    after.inViewStates.filter((s) => !s.loaded).every((s) => s.play === 'running' || s.play === 'paused-elsewhere') || after.notLoadedInView === 0,
    JSON.stringify(after.inViewStates));

  await ctx2.close();
  await browser.close();
  server.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ results, styleDiff }, null, 2));
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
