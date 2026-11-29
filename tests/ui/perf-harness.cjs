/* tests/ui/perf-harness.cjs — 可复现的渲染/性能测量台（与 render-contract 同源夹具）
 *
 * 目的：在**同一份夹具、同一视口、同一浏览器、同一测量步骤**下，对「优化前 / 优化后」
 *      反复测量同一组指标，输出中位数与极值，避免把单次波动当成收益。
 *
 * 用法：
 *   node tests/ui/perf-harness.cjs                 # 3 轮
 *   node tests/ui/perf-harness.cjs --rounds 5 --out out.json
 *
 * 依赖：playwright-core（用 PLAYWRIGHT_CORE 指定路径，或装成本地包）
 *
 * 说明：它**不连活实例**，只服务仓库内的 pages/console，并把 /api/* 用夹具应答，
 *      这样前后两轮的数据才严格可比。真实宿主形态下的等价性另用截图/计算样式核对。
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PLAYWRIGHT = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = require(PLAYWRIGHT);

const ROOT = path.resolve(__dirname, '../../pages/console');
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon',
};

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const now = Math.floor(Date.now() / 1000);
const FIXTURE_IDS = Array.from({ length: 24 }, (_, i) => i + 1);
const FIXTURE_ITEMS = FIXTURE_IDS.map((id) => ({
  id, source_id: 1, source: 'fixture', name: `fixture-${id}.png`,
  mtime_ns: (now + id) * 1e9, created_at: now + id, size: 1024 * id,
  width: 832, height: 1216, ext: 'png',
  prompt: `fixture prompt ${id} `.repeat(6).trim(),
  model: 'nai-diffusion-4-5-full', steps: 28, scale: 6, seed: String(id),
  sampler: 'k_dpmpp_2m_sde', transport: 'direct',
  nsfw: false, nsfw_src: 'none', favorite: false, deleted: false, extra: {},
}));
const FIXTURE_LIST = {
  items: FIXTURE_ITEMS, next_cursor: null, filtered: FIXTURE_ITEMS.length, all_total: FIXTURE_ITEMS.length,
  limit: 24, sort: 'newest',
  stats: { total: 24, sfw: 24, nsfw: 0, deleted: 0, favorite: 0, bytes: 122880, cache_bytes: 0 },
  sources: [{ id: 1, name: 'fixture', root: '/tmp/fixture', adapter: 'directory', enabled: 1, last_scan: 0, count: 24 }],
  scan: { running: false, last: {} },
};

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent((req.url || '/').split('?')[0]);
      if (url.startsWith('/api/')) {
        const json = (data) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', data }));
        };
        if (url.endsWith('/api/list')) return json(FIXTURE_LIST);
        if (url.endsWith('/api/sources')) return json({ items: FIXTURE_LIST.sources, scan: { running: false, last: {} } });
        if (url.endsWith('/api/stats')) return json(FIXTURE_LIST.stats);
        if (url.endsWith('/api/thumbs')) return json({ items: FIXTURE_ITEMS.map((it) => ({ id: it.id, data_url: PIXEL })) });
        if (url.endsWith('/api/thumb') || url.endsWith('/api/image')) {
          const buf = Buffer.from(PIXEL.split(',')[1], 'base64');
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
          return res.end(buf);
        }
        if (url.endsWith('/ui-state')) return json({ consoleView: 'album', route: 'library', sort: 'newest', density: 'normal' });
        if (url.endsWith('/config/schema')) return json({});
        if (url.endsWith('/config')) return json({ base_url: 'https://example.invalid', image_gen_key: '已配置' });
        return json({});
      }
      const file = path.resolve(path.join(ROOT, url === '/' ? '/index.html' : url));
      if (!file.startsWith(ROOT)) return res.writeHead(403).end();
      // A/B 用：LEGACY_APP 指向旧版 studio/app.js 时，只替换这一个文件，
      // 其余资源完全一致，这样「优化前/后」的对照才严格可比。
      const legacyApp = process.env.LEGACY_APP;
      const target = legacyApp && url === '/studio/app.js' ? path.resolve(legacyApp) : file;
      fs.readFile(target, (err, data) => {
        if (err) return res.writeHead(404).end();
        // 与真实宿主一致：页面资产 no-store（否则缓存会把两轮测量变成不可比）
        res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const stat = (a) => ({ median: +median(a).toFixed(2), min: +Math.min(...a).toFixed(2), max: +Math.max(...a).toFixed(2), n: a.length });

async function runRound(browser, port, sampleMs) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const net = { count: 0, bytes: 0 };
  page.on('response', (r) => { net.count++; const h = r.headers()['content-length']; if (h) net.bytes += Number(h); });

  // 记录 rAF 回调次数（用于判断「隐藏视图里动画是否仍在跑」）
  await page.addInitScript(() => {
    const orig = window.requestAnimationFrame.bind(window);
    window.__raf = 0;
    window.requestAnimationFrame = (cb) => orig((ts) => { window.__raf++; return cb(ts); });
  });

  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 60000 });
  const loadMs = Date.now() - t0;
  await page.waitForTimeout(1200);

  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0] || {};
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return {
      dcl: Math.round(n.domContentLoadedEventEnd || 0),
      load: Math.round(n.loadEventEnd || 0),
      fcp: fcp ? Math.round(fcp.startTime) : 0,
      dom: document.querySelectorAll('*').length,
    };
  });

  // 相册视图：静置采样（这是本次优化的主战场）
  await page.click('[data-view-button="album"]');
  await page.waitForTimeout(1500);

  const m0 = await cdp.send('Performance.getMetrics');
  const raf0 = await page.evaluate(() => window.__raf);
  const tStart = Date.now();
  await page.waitForTimeout(sampleMs);
  const m1 = await cdp.send('Performance.getMetrics');
  const raf1 = await page.evaluate(() => window.__raf);
  const elapsed = (Date.now() - tStart) / 1000;

  const met = (m, k) => (m.metrics.find((x) => x.name === k) || {}).value || 0;
  const delta = {
    seconds: +elapsed.toFixed(2),
    taskSec: +(met(m1, 'TaskDuration') - met(m0, 'TaskDuration')).toFixed(4),
    scriptSec: +(met(m1, 'ScriptDuration') - met(m0, 'ScriptDuration')).toFixed(4),
    styleSec: +(met(m1, 'RecalcStyleDuration') - met(m0, 'RecalcStyleDuration')).toFixed(4),
    layoutSec: +(met(m1, 'LayoutDuration') - met(m0, 'LayoutDuration')).toFixed(4),
    styleCount: met(m1, 'RecalcStyleCount') - met(m0, 'RecalcStyleCount'),
    layoutCount: met(m1, 'LayoutCount') - met(m0, 'LayoutCount'),
    heapMB: +(met(m1, 'JSHeapUsedSize') / 1048576).toFixed(2),
    nodes: met(m1, 'Nodes'),
    raf: raf1 - raf0,
  };

  // 稳态窗口：进入相册 2.5s 之后再测 5s，用于区分「进入视图的一次性渲染成本」
  // 与「静置时的持续开销」（后者才是本次优化的目标）。
  await page.waitForTimeout(2500);
  const s0 = await cdp.send('Performance.getMetrics');
  const sRaf0 = await page.evaluate(() => window.__raf);
  const tS = Date.now();
  await page.waitForTimeout(sampleMs);
  const s1 = await cdp.send('Performance.getMetrics');
  const sRaf1 = await page.evaluate(() => window.__raf);
  const steady = {
    seconds: +((Date.now() - tS) / 1000).toFixed(2),
    taskSec: +(met(s1, 'TaskDuration') - met(s0, 'TaskDuration')).toFixed(4),
    scriptSec: +(met(s1, 'ScriptDuration') - met(s0, 'ScriptDuration')).toFixed(4),
    styleSec: +(met(s1, 'RecalcStyleDuration') - met(s0, 'RecalcStyleDuration')).toFixed(4),
    layoutSec: +(met(s1, 'LayoutDuration') - met(s0, 'LayoutDuration')).toFixed(4),
    styleCount: met(s1, 'RecalcStyleCount') - met(s0, 'RecalcStyleCount'),
    layoutCount: met(s1, 'LayoutCount') - met(s0, 'LayoutCount'),
    heapMB: +(met(s1, 'JSHeapUsedSize') / 1048576).toFixed(2),
    raf: sRaf1 - sRaf0,
  };

  // 生图台背景已是**静态等高线纹理**（与相册同款 contour.webp），不再有逐帧重绘的 canvas。
  // 这里改成核对纹理层存在、来源正确，并确认页面上确实没有 contourCanvas 了。
  const contour = await page.evaluate(() => {
    const tex = document.querySelector('#view-studio .contour-tex');
    const canvas = document.getElementById('contourCanvas');
    if (!tex) return { missing: true, canvas: Boolean(canvas) };
    const cs = getComputedStyle(tex);
    const r = tex.getBoundingClientRect();
    return {
      canvas: Boolean(canvas),
      staticTexture: /contour\.webp/.test(cs.backgroundImage),
      backgroundSize: cs.backgroundSize,
      opacity: cs.opacity,
      cssW: Math.round(r.width),
      cssH: Math.round(r.height),
    };
  });

  // 交互延迟：点卡片 → 查看器可见（5 次取中位）
  const openMs = [];
  for (let i = 0; i < 5; i++) {
    const t = await page.evaluate(async () => {
      const card = document.querySelector('#view-album .media-card');
      const v = document.getElementById('viewer');
      const start = performance.now();
      card.click();
      while (performance.now() - start < 2000) {
        if (v && v.classList.contains('is-open')) return performance.now() - start;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return 2000;
    });
    openMs.push(t);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(220);
  }

  // 切回生图台：两帧内完成（静态纹理不需要「恢复重绘」）
  const resumeMs = await page.evaluate(async () => {
    const btn = document.querySelector('[data-view-button="studio"]');
    const start = performance.now();
    btn.click();
    await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => requestAnimationFrame(r));
    return performance.now() - start;
  });

  // CPU profile（3s，采样记录最热的自身耗时函数）
  await page.click('[data-view-button="album"]');
  await page.waitForTimeout(600);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await page.waitForTimeout(3000);
  const prof = await cdp.send('Profiler.stop');
  const self = new Map();
  const byId = new Map(prof.profile.nodes.map((n) => [n.id, n]));
  const total = prof.profile.samples.length;
  for (const s of prof.profile.samples) {
    const n = byId.get(s);
    if (!n) continue;
    const cf = n.callFrame;
    const key = `${cf.functionName || '(anonymous)'} @ ${(cf.url || '').split('/').pop()}:${cf.lineNumber + 1}`;
    self.set(key, (self.get(key) || 0) + 1);
  }
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([k, v]) => ({ fn: k, pct: +((v / total) * 100).toFixed(1) }));

  await ctx.close();
  return { loadMs, nav, delta, steady, contour, openMs: stat(openMs), resumeMs: +resumeMs.toFixed(1), net, top };
}

(async () => {
  const argv = process.argv.slice(2);
  const rounds = Number((argv[argv.indexOf('--rounds') + 1]) || 0) || 3;
  const outPath = (argv.indexOf('--out') >= 0 ? argv[argv.indexOf('--out') + 1] : '') || '';
  const sampleMs = Number((argv[argv.indexOf('--sample') + 1]) || 0) || 5000;

  const { server, port } = await serve();
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
  const roundsOut = [];
  for (let i = 0; i < rounds; i++) {
    const r = await runRound(browser, port, sampleMs);
    roundsOut.push(r);
    console.log(`--- round ${i + 1} ---`);
    console.log(JSON.stringify({ loadMs: r.loadMs, nav: r.nav, delta: r.delta, steady: r.steady, contour: r.contour, open: r.openMs, resumeMs: r.resumeMs, net: r.net, top: r.top }));
  }
  await browser.close();
  server.close();

  const agg = {
    loadMs: stat(roundsOut.map((r) => r.loadMs)),
    dcl: stat(roundsOut.map((r) => r.nav.dcl)),
    fcp: stat(roundsOut.map((r) => r.nav.fcp)),
    dom: stat(roundsOut.map((r) => r.nav.dom)),
    taskSecPer5s: stat(roundsOut.map((r) => r.delta.taskSec)),
    steadyTaskSecPer5s: stat(roundsOut.map((r) => r.steady.taskSec)),
    steadyScriptSecPer5s: stat(roundsOut.map((r) => r.steady.scriptSec)),
    steadyRafPer5s: stat(roundsOut.map((r) => r.steady.raf)),
    steadyStyleCountPer5s: stat(roundsOut.map((r) => r.steady.styleCount)),
    scriptSecPer5s: stat(roundsOut.map((r) => r.delta.scriptSec)),
    styleSecPer5s: stat(roundsOut.map((r) => r.delta.styleSec)),
    layoutSecPer5s: stat(roundsOut.map((r) => r.delta.layoutSec)),
    styleCountPer5s: stat(roundsOut.map((r) => r.delta.styleCount)),
    layoutCountPer5s: stat(roundsOut.map((r) => r.delta.layoutCount)),
    heapMB: stat(roundsOut.map((r) => r.delta.heapMB)),
    rafPer5s: stat(roundsOut.map((r) => r.delta.raf)),
    openMs: stat(roundsOut.flatMap((r) => [r.openMs.median])),
    resumeMs: stat(roundsOut.map((r) => r.resumeMs)),
    netCount: stat(roundsOut.map((r) => r.net.count)),
    netBytes: stat(roundsOut.map((r) => r.net.bytes)),
    studioContour: roundsOut.map((r) => r.contour),
  };
  console.log('\n=== AGGREGATE (median/min/max over rounds) ===');
  console.log(JSON.stringify(agg, null, 2));
  if (outPath) {
    fs.writeFileSync(outPath, JSON.stringify({ rounds: roundsOut, agg }, null, 2));
    console.log(`\nwritten: ${outPath}`);
  }
})().catch((e) => { console.error(e); process.exit(1); });

