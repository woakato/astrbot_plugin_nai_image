/* tests/ui/render-contract.cjs — 渲染契约回归测试（防「代码写了但没生效」）
 *
 * 用法：node tests/ui/render-contract.cjs
 * 依赖：playwright-core（需本机装 playwright-core，或用环境变量 PLAYWRIGHT_CORE 指定路径）
 * 原理：起一个只服务 pages/console 的最小静态服务器，用真实浏览器读**计算样式**与 canvas 位图，
 *      断言的是「浏览器实际渲染结果」，不是源码字符串。
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PLAYWRIGHT = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = require(PLAYWRIGHT);

const ROOT = path.resolve(__dirname, '../../pages/console');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json' };

/* 测试夹具：只为让卡片/网格有东西可渲染，不代表任何真实业务数据。
   形状与 component.py 的 list/thumbs 返回一致。 */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const now = Math.floor(Date.now() / 1000);
const FIXTURE_IDS = Array.from({ length: 12 }, (_, i) => i + 1);
const FIXTURE_ITEMS = FIXTURE_IDS.map((id) => ({
  id,
  source_id: 1,
  source: 'fixture',
  name: `fixture-${id}.png`,
  mtime_ns: (now + id) * 1e9,
  created_at: now + id,
  size: 1024 * id,
  width: 832,
  height: 1216,
  ext: 'png',
  prompt: `fixture prompt ${id}`,
  model: 'nai-diffusion-4-5-full',
  steps: 28,
  scale: 6,
  seed: String(id),
  sampler: 'k_dpmpp_2m_sde',
  transport: 'direct',
  nsfw: false,
  nsfw_src: 'none',
  favorite: false,
  deleted: false,
  extra: {},
}));
const FIXTURE_LIST = {
  items: FIXTURE_ITEMS,
  next_cursor: null,
  filtered: FIXTURE_ITEMS.length,
  all_total: FIXTURE_ITEMS.length,
  limit: 24,
  sort: 'newest',
  stats: { total: 12, sfw: 12, nsfw: 0, deleted: 0, favorite: 0, bytes: 122880, cache_bytes: 0 },
  sources: [{ id: 1, name: 'fixture', root: '/tmp/fixture', adapter: 'directory', enabled: true, last_scan: 0, count: 12 }],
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
        const json = (data) => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', data }));
        };
        if (url.endsWith('/api/list')) return json(FIXTURE_LIST);
        if (url.endsWith('/api/sources')) return json({ items: FIXTURE_LIST.sources, scan: { running: false, last: {} } });
        if (url.endsWith('/api/stats')) return json(FIXTURE_LIST.stats);
        if (url.endsWith('/api/thumbs')) {
          return json({ items: FIXTURE_ITEMS.map((it) => ({ id: it.id, data_url: PIXEL })) });
        }
        // 缩略图/原图是二进制端点：返回真实 PNG 字节，否则 <img> 会解码失败、
        // 卡片被 markThumbFailed 隐藏，后续对卡片的断言全部落空。
        if (url.endsWith('/api/thumb') || url.endsWith('/api/image')) {
          const buf = Buffer.from(PIXEL.split(',')[1], 'base64');
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
          return res.end(buf);
        }
        return json({});
      }
      const file = path.resolve(path.join(ROOT, url === '/' ? '/index.html' : url));
      if (!file.startsWith(ROOT)) return res.writeHead(403).end();
      fs.readFile(file, (err, data) => {
        if (err) return res.writeHead(404).end();
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

(async () => {
  const { server, port } = await serve();
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);

  // 1) 字体：三个字重必须 loaded；且中文渲染位图必须与 serif 不同（证明真由自定义字体绘制）
  const font = await page.evaluate(async () => {
    await document.fonts.ready;
    const loaded = [...document.fonts].filter((f) => f.family === 'HarmonyOSSC').map((f) => `${f.weight}:${f.status}`);
    const hash = (ch, family) => {
      const c = document.createElement('canvas');
      c.width = 48; c.height = 48;
      const g = c.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, 48, 48);
      g.fillStyle = '#fff'; g.font = `40px ${family}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(ch, 24, 26);
      const d = g.getImageData(0, 0, 48, 48).data;
      let h = 2166136261;
      for (let i = 0; i < d.length; i += 4) { h ^= d[i]; h = Math.imul(h, 16777619); }
      return (h >>> 0).toString(16);
    };
    await document.fonts.load('40px "HarmonyOSSC"', '丁七丈');
    const diff = ['丁', '七', '丈'].filter((ch) => hash(ch, '"HarmonyOSSC", serif') !== hash(ch, 'serif')).length;
    return { loaded, diff };
  });
  check('字体：HarmonyOSSC 三个字重均已加载', font.loaded.length >= 3 && font.loaded.every((s) => s.endsWith('loaded')), font.loaded.join(','));
  check('字体：中文由 HarmonyOSSC 渲染（canvas 位图与 serif 不同）', font.diff === 3, `${font.diff}/3`);

  // 2) 纹理：::before 只用 contour，且按 512px 铺
  const tex = await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector('.console'), '::before');
    return { img: s.backgroundImage, size: s.backgroundSize, repeat: s.backgroundRepeat };
  });
  check('纹理：底纹为 contour.webp', tex.img.includes('contour.webp'), tex.img);
  check('纹理：512px 铺（不再 4.7× 放大）', tex.size.startsWith('512px'), tex.size);
  check('纹理：平铺覆盖且不含 grid.webp', tex.repeat === 'repeat' && !tex.img.includes('grid.webp'), tex.repeat);

  // 3) 卡片：错峰变量、fill-mode、hover 上浮
  //    入场动画现在「只播一次」：播完后卡片带 data-anim-done、computed animation 变 none，
  //    所以错峰延迟与 fill-mode 要从样式表里读声明值，不能读运行时的 computed 值。
  await page.click('[data-view-button="album"]');
  await page.waitForTimeout(1400);
  const card = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#view-album .media-card')].slice(0, 4);
    if (!cards.length) return null;
    return {
      rows: cards.map((c) => ({ i: c.style.getPropertyValue('--i'), done: c.dataset.animDone === '1' })),
      markedDone: cards.filter((c) => c.dataset.animDone === '1').length,
    };
  });
  // 入场动画是 CSS shorthand + var() 时长，CSSOM 读不稳（拆不出长属性、取不到原文），
  // 直接对样式表源文本断言这三条设计契约。
  const mediaCss = await page.evaluate(async () => (await fetch('/album/styles/zmd-media.css')).text());
  const animDecl = /\.media-card\s*\{[^}]*animation:\s*zmd-layer-in[^}]*backwards/s.test(mediaCss);
  const delayDecl = /animation-delay:\s*calc\(min\(var\(--i[^}]*\)/s.test(mediaCss);
  const oneShotDecl = /\.media-card\[data-anim-done\]\s*\{\s*animation:\s*none/s.test(mediaCss);
  check(
    '卡片：--i 已写入且 CSS 用 --i 做错峰延迟',
    Boolean(card) && card.rows.every((r) => r.i !== '') && delayDecl,
    card ? `${card.rows.map((r) => r.i).join(',')} | delayDecl=${delayDecl}` : 'no card'
  );
  check('卡片：入场动画 fill-mode 为 backwards（不霸占 transform）', animDecl, `animDecl=${animDecl}`);
  check('卡片：入场动画只播一次（data-anim-done 后 animation:none）', oneShotDecl, `oneShotDecl=${oneShotDecl} marked=${card ? `${card.markedDone}/${card.rows.length}` : '-'}`);
  // 真实指针 hover（:hover 伪类只能由真实指针触发，dispatchEvent 不生效）
  let hv = 'none';
  const cardLocator = page.locator('#view-album .media-card').first();
  if (await cardLocator.count()) {
    await cardLocator.hover();
    await page.waitForTimeout(280);
    hv = await cardLocator.evaluate((el) => getComputedStyle(el).transform);
  }
  check('卡片：hover 时 transform 生效（上浮）', hv !== 'none', hv);

  // 4) toast 可见性规则：is-in 与 is-on 都必须解除 opacity:0
  const toast = await page.evaluate(() => {
    const mk = (cls) => {
      const d = document.createElement('div');
      d.className = cls;
      document.body.appendChild(d);
      const o = getComputedStyle(d).opacity;
      d.remove();
      return o;
    };
    return { isIn: mk('toast is-in'), isOn: mk('toast is-on') };
  });
  check('Toast：.is-in 可见（album 的 ui.js 用这个类）', Number(toast.isIn) > 0.9, `opacity=${toast.isIn}`);
  check('Toast：.is-on 可见（console 自带 #toast 用这个类）', Number(toast.isOn) > 0.9, `opacity=${toast.isOn}`);

  // 5) 抽屉：面板自身 .is-open 必须可见（它与 mask 是兄弟节点）
  const drawer = await page.evaluate(() => {
    const d = document.createElement('aside');
    d.className = 'drawer is-open';
    document.body.appendChild(d);
    const s = getComputedStyle(d);
    const r = { opacity: s.opacity, transform: s.transform };
    d.remove();
    return r;
  });
  check('抽屉：.drawer.is-open 可见', Number(drawer.opacity) > 0.9 && drawer.transform === 'none', JSON.stringify(drawer));

  // 6) 用量柱：SVG rect 的 fill 与纵向动画
  const usage = await page.evaluate(() => {
    const host = document.querySelector('#view-studio .usage-chart') || document.body;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('class', 'usage-bar');
    rect.setAttribute('width', '10');
    rect.setAttribute('height', '10');
    svg.appendChild(rect);
    host.appendChild(svg);
    const s = getComputedStyle(rect);
    const out = { fill: s.fill, anim: s.animationName, box: s.transformBox };
    svg.remove();
    return out;
  });
  check('用量柱：SVG rect 拿到主题色 fill', usage.fill === 'rgb(255, 250, 0)', usage.fill);
  check('用量柱：纵向入场动画 + fill-box', usage.anim === 'zmd-bar-fill-y' && usage.box === 'fill-box', `${usage.anim} / ${usage.box}`);

  // 7) 响应式：多个视口无横向溢出，移动端检查器默认关闭
  const vps = [[1920, 1080], [1440, 900], [1024, 768], [768, 1024], [390, 844]];
  for (const [w, h] of vps) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(500);
    const info = await page.evaluate(() => {
      const doc = document.documentElement;
      const grid = document.querySelector('#view-album .view-grid');
      const cols = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0;
      const scroll = document.querySelector('#view-album .scroll');
      const ins = document.querySelector('#view-album .inspector');
      return {
        overflow: Math.max(doc.scrollWidth, document.body.scrollWidth) - doc.clientWidth,
        cols,
        scrollW: scroll ? Math.round(scroll.getBoundingClientRect().width) : 0,
        insW: ins ? Math.round(ins.getBoundingClientRect().width) : 0,
      };
    });
    check(`响应式 ${w}px：无横向溢出且内容未撑破视口`, info.overflow <= 0 && info.scrollW <= w + 1, `overflow=${info.overflow} scroll=${info.scrollW} cols=${info.cols}`);
    if (w === 390) check('响应式 390px：检查器默认关闭', info.insW === 0, `insW=${info.insW}`);
  }

  // 8) 滚动链路：两个视图都必须能真正滚起来（曾因容器高度=内容高度而滚轮失效）
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(400);
  await page.click('[data-view-button="studio"]');
  await page.waitForTimeout(900);
  const studioBox = await page.evaluate(() => {
    const v = document.querySelector('#view-studio');
    return { ch: v.clientHeight, sh: v.scrollHeight, top: v.scrollTop };
  });
  await page.mouse.move(600, 500);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(350);
  const studioTop = await page.evaluate(() => document.querySelector('#view-studio').scrollTop);
  check('滚动：生图台可滚轮滚动', studioBox.sh > studioBox.ch && studioTop > 0, `client=${studioBox.ch} scroll=${studioBox.sh} top=${studioTop}`);

  await page.click('[data-view-button="album"]');
  await page.waitForTimeout(900);
  const albumBox = await page.evaluate(() => {
    const s = document.querySelector('#view-album .scroll');
    return { ch: s.clientHeight, sh: s.scrollHeight, top: s.scrollTop };
  });
  await page.mouse.move(600, 500);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(350);
  const albumTop = await page.evaluate(() => document.querySelector('#view-album .scroll').scrollTop);
  check('滚动：相册可滚轮滚动', albumBox.sh > albumBox.ch && albumTop > 0, `client=${albumBox.ch} scroll=${albumBox.sh} top=${albumTop}`);

  // 9) 查看器：宽屏打开即带右侧信息栏（prompt / 参数 / 收藏与删除）
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(400);
  await page.locator('#view-album .media-card').first().click();
  await page.waitForTimeout(1400);
  const viewer = await page.evaluate(() => {
    const v = document.querySelector('#viewer');
    const side = document.querySelector('#viewer .viewer-side');
    const foot = document.querySelector('#viewer .viewer-side-foot');
    return {
      open: v ? v.classList.contains('is-open') : false,
      side: v ? v.dataset.side : '',
      sideW: side ? Math.round(side.getBoundingClientRect().width) : 0,
      promptText: side ? side.textContent.trim().length : 0,
      footBtns: foot ? foot.querySelectorAll('button').length : 0,
    };
  });
  check('查看器：打开后默认展开右侧信息栏', viewer.open && viewer.side === 'open' && viewer.sideW >= 300, `side=${viewer.side} w=${viewer.sideW}`);
  check('查看器：侧栏含 prompt 与操作按钮', viewer.promptText > 100 && viewer.footBtns >= 3, `text=${viewer.promptText} btns=${viewer.footBtns}`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  // 10) 浅色主题：媒体卡翻白、文字转深、生图台网格线反转
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  await page.waitForTimeout(350);
  const light = await page.evaluate(() => {
    const card = document.querySelector('#view-album .media-card');
    const prompt = document.querySelector('#view-album .media-prompt');
    const root = getComputedStyle(document.documentElement);
    return {
      cardBg: card ? getComputedStyle(card).backgroundColor : '',
      promptColor: prompt ? getComputedStyle(prompt).color : '',
      gridLine: root.getPropertyValue('--grid-line').trim(),
    };
  });
  check('浅色：媒体卡翻成浅色', light.cardBg === 'rgb(255, 255, 255)', light.cardBg);
  check('浅色：卡片文字转深色', /rgba?\(20, 20, 15/.test(light.promptColor), light.promptColor);
  check('浅色：生图台网格线反转为深色', /20, 20, 15/.test(light.gridLine), light.gridLine);

  await browser.close();
  server.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.log('失败项：' + failed.map((f) => f.name).join('; '));
    process.exit(1);
  }
})().catch((e) => {
  console.error('测试执行失败:', e && e.stack);
  process.exit(2);
});


