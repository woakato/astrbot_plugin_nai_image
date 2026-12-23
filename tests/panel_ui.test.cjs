// Run with: node --test tests/panel_ui.test.cjs (requires Playwright and Chromium).
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright");

const repoRoot = path.join(__dirname, "..");
const panelDir = path.join(__dirname, "../pages/test-panel");

function tryQueryRealPythonGallery() {
  const candidates = [
    process.env.PYTHON,
    process.env.PYTHON_EXECUTABLE,
    "python3",
    "python",
  ].filter(Boolean);
  const pyScript = `
import io, json, os, sys, tempfile
from pathlib import Path
from PIL import Image
sys.path.insert(0, sys.argv[1])
from gallery_service import list_gallery_images
with tempfile.TemporaryDirectory() as tmp:
    d = Path(tmp)
    for i, src in enumerate(["companion", "panel"], start=1):
        img = Image.new("RGB", (64, 80), (20, 208, 208))
        p = d / f"nai_{i}.png"
        img.save(p, format="PNG")
        os.utime(p, (i * 1000, i * 1000))
        p.with_suffix(".prompt.txt").write_text(f"1girl, real backend sample {i}", encoding="utf-8")
        p.with_suffix(".yaml").write_text(f"tag: 1girl\\nsource: {src}\\nmodel: nai-diffusion-5-full\\n", encoding="utf-8")
    data = list_gallery_images(d, 0, 12, "")
    data["saving_enabled"] = True
    print(json.dumps(data))
`;
  for (const exe of candidates) {
    const res = spawnSync(exe, ["-c", pyScript, repoRoot], {
      encoding: "utf8",
      timeout: 10000,
    });
    if (res.status === 0 && res.stdout && res.stdout.trim().startsWith("{")) {
      try {
        return JSON.parse(res.stdout.trim());
      } catch {
        // try next interpreter
      }
    }
  }
  return null;
}
const png = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082",
  "hex"
);
let server;
let browser;
let origin;

before(async () => {
  server = http.createServer((request, response) => {
    const filename = path.basename(new URL(request.url, "http://localhost").pathname);
    const types = {
      "index.html": "text/html; charset=utf-8",
      "app.js": "application/javascript; charset=utf-8",
      "settings.js": "application/javascript; charset=utf-8",
      "app.css": "text/css; charset=utf-8",
    };
    if (!types[filename]) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("Content-Type", types[filename]);
    response.end(fs.readFileSync(path.join(panelDir, filename)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
  });
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function withPanel(settings, callback) {
  const context = await browser.newContext({
    viewport: { width: settings.width || 1440, height: 1000 },
    ...(settings.reducedMotion ? { reducedMotion: "reduce" } : {}),
  });
  context.setDefaultTimeout(5000);
  try {
    await context.addInitScript(({ settings, png }) => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text) => { window.__copiedPrompt = text; } },
      });
      const galleryImages = Array.from({ length: settings.galleryCount || 0 }, (_, index) => {
        const canvas = document.createElement("canvas");
        canvas.width = 480;
        canvas.height = 600;
        const context = canvas.getContext("2d");
        const hue = [172, 34, 208, 344, 202][index % 5];
        const sky = context.createLinearGradient(0, 0, 0, canvas.height);
        sky.addColorStop(0, `hsl(${hue} 48% 72%)`);
        sky.addColorStop(0.58, `hsl(${(hue + 28) % 360} 42% 48%)`);
        sky.addColorStop(1, `hsl(${(hue + 55) % 360} 38% 24%)`);
        context.fillStyle = sky;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = `hsl(${(hue + 42) % 360} 85% 82%)`;
        context.beginPath();
        context.arc(350 - (index % 3) * 35, 150 + (index % 2) * 22, 52, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = `hsl(${(hue + 16) % 360} 34% 30%)`;
        context.beginPath();
        context.moveTo(0, 420);
        context.lineTo(130, 270 + (index % 3) * 24);
        context.lineTo(235, 415);
        context.lineTo(340, 295);
        context.lineTo(480, 430);
        context.lineTo(480, 600);
        context.lineTo(0, 600);
        context.fill();
        context.fillStyle = `hsl(${(hue + 185) % 360} 28% 14%)`;
        context.beginPath();
        context.ellipse(230, 385, 52, 82, 0, 0, Math.PI * 2);
        context.fill();
        context.beginPath();
        context.arc(230, 286, 34, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = "rgba(255,255,255,.72)";
        for (let dot = 0; dot < 18; dot++) {
          const x = (dot * 83 + index * 47) % canvas.width;
          const y = (dot * 131 + 38) % 260;
          context.fillRect(x, y, 3, 3);
        }
        return canvas.toDataURL("image/png").split(",", 2)[1];
      });
      const state = {
        cache: settings.cache || {},
        calls: [],
        slots: [
          { id: 1, name: "Style 1", model: "nai-diffusion-4-5-full", artists: "artist:one" },
          { id: 2, name: "Style 2", model: "nai-diffusion-5-full", artists: "artist:two" },
        ],
        active: "1",
        usage: settings.usage || { enabled: false },
        gallery: galleryImages.map((thumbnail_b64, index) => {
          const item = {
            name: `nai_${index + 1}.png`,
            created_at: 1794787200000 + index * 1000,
            size_bytes: 1024,
            width: 832,
            height: 1216,
            thumbnail_b64,
            prompt_preview: `1girl, gallery sample ${index + 1}`,
            model: "nai-diffusion-5-full",
            size: "832x1216",
          };
          if (!settings.omitGallerySource) {
            item.source = (settings.gallerySources && settings.gallerySources[index]) || "";
            item.workflow_kind =
              settings.gallerySources && settings.gallerySources[index] === "companion"
                ? "selfie"
                : "";
          }
          return item;
        }),
        galleryFailures: settings.galleryFailures || 0,
      };
      window.__panelTest = state;
      const wrap = (data) => settings.wrapped ? { status: "ok", data } : data;
      window.AstrBotPluginPage = {
        ready: async () => {},
        apiGet: async (endpoint) => {
          if (endpoint.endsWith("/settings")) return wrap(structuredClone(settings.pluginSettings));
          if (endpoint.endsWith("/load_cache")) return wrap(structuredClone(state.cache));
          if (endpoint.endsWith("/config")) return wrap({
            image_gen_key: "",
            base_url: "http://example.invalid",
            show_cost_estimate: false,
            openai_available: true,
            openai_api_base_url: "http://images.example.invalid",
            openai_models: [
              "nai-diffusion-4-5-full", "nai-diffusion-5-full", "nai-diffusion-5-curated",
            ],
            ...(settings.configOverrides || {}),
          });
          if (endpoint.endsWith("/trial_status")) return wrap({
            available: true, key_loaded: true, used: 0, remaining: 3, max_uses: 3,
          });
          if (endpoint.endsWith("/usage")) return wrap(state.usage);
          if (endpoint.endsWith("/slots")) return wrap({
            slots: state.slots,
            active_slot_id: state.active,
            enabled: settings.enabled !== false,
            model_options: ["nai-diffusion-4-5-full", "nai-diffusion-5-full"],
          });
          throw new Error(`Unexpected GET ${endpoint}`);
        },
        apiPost: async (endpoint, body) => {
          state.calls.push({ endpoint, body: structuredClone(body) });
          if (endpoint.endsWith("/settings_save")) {
            for (const group of settings.pluginSettings.groups) {
              for (const field of group.fields) {
                if (field.key in body.changes) field.value = body.changes[field.key];
              }
            }
            return wrap(structuredClone(settings.pluginSettings));
          }
          if (endpoint.endsWith("/save_cache")) {
            state.cache = structuredClone(body);
            return { status: "ok" };
          }
          if (endpoint.endsWith("/slots_save")) {
            state.slots = body.slots.map((slot, index) => ({ ...slot, id: index + 1 }));
            state.active = body.active_slot_id;
            return wrap({ slots: state.slots, active_slot_id: state.active });
          }
          if (endpoint.endsWith("/gallery")) {
            if (state.galleryFailures > 0) {
              state.galleryFailures--;
              throw new Error("Gallery temporarily unavailable");
            }
            if (settings.realGalleryPayload) {
              const payload = structuredClone(settings.realGalleryPayload);
              const query = String(body.query || "").trim().toLowerCase();
              const items = query
                ? payload.items.filter((item) =>
                    `${item.name} ${item.prompt_preview}`.toLowerCase().includes(query)
                  )
                : payload.items;
              return wrap({
                ...payload,
                items: items.slice(body.offset || 0, (body.offset || 0) + (body.limit || 12)),
                total: items.length,
                offset: body.offset || 0,
                limit: body.limit || 12,
                query,
              });
            }
            const query = String(body.query || "").trim().toLowerCase();
            const sourceFilter = settings.omitGallerySource
              ? ""
              : String(body.source || "").trim().toLowerCase();
            const filtered = state.gallery.filter((item) => {
              if (sourceFilter === "companion" && item.source !== "companion") return false;
              if (sourceFilter === "standard" && item.source === "companion") return false;
              if (query && !`${item.name} ${item.prompt_preview}`.toLowerCase().includes(query)) {
                return false;
              }
              return true;
            });
            const response = {
              items: filtered.slice(body.offset, body.offset + body.limit),
              total: filtered.length,
              all_total: state.gallery.length,
              offset: body.offset,
              limit: body.limit,
              query,
              saving_enabled: settings.historyEnabled !== false,
            };
            if (settings.galleryResponseExtra && typeof settings.galleryResponseExtra === "object") {
              Object.assign(response, settings.galleryResponseExtra);
            }
            return wrap(response);
          }
          if (endpoint.endsWith("/gallery_image")) {
            if (settings.missingGalleryImage) throw new Error("图片已不存在");
            const index = Number(body.name.match(/\d+/)?.[0] || 1);
            const matched = state.gallery.find((item) => item.name === body.name);
            return wrap({
              name: body.name,
              mime_type: "image/png",
              b64_json: galleryImages[index - 1] || png,
              prompt: `1girl, full gallery prompt ${index}`,
              metadata: {
                model: "nai-diffusion-5-full",
                size: "832x1216",
                steps: 24,
                scale: 6,
                cfg: 1,
                sampler: "k_dpmpp_2m_sde",
                seed: 12345,
                mode: "t2i",
                ...(matched?.source ? { source: matched.source } : {}),
                ...(matched?.workflow_kind ? { workflow_kind: matched.workflow_kind } : {}),
              },
            });
          }
          if (endpoint.endsWith("/gallery_delete")) {
            state.gallery = state.gallery.filter((item) => item.name !== body.name);
            return wrap({ deleted: body.name });
          }
          if (endpoint.endsWith("/grimoire_search")) {
            return wrap({ items: settings.grimoireItems || [] });
          }
          if (endpoint.endsWith("/trial_generate") && settings.failTrial) {
            throw new Error("Trial failed");
          }
          if (/\/(generate|generate_openai|trial_generate)$/.test(endpoint)) {
            if (settings.holdGeneration) {
              await new Promise((resolve) => { state.releaseGeneration = resolve; });
            }
            const count = settings.generateCount || 1;
            return Array.from({ length: count }, () => ({ b64_json: png }));
          }
          throw new Error(`Unexpected POST ${endpoint}`);
        },
      };
    }, { settings, png: png.toString("base64") });
    const page = await context.newPage();
    const errors = [];
    const consoleErrors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    await page.goto(`${origin}/index.html`);
    await page.locator("#slotRows .slot-row").first().waitFor();
    await page.waitForFunction(() => !document.querySelector("#generateBtn").disabled);
    await callback(page);
    assert.deepEqual(errors, []);
    assert.deepEqual(consoleErrors, []);
  } finally {
    await context.close();
  }
}

async function generate(page) {
  await page.locator("#naiPrompt").fill("1girl");
  await page.locator("#generateBtn").click();
  await page.waitForFunction(() => !document.querySelector("#generateBtn").disabled);
  return page.evaluate(() => window.__panelTest.calls.find(
    (call) => /\/generate(_openai)?$/.test(call.endpoint)
  ).body);
}

test("OpenAI model, resolution and zero coordinates survive cache restore", async () => {
  await withPanel({
    enabled: false,
    wrapped: true,
    cache: {
      callFormat: "openai",
      model: "nai-diffusion-5-curated",
      size: "1920x1088",
      characters: [{ prompt: "1girl", x: 0, y: 0 }],
    },
  }, async (page) => {
    assert.equal(await page.locator("#model").inputValue(), "nai-diffusion-5-curated");
    assert.equal(await page.locator("#size").inputValue(), "1920x1088");
    const body = await generate(page);
    assert.equal(body.model, "nai-diffusion-5-curated");
    assert.equal(body.size, "1920x1088");
    assert.deepEqual(body.characters, [{ prompt: "1girl", x: 0, y: 0 }]);
  });
});

test("manual custom artists survive reload with global slots enabled", async () => {
  await withPanel({
    cache: { style: "custom", customArtists: "artist:manual", model: "nai-diffusion-5-full" },
  }, async (page) => {
    assert.equal(await page.locator("#style").inputValue(), "custom");
    assert.equal(await page.locator("#customArtists").inputValue(), "artist:manual");
    const body = await generate(page);
    assert.equal(body.custom_artists, "artist:manual");
    assert.equal(body.model, "nai-diffusion-5-full");
  });
});

test("zero coordinates survive independently of the cached channel", async () => {
  await withPanel({
    cache: { characters: [{ prompt: "1girl", x: 0, y: 0 }] },
  }, async (page) => {
    await page.locator('[data-format="openai"]').click();
    const body = await generate(page);
    assert.deepEqual(body.characters, [{ prompt: "1girl", x: 0, y: 0 }]);
  });
});

test("enabled slots and legacy presets remain mutually exclusive", async () => {
  for (const enabled of [true, false]) {
    await withPanel({ enabled }, async (page) => {
      const values = await page.locator("#style option").evaluateAll(
        (options) => options.map((option) => option.value)
      );
      assert.deepEqual(values, enabled
        ? ["slot:1", "slot:2", "custom"]
        : ["vertical", "comicDoujin", "r18", "lolita25d", "anime", "galgame", "custom"]);
      assert.equal(await page.locator("#style").isVisible(), !enabled);
      assert.equal(await page.locator("#customArtists").isVisible(), false);
    });
  }
});

test("global style controls stay in the slot section and follow the saved selection", async () => {
  for (const width of [1440, 320]) {
    await withPanel({ width, wrapped: true }, async (page) => {
      const slotsCard = page.locator(".card").filter({ has: page.locator("#slotRows") });
      assert.equal(await slotsCard.locator("#styleFields").count(), 1);
      assert.equal(await slotsCard.locator("#negative").count(), 1);
      assert.equal(await page.locator(".config-section #negative").count(), 0);
      assert.equal(await page.locator(".app-main > section:last-child.usage-section").count(), 1);
      const negativeField = page.locator(".field").filter({ has: page.locator("#negative") });
      assert.equal(await page.evaluate(() => {
        const style = document.querySelector("#styleFields");
        const negative = document.querySelector("#negative");
        const grimoire = document.querySelector("#grimQuery");
        return Boolean(style.compareDocumentPosition(negative) & Node.DOCUMENT_POSITION_FOLLOWING) &&
          Boolean(negative.compareDocumentPosition(grimoire) & Node.DOCUMENT_POSITION_FOLLOWING);
      }), true);
      const active = page.getByRole("button", { name: "全局生效", exact: true });
      const inactive = page.getByRole("button", { name: "全局启用", exact: true });
      assert.equal(await active.count(), 1);
      assert.equal(await active.getAttribute("aria-pressed"), "true");
      assert.equal(
        await active.evaluate((button) => getComputedStyle(button).backgroundColor),
        "rgb(20, 208, 208)"
      );
      await inactive.click();
      await page.waitForFunction(() => document.querySelector(
        "#slotRows .slot-row:nth-child(2) button[aria-pressed='true']"
      ));
      assert.equal(await active.count(), 1);
      assert.equal(await page.locator("#styleFields").isVisible(), false);
      await page.locator("#slotRows .slot-row:nth-child(2) input").last().fill("artist:edited");
      await page.locator("#negative").fill("bad anatomy, lowres");
      const body = await generate(page);
      assert.equal(body.style, "custom");
      assert.equal(body.custom_artists, "artist:edited");
      assert.equal(body.model, "nai-diffusion-5-full");
      assert.equal(body.negative, "bad anatomy, lowres");
      const slotsBounds = await page.locator(".style-section").boundingBox();
      const usageBounds = await page.locator(".usage-section").boundingBox();
      assert(usageBounds.y >= slotsBounds.y + slotsBounds.height);
      for (const button of await page.locator(".btn-slot-apply").all()) {
        const bounds = await button.boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= width, JSON.stringify(bounds));
      }
      if (process.env.PANEL_SCREENSHOT_DIR) {
        await page.locator(".app-header").evaluate((header) => { header.style.visibility = "hidden"; });
        await negativeField.screenshot({
          path: path.join(process.env.PANEL_SCREENSHOT_DIR, `negative-${width}.png`),
        });
        await slotsCard.screenshot({
          path: path.join(process.env.PANEL_SCREENSHOT_DIR, `slots-${width}.png`),
        });
      }
    });
  }
});

test("OpenAI mode keeps the direct-only trial disabled", async () => {
  await withPanel({ cache: { callFormat: "openai" } }, async (page) => {
    assert.equal(await page.locator("#trialBtn").isDisabled(), true);
    assert.equal(await page.locator("#trialStatus").isVisible(), false);
  });
});

test("plugin settings save only edits and preserve generation draft", async () => {
  const result = spawnSync(process.env.PYTHON || "python", ["-c", `
import json
from panel_settings import describe_settings
schema = json.load(open('_conf_schema.json', encoding='utf-8'))
print(json.dumps(describe_settings(schema, {'image_gen_key':'private'}, '42')))
`], { cwd: repoRoot, encoding: "utf8" });
  const pluginSettings = JSON.parse(result.stdout);
  for (const width of [1440, 390]) {
    await withPanel({ width, pluginSettings, wrapped: true }, async page => {
      await page.locator("#naiPrompt").fill("draft");
      await page.locator("#settingsBtn").click();
      const dialog = page.locator("#settingsDialog");
      assert.equal(await page.locator("#setting-image_gen_key").inputValue(), "");
      await page.locator("#setting-request_timeout").fill("90");
      for (let i = 0; i < pluginSettings.groups.length; i++) {
        if (width === 390) await page.locator("#settingsCategory").selectOption({ index: i });
        else await page.locator("#settingsNav button").nth(i).click();
        assert.ok(await page.locator("#settingsFields").evaluate(el => el.scrollWidth <= el.clientWidth));
        if (i === 2) await page.locator("#setting-steps").fill("29");
        if (process.env.PANEL_SCREENSHOT_DIR && i < 3) await dialog.screenshot({
          path: path.join(process.env.PANEL_SCREENSHOT_DIR, `settings-${width}-${i}.png`),
        });
      }
      await page.locator("#setting-save_image_history").click();
      await page.locator("#settingsSave").click();
      const body = await page.evaluate(() => window.__panelTest.calls.find(c => c.endpoint.endsWith("/settings_save")).body);
      assert.deepEqual(body, { revision: "42", changes: { request_timeout: 90, steps: 29, save_image_history: false } });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await dialog.isVisible(), false);
      assert.equal(await page.locator("#naiPrompt").inputValue(), "draft");
      assert.equal(await page.locator("#steps").inputValue(), "24");
      await page.locator("#settingsBtn").click();
      await page.locator("#setting-save_image_history").click();
      await page.keyboard.press("Escape");
      await page.locator("#settingsContinue").click();
      await page.locator("#settingsClose").click();
      await page.locator("#settingsDiscard").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await dialog.isVisible(), false);
    });
  }
});

test("parameter sliders sync with numeric entry and reset", async () => {
  for (const width of [390, 1440]) {
    await withPanel({ width }, async (page) => {
      for (const [key, value, next] of [["steps", "30", "31"], ["scale", "7", "7.5"], ["cfg", "0.5", "0.55"]]) {
        const slider = page.locator(`#${key}Range`);
        const field = page.locator(`#${key}`);
        await field.fill(value);
        assert.equal(await slider.inputValue(), value);
        await slider.press("ArrowRight");
        assert.equal(await field.inputValue(), next);
        assert.ok(await slider.evaluate(el => el.clientWidth > 50 && el.parentNode.scrollWidth <= el.parentNode.clientWidth));
      }
      if (process.env.PANEL_SCREENSHOT_DIR) {
        await page.locator(".grid-2").filter({ has: page.locator("#stepsRange") }).screenshot({
          path: path.join(process.env.PANEL_SCREENSHOT_DIR, `parameters-${width}.png`),
        });
      }
      await page.locator("#resetBtn").click();
      for (const [key, value] of Object.entries({steps: "24", scale: "6", cfg: "1", refStrength: "0.7", refNoise: "0.7"})) {
        assert.equal(await page.locator(`#${key}Range`).inputValue(), value);
      }
    });
  }
});

test("gallery supports pagination, originals and downloads without changing the form", async () => {
  for (const width of [1440, 320]) {
    await withPanel({ width, galleryCount: 13, wrapped: true }, async (page) => {
      await page.locator("#naiPrompt").fill("keep this prompt");
      if (width === 1440 && process.env.PANEL_SCREENSHOT_DIR) {
        await page.screenshot({
          path: path.join(process.env.PANEL_SCREENSHOT_DIR, "panel.png"),
          fullPage: true,
        });
      }
      await page.locator("#galleryBtn").click();
      await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 12);
      assert.equal(
        await page.locator(".gallery-item-prompt").first().textContent(),
        "1girl, gallery sample 1"
      );
      assert.equal(await page.locator("#galleryDialog").isVisible(), true);
      assert.equal(await page.locator("#galleryPageInfo").textContent(), "1 / 2");
      assert.equal(await page.locator("#galleryPrev").isDisabled(), true);
      await page.waitForFunction(() => document.querySelector(".gallery-image-btn img").naturalWidth > 0);
      for (const selector of ["#galleryBtn", "#galleryDialog", "#galleryClose", "#galleryNext"]) {
        const bounds = await page.locator(selector).boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= width, `${selector}: ${JSON.stringify(bounds)}`);
      }
      if (process.env.PANEL_SCREENSHOT_DIR) {
        await page.locator("#galleryDialog").screenshot({
          path: path.join(process.env.PANEL_SCREENSHOT_DIR, `gallery-${width}.png`),
        });
      }
      await page.locator(".gallery-image-btn").first().click();
      await page.locator("#galleryViewer:not(.hidden)").waitFor();
      for (const selector of [
        "#galleryBack", "#galleryDownload", "#galleryRefresh", "#galleryClose",
        "#galleryImagePrev", "#galleryImageNext",
      ]) {
        const bounds = await page.locator(selector).boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= width,
          `${selector}: ${JSON.stringify(bounds)}`);
      }
      if (process.env.PANEL_SCREENSHOT_DIR) {
        await page.locator("#galleryDialog").screenshot({
          path: path.join(process.env.PANEL_SCREENSHOT_DIR, `gallery-detail-${width}.png`),
        });
      }
      assert.equal(
        await page.locator("#galleryPrompt").textContent(),
        "1girl, full gallery prompt 1"
      );
      assert.match(await page.locator("#galleryMetaList").textContent(), /nai-diffusion-5-full/);
      assert.equal(await page.locator("#galleryImageInfo").textContent(), "1 / 13");
      assert.equal(await page.locator("#galleryImagePrev").isDisabled(), true);
      assert.equal(await page.locator("#galleryImageNext").isDisabled(), false);
      assert.match(await page.locator("#galleryHint").textContent(), /832 × 1216/);
      await page.locator("#galleryCopyPrompt").click();
      await page.waitForFunction(
        () => window.__copiedPrompt === "1girl, full gallery prompt 1"
      );
      assert.equal(await page.locator("#galleryDownload").getAttribute("download"), "nai_1.png");
      const downloadPromise = page.waitForEvent("download");
      await page.locator("#galleryDownload").click();
      const download = await downloadPromise;
      assert.equal(download.suggestedFilename(), "nai_1.png");
      await download.delete();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(
        () => document.querySelector("#galleryImageInfo").textContent === "2 / 13"
      );
      assert.equal(await page.locator("#galleryOriginal").getAttribute("alt"), "nai_2.png");
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(
        () => document.querySelector("#galleryImageInfo").textContent === "1 / 13"
      );
      await page.locator("#galleryBack").click();
      await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 12);
      assert.equal(await page.evaluate(() => window.__panelTest.calls.filter(
        call => call.endpoint.endsWith("/gallery")).length), 1);
      assert.equal(
        await page.locator('[data-gallery-name="nai_1.png"]').evaluate((button) =>
          button === document.activeElement
        ),
        true
      );
      await page.locator("#galleryNext").click();
      await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 1);
      assert.equal(await page.locator("#galleryPageInfo").textContent(), "2 / 2");
      assert.equal(await page.locator("#galleryNext").isDisabled(), true);
      await page.locator(".gallery-image-btn").click();
      await page.waitForFunction(
        () => document.querySelector("#galleryImageInfo").textContent === "13 / 13"
      );
      await page.keyboard.press("ArrowLeft");
      await page.waitForFunction(
        () => document.querySelector("#galleryImageInfo").textContent === "12 / 13"
      );
      assert.equal(await page.locator("#galleryOriginal").getAttribute("alt"), "nai_12.png");
      await page.locator("#galleryImageNext").click();
      await page.waitForFunction(
        () => document.querySelector("#galleryImageInfo").textContent === "13 / 13"
      );
      await page.locator("#galleryRefresh").click();
      await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 1);
      await page.keyboard.press("Escape");
      await page.locator("#galleryDialog").waitFor({ state: "hidden" });
      assert.equal(await page.locator("#galleryDialog").isVisible(), false);
      assert.equal(await page.locator("#naiPrompt").inputValue(), "keep this prompt");
      assert.equal(await page.locator("#galleryBtn").evaluate((button) => button === document.activeElement), true);
    });
  }
});

test("gallery supports search, applying prompt/parameters and deleting images", async () => {
  await withPanel({ galleryCount: 3, wrapped: true }, async (page) => {
    await page.locator("#galleryBtn").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 3);
    await page.locator("#gallerySearch").fill("sample 2");
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 1);
    assert.equal(
      await page.locator(".gallery-item-prompt").first().textContent(),
      "1girl, gallery sample 2"
    );
    await page.locator("#gallerySearchClear").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 3);

    await page.locator(".gallery-image-btn").first().click();
    await page.locator("#galleryViewer:not(.hidden)").waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#galleryDelete").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 2);

    await page.locator(".gallery-image-btn").first().click();
    await page.locator("#galleryViewer:not(.hidden)").waitFor();
    await page.locator("#galleryApplyPrompt").click();
    await page.locator("#galleryDialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#galleryDialog").isVisible(), false);
    assert.equal(await page.locator("#naiPrompt").inputValue(), "1girl, full gallery prompt 2");
    assert.equal(await page.locator("#model").inputValue(), "nai-diffusion-5-full");
  });
});

test("empty gallery reports history state and retries failed loads", async () => {
  await withPanel({ historyEnabled: false, galleryFailures: 1 }, async (page) => {
    await page.locator("#galleryBtn").click();
    await page.waitForFunction(() => document.querySelector("#galleryStatus").textContent.includes("读取画廊失败"));
    await page.locator("#galleryRefresh").click();
    await page.waitForFunction(() => document.querySelector("#galleryStatus").textContent === "还没有已保存的图片");
    assert.match(await page.locator("#galleryHint").textContent(), /图片历史保存已关闭/);
    assert.equal(await page.locator("#galleryPrev").isDisabled(), true);
    assert.equal(await page.locator("#galleryNext").isDisabled(), true);
    await page.locator("#galleryClose").click();
    await page.locator("#galleryDialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#galleryDialog").isVisible(), false);
  });
});

test("missing original keeps the gallery usable", async () => {
  await withPanel({ galleryCount: 1, missingGalleryImage: true }, async (page) => {
    await page.locator("#galleryBtn").click();
    await page.locator(".gallery-image-btn").click();
    await page.waitForFunction(() => document.querySelector("#galleryStatus").textContent.includes("图片已不存在"));
    assert.equal(await page.locator("#galleryDownload").isVisible(), false);
    await page.locator("#galleryBack").click();
    await page.locator(".gallery-image-btn").waitFor();
    await page.locator("#galleryClose").click();
  });
});

test("normal generation restores trial availability", async () => {
  await withPanel({}, async (page) => {
    assert.equal(await page.locator("#trialBtn").isDisabled(), false);
    await generate(page);
    assert.equal(await page.locator("#trialBtn").isDisabled(), false);
  });
});

test("generation shows only the loading state and keeps trial locked", async () => {
  await withPanel({ holdGeneration: true }, async (page) => {
    await page.locator("#naiPrompt").fill("1girl");
    await page.locator("#generateBtn").click();
    await page.waitForFunction(() => typeof window.__panelTest.releaseGeneration === "function");
    assert.equal(await page.locator("#loadingState").isVisible(), true);
    assert.equal(await page.locator("#emptyState").isVisible(), false);
    await page.locator('[data-format="openai"]').click();
    await page.locator('[data-format="direct"]').click();
    assert.equal(await page.locator("#trialBtn").isDisabled(), true);
    await page.evaluate(() => window.__panelTest.releaseGeneration());
    await page.waitForFunction(() => !document.querySelector("#generateBtn").disabled);
  });
});

test("retrying a failed trial never calls paid generation", async () => {
  await withPanel({ failTrial: true }, async (page) => {
    await page.locator("#naiPrompt").fill("1girl");
    await page.locator("#trialBtn").click();
    await page.locator("#errorState:not(.hidden)").waitFor();
    await page.waitForFunction(() => !document.querySelector("#generateBtn").disabled);
    await page.locator("#retryBtn").click();
    await page.waitForFunction(() => window.__panelTest.calls.filter(
      (call) => /\/(generate|trial_generate)$/.test(call.endpoint)
    ).length === 2);
    const endpoints = await page.evaluate(() => window.__panelTest.calls.filter(
      (call) => /\/(generate|trial_generate)$/.test(call.endpoint)
    ).map((call) => call.endpoint));
    assert.deepEqual(endpoints, ["test_panel/trial_generate", "test_panel/trial_generate"]);
  });
});

test("changing channel detaches an incompatible slot model", async () => {
  await withPanel({}, async (page) => {
    await page.locator('[data-format="openai"]').click();
    await page.locator("#slotRows .slot-row select").first().selectOption({
      label: "nai-diffusion-5-full",
    });
    await page.locator("#model").selectOption("nai-diffusion-5-curated");
    await page.locator('[data-format="direct"]').click();
    assert.equal(await page.locator("#style").inputValue(), "custom");
  });
});

test("switching to OpenAI shows the loaded service configuration", async () => {
  await withPanel({}, async (page) => {
    await page.locator('[data-format="openai"]').click();
    assert.match(await page.locator("#openaiConfigStatusText").textContent(), /http:\/\/images\.example\.invalid/);
  });
});

test("grimoire actions undo only their own insertions across searches and manual edits", async () => {
  const grimoireItems = [{ id: 1, title: "天空", clean_tags: "sky" }, { id: 2, title: "云", clean_tags: "clouds" }];
  for (const width of [320, 390, 1440]) {
    await withPanel({ width, grimoireItems }, async page => {
      const prompt = page.locator("#naiPrompt");
      const buttons = page.locator(".grimoire-item-head button");
      await prompt.fill("sky, lake");
      if (width < 500) {
        await page.setViewportSize({ width, height: 720 });
        assert.ok(await page.locator(".app-header").evaluate(el => el.offsetHeight < 135));
        assert.ok(await page.locator(".sticky-action-dock").evaluate(el => el.offsetHeight < 80));
        await page.locator('[data-target="grimQuery"]').click();
      }
      await page.locator("#grimQuery").fill("天空");
      await page.locator("#btnGrimSearch").click();
      await buttons.first().click();
      await buttons.last().click();
      assert.equal(await prompt.inputValue(), "sky, lake, sky, clouds");
      await page.locator("#btnGrimSearch").click();
      assert.equal(await buttons.first().textContent(), "撤销插入");
      await prompt.fill("blue sky, lake, sky, clouds");
      await prompt.fill("blue sky, lake, sky, clouds, sun");
      await buttons.first().click();
      assert.equal(await prompt.inputValue(), "blue sky, lake, clouds, sun");
      await buttons.last().click();
      assert.equal(await prompt.inputValue(), "blue sky, lake, sun");
      await prompt.fill("");
      await buttons.first().click();
      await buttons.last().click();
      await buttons.first().click();
      assert.equal(await prompt.inputValue(), "clouds");
      await prompt.fill("cloudy");
      assert.equal(await buttons.last().textContent(), "插入提示词");
    });
  }
});

test("grimoire search follows the panel model", async () => {
  await withPanel({}, async (page) => {
    await page.locator("#model").selectOption("nai-diffusion-5-full");
    await page.locator("#grimQuery").fill("style");
    await page.locator("#btnGrimSearch").click();
    await page.waitForFunction(() => window.__panelTest.calls.some(
      (call) => call.endpoint.endsWith("/grimoire_search")
    ));
    const body = await page.evaluate(() => window.__panelTest.calls.find(
      (call) => call.endpoint.endsWith("/grimoire_search")
    ).body);
    assert.equal(body.model, "nai-diffusion-5-full");
  });
});

test("usage breakdown names render as plain text", async () => {
  const name = '<img src="invalid" onerror="window.__unsafeName = true">';
  await withPanel({
    usage: {
      enabled: true,
      series: [],
      overall: { cost: 1 },
      breakdowns: { "7": { model: [{ name, cost: 1 }] } },
    },
  }, async (page) => {
    await page.locator("#usageBreakdown .usage-bd-item").waitFor();
    assert.equal(await page.locator("#usageBreakdown img").count(), 0);
    assert.match(await page.locator("#usageBreakdown").textContent(), /<img/);
    assert.equal(await page.evaluate(() => window.__unsafeName), undefined);
  });
});

test("reference choices and strengths survive mode and model changes per image", async () => {
  for (const width of [390, 1440]) {
    await withPanel({ width, configOverrides: {
      call_mode: "openai", openai_reference_mode: "director", openai_director_caption: "style",
      openai_director_strength: 0.81, openai_vibe_strength: 0.42,
    } }, async (page) => {
      const mode = page.locator("#refMode");
      const rows = page.locator("#refGrid .ref-item");
      const sliders = rows.getByRole("slider");
      const numbers = rows.getByRole("spinbutton");
      await page.locator("#refFile").setInputFiles(["a.png", "b.png", "c.png"].map(name => ({ name, mimeType: "image/png", buffer: png })));
      await rows.nth(2).waitFor();
      assert.equal(await rows.getByRole("radio", { name: "仅画风", checked: true }).count(), 3);
      await rows.nth(0).getByRole("radio", { name: "角色和画风" }).check();
      await rows.nth(1).getByRole("radio", { name: "仅角色" }).check();
      await sliders.first().press("ArrowRight");
      assert.equal(await numbers.first().inputValue(), "0.82");
      await numbers.nth(1).fill("0");
      assert.equal(await sliders.nth(1).inputValue(), "0");
      await mode.selectOption("vibe");
      assert.equal(await rows.getByRole("radio").count(), 0);
      assert.equal(await sliders.first().inputValue(), "0.42");
      await numbers.first().fill("0.24");
      await mode.selectOption("img2img");
      assert.equal(await sliders.count(), 0);
      await mode.selectOption("vibe");
      assert.equal(await sliders.first().inputValue(), "0.24");
      await page.getByRole("button", { name: "全局启用", exact: true }).click();
      await page.waitForFunction(() => document.querySelector("#model").value === "nai-diffusion-5-full");
      assert.equal(await mode.inputValue(), "director");
      assert.equal(await sliders.first().getAttribute("max"), "5");
      await numbers.nth(2).fill("3.25");
      await page.locator("#model").selectOption("nai-diffusion-4-5-full");
      assert.equal(await sliders.nth(2).inputValue(), "1");
      assert.equal(await sliders.nth(2).getAttribute("max"), "1");
      await page.locator("#model").selectOption("nai-diffusion-5-full");
      assert.equal(await numbers.nth(2).inputValue(), "3.25");
      if (process.env.PANEL_SCREENSHOT_DIR) {
        await rows.first().screenshot({path: path.join(process.env.PANEL_SCREENSHOT_DIR, `reference-${width}.png`)});
      }
      const body = await generate(page);
      assert.deepEqual(body.director_captions, ["character&style", "character", "style"]);
      assert.deepEqual(body.reference_strengths, [0.82, 0, 3.25]);
    });
  }
});

test("img2img sends only global strength and noise from sliders", async () => {
  await withPanel({ cache: { callFormat: "openai", refMode: "img2img", refStrength: "0.57", refNoise: "0.21" } }, async page => {
    await page.locator("#refFile").setInputFiles({name: "base.png", mimeType: "image/png", buffer: png});
    await page.locator(".ref-item").waitFor();
    await page.locator("#refStrengthRange").press("ArrowRight");
    await page.locator("#refNoiseRange").press("Home");
    const body = await generate(page);
    assert.equal(body.strength, 0.58);
    assert.equal(body.noise, 0);
    assert.equal(body.reference_strengths, undefined);
    assert.equal(body.director_captions, undefined);
  });
});

test("character and reference controls remain inside a 320px panel", async () => {
  await withPanel({ width: 320 }, async (page) => {
    await page.locator('[data-format="openai"]').click();
    await page.locator("#charAdd").click();
    await page.locator("#refMode").selectOption("director");
    await page.locator("#refFile").setInputFiles({
      name: "reference.png", mimeType: "image/png", buffer: png,
    });
    await page.locator("#refGrid .ref-item").waitFor();
    assert.equal(await page.locator("#refGrid").getByRole("radio").count(), 3);
    for (const selector of [".char-prompt", ".char-coord", ".char-remove", ".ref-choices span", ".ref-strength input", ".ref-item-remove"]) {
      for (const element of await page.locator(selector).all()) {
        const bounds = await element.boundingBox();
        const minWidth = selector.startsWith(".ref-") && selector !== ".ref-item-remove" ? 44
          : selector === ".char-prompt" ? 120 : 20;
        assert(bounds.width >= minWidth && bounds.x >= 0 && bounds.x + bounds.width <= 320, `${selector}: ${JSON.stringify(bounds)}`);
      }
    }
    if (process.env.PANEL_SCREENSHOT_DIR) {
      await page.locator(".app-header").evaluate((header) => { header.style.visibility = "hidden"; });
      await page.locator("#charListWrap").screenshot({
        path: path.join(process.env.PANEL_SCREENSHOT_DIR, "characters-mobile.png"),
      });
      await page.locator("#refUploadWrap").screenshot({
        path: path.join(process.env.PANEL_SCREENSHOT_DIR, "references-mobile.png"),
      });
    }
  });
});

test("call_mode=openai initializes accurate Starbridge header status and survives reset", async () => {
  await withPanel({
    enabled: false,
    wrapped: true,
    configOverrides: {
      call_mode: "openai",
      image_gen_key: "未配置",
      base_url: "https://nai.sta1n.cn",
      openai_available: true,
      openai_api_base_url: "https://api.starbridge.zone",
      openai_api_model: "nai-diffusion-5-curated",
      openai_reference_mode: "director",
      openai_channels: [
        {
          id: "primary",
          slot_label: "渠道 1",
          name: "星桥",
          base_url: "https://api.starbridge.zone",
          configured: true,
          has_key: true,
          is_active: true,
        },
      ],
    },
  }, async (page) => {
    assert.equal(await page.locator('[data-format="openai"]').evaluate((el) => el.classList.contains("active")), true);
    assert.deepEqual(await page.locator(".format-toggle-label").allTextContents(), ["sta1n 协议", "NovelAI 协议"]);
    const tokenText = await page.locator("#tokenBadge").textContent();
    assert.match(tokenText, /API KEY: 已就绪/);
    assert.match(tokenText, /星桥/);
    assert.equal(await page.locator("#tokenBadge").evaluate((el) => el.classList.contains("badge-success")), true);
    assert.equal(await page.locator("#baseUrlBadge").textContent(), "https://api.starbridge.zone");
    assert.match(await page.locator("#headerEndpointSub").textContent(), /API\.STARBRIDGE\.ZONE/);
    assert.equal(await page.locator("#model").inputValue(), "nai-diffusion-5-curated");

    // Switching to direct mode updates header badges to direct token status
    await page.locator('[data-format="direct"]').click();
    assert.match(await page.locator("#tokenBadge").textContent(), /sta1n TOKEN: 未配置/);
    assert.equal(await page.locator("#baseUrlBadge").textContent(), "https://nai.sta1n.cn");

    // Reset must return to configured call_mode ("openai"), NOT force "direct"
    await page.locator("#resetBtn").click();
    assert.equal(await page.locator('[data-format="openai"]').evaluate((el) => el.classList.contains("active")), true);
    assert.match(await page.locator("#tokenBadge").textContent(), /API KEY: 已就绪/);
    assert.equal(await page.locator("#size").inputValue(), "832x1216");
  });
});

test("OpenAI mode hides direct (-8) costs, aligns samplers, and enforces V5 compatibility rules", async () => {
  await withPanel({
    enabled: false,
    configOverrides: {
      call_mode: "openai",
      openai_api_model: "nai-diffusion-5-full",
      openai_reference_mode: "vibe",
    },
  }, async (page) => {
    const openaiSizeLabels = await page.locator("#size option").evaluateAll((opts) => opts.map((o) => o.textContent));
    assert(openaiSizeLabels.every((label) => !/\(-\d+/.test(label)), JSON.stringify(openaiSizeLabels));

    const openaiSamplers = await page.locator("#sampler option").evaluateAll((opts) => opts.map((o) => o.value));
    assert(!openaiSamplers.includes("ddim"));
    assert(openaiSamplers.includes("k_dpm_2") && openaiSamplers.includes("k_lms"));

    // V5 locks noiseSchedule to karras and disables vibe ref mode
    assert.equal(await page.locator("#noiseSchedule").inputValue(), "karras");
    assert.equal(await page.locator('#noiseSchedule option[value="native"]').evaluate((o) => o.disabled), true);
    assert.equal(await page.locator('#refMode option[value="vibe"]').evaluate((o) => o.disabled), true);
    assert.equal(await page.locator("#refMode").inputValue(), "director");
    assert.equal(await page.locator("#v5CompatNotice").isVisible(), true);

    // Pure text2img still succeeds on V5 with 0 reference images
    const body = await generate(page);
    assert.equal(body.model, "nai-diffusion-5-full");
    assert.equal(body.noise_schedule, "karras");

    // Switching back to direct mode shows explicit "点" cost unit and restores ddim
    await page.locator('[data-format="direct"]').click();
    const directSizeLabels = await page.locator("#size option").evaluateAll((opts) => opts.map((o) => o.textContent));
    assert(directSizeLabels.some((label) => /点\)/.test(label)), JSON.stringify(directSizeLabels));
    const directSamplers = await page.locator("#sampler option").evaluateAll((opts) => opts.map((o) => o.value));
    assert(directSamplers.includes("ddim"));
    assert.equal(await page.locator("#v5CompatNotice").isVisible(), false);
  });
});

test("Endfield contrast, .btn styling, zero sticky header overlap, and sticky action dock hold", async () => {
  await withPanel({
    width: 1440,
    grimoireItems: [
      {
        title: "死库水",
        volume: "第一卷",
        category: "服装",
        model_ver: "NAI5",
        clean_tags: "school swimsuit, navy blue, athletic",
      },
    ],
  }, async (page) => {
    await page.locator("#grimQuery").fill("死库水");
    await page.locator("#btnGrimSearch").click();
    await page.locator(".grimoire-item").first().waitFor();

    const audit = await page.evaluate(() => {
      const parseRgb = (cssColor) => {
        const m = cssColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [255, 255, 255];
      };
      const lum = ([r, g, b]) => {
        const lin = [r, g, b].map((c) => {
          const v = c / 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
      };
      const contrast = (fg, bg) => {
        const l1 = lum(parseRgb(fg));
        const l2 = lum(parseRgb(bg));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };

      const grimCard = document.querySelector(".grimoire-item");
      const grimTitle = document.querySelector(".grimoire-item-title");
      const grimMeta = document.querySelector(".grimoire-item-meta");
      const grimBg = getComputedStyle(grimCard).backgroundColor;

      const header = document.querySelector(".app-header");
      const resultCard = document.querySelector(".result-card");
      const actionDock = document.querySelector(".action-bar-container");
      const activeFmt = document.querySelector(".format-toggle-btn.active");
      const saveSlotBtn = document.querySelector("#btnSlotSave");
      const grimBtn = document.querySelector("#btnGrimSearch");

      return {
        titleContrast: contrast(getComputedStyle(grimTitle).color, grimBg),
        metaContrast: contrast(getComputedStyle(grimMeta).color, grimBg),
        headerHeight: header.getBoundingClientRect().height,
        resultCardTop: parseFloat(getComputedStyle(resultCard).top),
        dockPosition: getComputedStyle(actionDock).position,
        activeFmtBorder: getComputedStyle(activeFmt).borderColor,
        activeFmtShadow: getComputedStyle(activeFmt).boxShadow,
        saveBtnCursor: getComputedStyle(saveSlotBtn).cursor,
        saveBtnFlexGrow: getComputedStyle(saveSlotBtn).flexGrow,
        grimBtnFlexGrow: getComputedStyle(grimBtn).flexGrow,
      };
    });

    assert(audit.titleContrast >= 7.0, `Expected grimoire title contrast >= 7.0, got ${audit.titleContrast}`);
    assert(audit.metaContrast >= 4.5, `Expected grimoire meta contrast >= 4.5, got ${audit.metaContrast}`);
    assert(audit.resultCardTop >= audit.headerHeight, `Sticky monitor overlaps header: ${JSON.stringify(audit)}`);
    assert.equal(audit.dockPosition, "sticky");
    assert.equal(audit.activeFmtBorder, "rgba(11, 110, 117, 0.32)");
    assert(audit.activeFmtShadow.includes("rgb(20, 208, 208)"), `Expected cyan inset bar, got ${audit.activeFmtShadow}`);
    assert.equal(audit.saveBtnCursor, "pointer");
    assert.equal(audit.saveBtnFlexGrow, "0");
    assert.equal(audit.grimBtnFlexGrow, "0");
  });
});

test("quick negative prompt UC drawer syncs bidirectionally with #negative", async () => {
  await withPanel({}, async (page) => {
    await page.locator("#promptUcDrawer summary").click();
    await page.locator("#quickNegative").fill("lowres, extra fingers, watermark");
    assert.equal(await page.locator("#negative").inputValue(), "lowres, extra fingers, watermark");
    assert.equal(await page.locator("#quickNegativeBadge").textContent(), "已填 3 词");

    const body = await generate(page);
    assert.equal(body.negative, "lowres, extra fingers, watermark");

    await page.locator("#quickClearNegative").click();
    assert.equal(await page.locator("#quickNegative").inputValue(), "");
    assert.equal(await page.locator("#negative").inputValue(), "");
    assert.equal(await page.locator("#quickNegativeBadge").textContent(), "默认系统词集");
  });
});

test("upgraded lightbox supports keyboard nav/Esc and result card sends image to references", async () => {
  await withPanel({ generateCount: 2 }, async (page) => {
    await generate(page);
    await page.locator(".result-item img").first().click();
    await page.locator(".lightbox").waitFor();
    assert.equal(await page.locator(".lightbox-counter").textContent(), "1 / 2");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator(".lightbox-counter").textContent(), "2 / 2");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.locator(".lightbox-counter").textContent(), "1 / 2");
    await page.keyboard.press("Escape");
    await page.locator(".lightbox").waitFor({ state: "detached" });
    assert.equal(await page.locator(".lightbox").count(), 0);

    // One-click send generated image to OpenAI reference images
    await page.locator(".result-item-action-ref").first().click({ force: true });
    assert.equal(await page.locator('[data-format="openai"]').evaluate((el) => el.classList.contains("active")), true);
    await page.locator("#refGrid .ref-item").first().waitFor();
    assert.equal(await page.locator("#refCountTag").textContent(), "1 / 8");
  });
});

test("contour engine respects prefers-reduced-motion and pauses during gallery overlay", async () => {
  await withPanel({ reducedMotion: true }, async (page) => {
    const startFrames = await page.evaluate(() => window.__endfieldContour.frameCount);
    const reduced = await page.evaluate(() => window.__endfieldContour.reducedMotion);
    assert.equal(reduced, true);
    assert.equal(startFrames, 1);
    await page.waitForTimeout(250);
    const afterFrames = await page.evaluate(() => window.__endfieldContour.frameCount);
    assert.equal(afterFrames, startFrames);
  });

  await withPanel({ galleryCount: 2 }, async (page) => {
    await page.locator("#galleryBtn").click();
    await page.locator("#galleryDialog[open]").waitFor();
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.__endfieldContour.paused), true);
    await page.locator("#galleryClose").click();
  });
});

test("gallery source filter, companion badge, and use-as-reference work cleanly", async () => {
  await withPanel({
    galleryCount: 3,
    gallerySources: ["companion", "", "companion"],
    wrapped: true,
  }, async (page) => {
    await page.locator("#galleryBtn").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 3);
    assert.equal(await page.locator("#gallerySourceFilter").isVisible(), true);
    assert.equal(await page.locator(".gallery-source-badge").count(), 2);
    assert.equal(await page.locator("#galleryCountBadge").textContent(), "3");

    await page.locator('#gallerySourceFilter [data-source="companion"]').click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 2);

    // Switching to standard keeps the filter bar visible even when returned items have empty source
    await page.locator('#gallerySourceFilter [data-source="standard"]').click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 1);
    assert.equal(await page.locator("#gallerySourceFilter").isVisible(), true);

    await page.locator('#gallerySourceFilter [data-source="companion"]').click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 2);

    await page.locator(".gallery-image-btn").first().click();
    await page.locator("#galleryViewer:not(.hidden)").waitFor();
    assert.match(await page.locator("#galleryMetaList").textContent(), /来源: 陪伴生图/);

    await page.locator("#galleryUseAsRef").click();
    await page.locator("#galleryDialog").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#galleryDialog").isVisible(), false);
    assert.equal(await page.locator('[data-format="openai"]').evaluate((el) => el.classList.contains("active")), true);
    await page.locator("#refGrid .ref-item").first().waitFor();
  });
});

test("cross-stack gallery contract matches source support before and after search", async () => {
  const realPayload = tryQueryRealPythonGallery();
  const scenarios = [
    { name: "main-schema-no-source", supportsSource: false, settings: { galleryCount: 2, omitGallerySource: true, wrapped: true } },
    ...(realPayload
      ? [{ name: "live-python-gallery_service", supportsSource: true, settings: { realGalleryPayload: realPayload, wrapped: true } }]
      : []),
  ];

  for (const scenario of scenarios) {
    await withPanel(scenario.settings, async (page) => {
      assert.equal(await page.locator("#gallerySourceFilter").evaluate((el) => el.classList.contains("hidden")), true);
      await page.locator("#galleryBtn").click();
      await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 2);
      assert.equal(
        await page.locator("#gallerySourceFilter").isVisible(),
        scenario.supportsSource,
        `${scenario.name}: unexpected source filter visibility`
      );
      const galleryCalls = await page.evaluate(() =>
        window.__panelTest.calls.filter((call) => call.endpoint.endsWith("/gallery"))
      );
      assert(galleryCalls.length >= 1);
      for (const call of galleryCalls) {
        assert.equal(
          Object.prototype.hasOwnProperty.call(call.body, "source"),
          false,
          `${scenario.name}: must not send unsupported source param: ${JSON.stringify(call.body)}`
        );
      }
      await page.locator("#gallerySearch").fill("sample 1");
      await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 1);
      assert.equal(await page.locator("#gallerySourceFilter").isVisible(), scenario.supportsSource);
      await page.locator("#galleryClose").click();
    });
  }
});

test("cross-stack gallery contract activates source filter when backend declares source support", async () => {
  await withPanel({
    galleryCount: 2,
    omitGallerySource: true,
    galleryResponseExtra: { source: "" },
    wrapped: true,
  }, async (page) => {
    await page.locator("#galleryBtn").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 2);
    assert.equal(await page.locator("#gallerySourceFilter").isVisible(), true);
    await page.locator('#gallerySourceFilter [data-source="companion"]').click();
    await page.waitForFunction(() =>
      window.__panelTest.calls.some(
        (call) => call.endpoint.endsWith("/gallery") && call.body.source === "companion"
      )
    );
    await page.locator("#galleryClose").click();
  });
});

test("panel keeps cyan selection indicators and distinguishes primary from secondary actions", async () => {
  await withPanel({
    width: 1440,
    galleryCount: 2,
    gallerySources: ["companion", "panel"],
    generateCount: 2,
    wrapped: true,
    configOverrides: {
      call_mode: "openai",
      openai_available: true,
      openai_api_base_url: "https://api.starbridge.zone",
      openai_api_model: "nai-diffusion-5-full",
      openai_channels: [
        {
          id: "primary",
          slot_label: "渠道 1",
          name: "星桥",
          base_url: "https://api.starbridge.zone",
          configured: true,
          has_key: true,
          is_active: true,
        },
      ],
    },
  }, async (page) => {
    // Read settled colors, not a frame in the middle of a hover or selection transition.
    await page.addStyleTag({ content: '* { transition: none !important; }' });
    const parseRgba = (cssColor) => {
      const m = String(cssColor || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : [255, 255, 255, 1];
    };
    const isSolidBlack = (cssColor) => {
      const [r, g, b, a] = parseRgba(cssColor);
      return a >= 0.7 && r <= 40 && g <= 40 && b <= 45;
    };
    const isSignalYellow = (cssColor) => {
      const [r, g, b, a] = parseRgba(cssColor);
      return a >= 0.7 && r >= 230 && g >= 210 && b <= 40;
    };

    // Main page elements (Items #1, #2, #6, #7 + CTA check)
    const mainStyles = await page.evaluate(() => {
      const pick = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, color: s.color, border: s.borderColor, shadow: s.boxShadow };
      };
      return {
        cardNumBox: pick(".card-num-box"),
        cardNumber: pick(".card-number"),
        galleryEntry: pick("#galleryBtn"),
        compatTag: pick(".compat-notice-tag"),
        formatActive: pick(".format-toggle-btn.active"),
        channelActive: pick(".channel-toggle-btn.active"),
        generateBtn: pick("#generateBtn"),
        tokenBadge: pick("#tokenBadge"),
        slotSaveBtn: pick("#btnSlotSave"),
        grimSearchBtn: pick("#btnGrimSearch"),
      };
    });

    assert(!isSolidBlack(mainStyles.cardNumBox.bg), `Item #1 card-num-box must not be black: ${mainStyles.cardNumBox.bg}`);
    assert.equal(mainStyles.cardNumber.color, "rgb(8, 91, 97)");
    assert(!isSolidBlack(mainStyles.galleryEntry.bg), `Item #2 galleryBtn must not be black: ${mainStyles.galleryEntry.bg}`);
    assert(!isSolidBlack(mainStyles.compatTag.bg), `Item #6 compat-notice-tag must not be black: ${mainStyles.compatTag.bg}`);
    assert.equal(mainStyles.compatTag.color, "rgb(8, 91, 97)");
    assert.equal(mainStyles.formatActive.border, "rgba(11, 110, 117, 0.32)");
    assert(mainStyles.formatActive.shadow.includes("rgb(20, 208, 208)"));
    assert.equal(mainStyles.channelActive.border, "rgba(11, 110, 117, 0.32)");
    assert(mainStyles.channelActive.shadow.includes("rgb(20, 208, 208)"));

    // Decorative badges can share the accent; secondary actions must stay distinct.
    assert(isSignalYellow(mainStyles.generateBtn.bg), `Primary CTA should keep signal yellow: ${mainStyles.generateBtn.bg}`);
    for (const key of ["tokenBadge", "slotSaveBtn", "grimSearchBtn"]) {
      assert(!isSignalYellow(mainStyles[key].bg), `${key} must not use signal yellow: ${mainStyles[key].bg}`);
    }

    // Gallery elements (Items #3 & #4)
    await page.locator("#galleryBtn").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 2);
    await page.locator('#gallerySourceFilter [data-source="companion"]').click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 1);
    const galleryStyles = await page.evaluate(() => {
      const activeBtn = document.querySelector(".gallery-source-btn.is-active");
      const badge = document.querySelector(".gallery-source-badge");
      return {
        filterActive: {
          bg: getComputedStyle(activeBtn).backgroundColor,
          color: getComputedStyle(activeBtn).color,
          border: getComputedStyle(activeBtn).borderColor,
        },
        sourceBadge: {
          bg: getComputedStyle(badge).backgroundColor,
          color: getComputedStyle(badge).color,
          border: getComputedStyle(badge).borderColor,
        },
      };
    });
    assert(!isSolidBlack(galleryStyles.filterActive.bg), `Item #3 active filter must not be black: ${galleryStyles.filterActive.bg}`);
    assert.equal(galleryStyles.filterActive.color, "rgb(8, 91, 97)");
    assert(!isSolidBlack(galleryStyles.sourceBadge.bg), `Item #4 source badge must not be black: ${galleryStyles.sourceBadge.bg}`);
    assert.equal(galleryStyles.sourceBadge.color, "rgb(8, 91, 97)");
    await page.locator("#galleryClose").click();

    // Lightbox close button (Item #5)
    await generate(page);
    await page.locator(".result-item img").first().click();
    await page.locator(".lightbox-close").waitFor();
    const lbCloseBg = await page.locator(".lightbox-close").evaluate((el) => getComputedStyle(el).backgroundColor);
    assert(!isSolidBlack(lbCloseBg), `Item #5 lightbox-close must not be black: ${lbCloseBg}`);
    await page.keyboard.press("Escape");
  });
});

test("sticky action dock clearance prevents overlapping DIRECTIVES_ENCODING and last form card", async () => {
  for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await withPanel({
      width: vp.width,
      configOverrides: {
        call_mode: "openai",
        openai_available: true,
        openai_api_base_url: "https://api.starbridge.zone",
        openai_api_model: "nai-diffusion-5-full",
      },
    }, async (page) => {
      await page.setViewportSize(vp);
      await page.waitForTimeout(100);

      // Verify bottom padding exceeds sticky dock height
      const clearance = await page.evaluate(() => {
        const main = document.querySelector(".app-main");
        const dock = document.querySelector(".sticky-action-dock");
        return {
          paddingBottom: parseFloat(getComputedStyle(main).paddingBottom),
          dockHeight: dock.getBoundingClientRect().height,
        };
      });
      assert(
        clearance.paddingBottom > clearance.dockHeight,
        `Viewport ${vp.width}x${vp.height}: paddingBottom (${clearance.paddingBottom}) must exceed dockHeight (${clearance.dockHeight})`
      );

      // Scrolling DIRECTIVES_ENCODING card into view must leave zero overlap with sticky dock
      const directivesGeom = await page.evaluate(() => {
        const card = Array.from(document.querySelectorAll(".config-section > .card"))[1];
        card.scrollIntoView({ block: "end", behavior: "instant" });
        const dock = document.querySelector(".sticky-action-dock");
        return {
          cardBottom: card.getBoundingClientRect().bottom,
          dockTop: dock.getBoundingClientRect().top,
        };
      });
      assert(
        directivesGeom.cardBottom <= directivesGeom.dockTop + 0.5,
        `Viewport ${vp.width}x${vp.height}: DIRECTIVES_ENCODING overlaps dock: ${JSON.stringify(directivesGeom)}`
      );

      // Scrolling last form card (02 SPEC / V5 SPEC) into view must leave zero overlap with sticky dock
      const lastCardGeom = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll(".config-section > .card"));
        const lastCard = cards[cards.length - 1];
        lastCard.scrollIntoView({ block: "end", behavior: "instant" });
        const dock = document.querySelector(".sticky-action-dock");
        return {
          cardBottom: lastCard.getBoundingClientRect().bottom,
          dockTop: dock.getBoundingClientRect().top,
        };
      });
      assert(
        lastCardGeom.cardBottom <= lastCardGeom.dockTop + 0.5,
        `Viewport ${vp.width}x${vp.height}: last form card overlaps dock: ${JSON.stringify(lastCardGeom)}`
      );
    });
  }
});

test("character rows follow model limit (V4.5=6, V5=22) without losing typed rows on model toggle", async () => {
  const cachedEight = Array.from({ length: 8 }, (_, idx) => ({
    prompt: `char ${idx + 1}`,
    x: 0.5,
    y: 0.5,
  }));

  await withPanel({
    enabled: false,
    wrapped: true,
    config: {
      call_mode: "openai",
      openai_available: true,
      openai_api_base_url: "https://api.starbridge.zone",
      openai_api_model: "nai-diffusion-5-full",
    },
    cache: {
      callFormat: "openai",
      model: "nai-diffusion-5-full",
      size: "1024x1024",
      characters: cachedEight,
    },
  }, async (page) => {
    // V5 restores all 8 cached rows and allows adding more up to 22
    assert.equal(await page.locator("#model").inputValue(), "nai-diffusion-5-full");
    assert.equal(await page.locator("#charList .char-row").count(), 8);
    assert.equal(await page.locator("#charAdd").isDisabled(), false);
    assert.match(await page.locator("#charLimitHint").textContent(), /22/);

    const v5Body = await generate(page);
    assert.equal(v5Body.characters.length, 8);

    // Switching to V4.5 disables #charAdd and caps submission to 6 while keeping DOM rows intact
    await page.locator("#model").selectOption("nai-diffusion-4-5-full");
    await page.locator("#variety").selectOption("on");
    assert.equal(await page.locator("#charList .char-row").count(), 8);
    assert.equal(await page.locator("#charAdd").isDisabled(), true);
    assert.match(await page.locator("#charLimitHint").textContent(), /最多 6 个/);

    await page.evaluate(() => { window.__panelTest.calls.length = 0; });
    const v4Body = await generate(page);
    assert.equal(v4Body.variety, true);
    assert.equal(v4Body.characters.length, 6);

    // Switching back to V5 re-enables #charAdd and restores sending all 8 rows
    await page.locator("#model").selectOption("nai-diffusion-5-full");
    assert.equal(await page.locator("#charAdd").isDisabled(), false);
    await page.evaluate(() => { window.__panelTest.calls.length = 0; });
    const v5RestoredBody = await generate(page);
    assert.equal(await page.locator("#variety").isVisible(), false);
    assert.equal(v5RestoredBody.variety, undefined);
    assert.equal(v5RestoredBody.characters.length, 8);

    // Adding up to 22 disables #charAdd on V5
    for (let i = 8; i < 22; i++) {
      await page.locator("#charAdd").click();
    }
    assert.equal(await page.locator("#charList .char-row").count(), 22);
    assert.equal(await page.locator("#charAdd").isDisabled(), true);
  });
});

test("VQA polish: sticky header/dock/monitor, modal scroll-lock, select chevrons, zero-CLS gallery copy, WCAG contrast, concentric radii & ergonomics", async () => {
  const result = spawnSync(process.env.PYTHON || "python", ["-c", `
import json
from panel_settings import describe_settings
schema = json.load(open('_conf_schema.json', encoding='utf-8'))
print(json.dumps(describe_settings(schema, {'image_gen_key':'private'}, '42')))
`], { cwd: repoRoot, encoding: "utf8" });
  const pluginSettings = JSON.parse(result.stdout);

  // Desktop 1440x900 audit
  await withPanel({
    width: 1440,
    galleryCount: 3,
    gallerySources: ["companion", "panel", "companion"],
    generateCount: 1,
    pluginSettings,
    wrapped: true,
    configOverrides: {
      call_mode: "direct",
      openai_available: true,
      openai_api_base_url: "https://api.starbridge.zone",
      openai_api_model: "nai-diffusion-4-5-full",
      openai_reference_mode: "director",
    },
    grimoireItems: [
      {
        title: "水手服",
        volume: "第一卷",
        category: "服装",
        model_ver: "NAI4.5",
        clean_tags: "serafuku, pleated skirt",
      },
    ],
  }, async (page) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(100);

    // #10: Manual switch direct -> openai syncs openai_reference_mode when !hasCachedRefMode
    await page.locator('[data-format="openai"]').click();
    assert.equal(await page.locator("#refMode").inputValue(), "director");

    // #3: Main panel selects render SVG chevron background-image (not wiped by .acrylic-input)
    const selectCheck = await page.evaluate(() => {
      const selects = ["#sampler", "#size", "#noiseSchedule", "#model", "#count", "#refMode"];
      return selects.map((sel) => {
        const el = document.querySelector(sel);
        const s = getComputedStyle(el);
        return { sel, appearance: s.appearance, bgImg: s.backgroundImage };
      });
    });
    for (const item of selectCheck) {
      assert.equal(item.appearance, "none", `${item.sel} appearance`);
      assert(item.bgImg.includes("data:image/svg+xml"), `${item.sel} missing chevron: ${item.bgImg}`);
    }

    // #2 & #4: Scrolling down keeps .result-card sticky in view AND .sticky-action-dock pinned across Card 03
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(60);
    const stickyMid = await page.evaluate(() => ({
      scrollY: window.scrollY,
      headerTop: document.querySelector(".app-header").getBoundingClientRect().top,
      resultTop: document.querySelector(".result-card").getBoundingClientRect().top,
      dockBottom: document.querySelector(".sticky-action-dock").getBoundingClientRect().bottom,
    }));
    assert(Math.abs(stickyMid.headerTop) <= 1, `Header drifted on scroll: ${JSON.stringify(stickyMid)}`);
    assert(stickyMid.resultTop >= 80 && stickyMid.resultTop <= 150, `Desktop result-card not sticky: ${JSON.stringify(stickyMid)}`);
    assert(stickyMid.dockBottom <= 900 && stickyMid.dockBottom >= 860, `Action dock detached mid-scroll: ${JSON.stringify(stickyMid)}`);

    // #1: Opening #settingsDialog while scrolled must NOT vanish sticky header or action dock
    await page.locator("#settingsBtn").click();
    await page.locator("#settingsDialog[open]").waitFor();
    await page.waitForTimeout(240);
    const duringSettings = await page.evaluate(() => {
      const dlg = document.querySelector("#settingsDialog");
      const sw = document.querySelector(".setting-switch");
      const sel = document.querySelector("#settingsDialog .select");
      return {
        headerTop: document.querySelector(".app-header").getBoundingClientRect().top,
        dockBottom: document.querySelector(".sticky-action-dock").getBoundingClientRect().bottom,
        dlgRadius: parseFloat(getComputedStyle(dlg).borderTopLeftRadius),
        dlgTrans: getComputedStyle(dlg).transitionDuration,
        swTrans: sw ? getComputedStyle(sw).transitionDuration : "",
        selBgImg: sel ? getComputedStyle(sel).backgroundImage : "",
      };
    });
    assert(Math.abs(duringSettings.headerTop) <= 1, `Header vanished on settingsDialog open: ${JSON.stringify(duringSettings)}`);
    assert(duringSettings.dockBottom <= 900 && duringSettings.dockBottom >= 860, `Dock vanished on settingsDialog open: ${JSON.stringify(duringSettings)}`);
    assert.equal(duringSettings.dlgRadius, 20);
    assert(duringSettings.dlgTrans !== "0s", `Dialog missing animation: ${duringSettings.dlgTrans}`);
    if (duringSettings.swTrans) assert(duringSettings.swTrans !== "0s", `Switch missing animation: ${duringSettings.swTrans}`);
    if (duringSettings.selBgImg) assert(duringSettings.selBgImg.includes("data:image/svg+xml"), `Settings select missing chevron: ${duringSettings.selBgImg}`);

    // #8: Clicking #settingsDialog backdrop closes it cleanly while preserving column flex & DOM mid-fade
    await page.mouse.click(5, 5);
    await page.waitForTimeout(40);
    const settingsMidFade = await page.evaluate(() => ({
      flexDir: getComputedStyle(document.querySelector("#settingsDialog")).flexDirection,
      fieldSections: document.querySelector("#settingsFields").childElementCount,
    }));
    assert.equal(settingsMidFade.flexDir, "column", `settingsDialog flipped flex-direction mid-fade: ${JSON.stringify(settingsMidFade)}`);
    assert(settingsMidFade.fieldSections > 0, `settingsDialog cleared DOM prematurely mid-fade: ${JSON.stringify(settingsMidFade)}`);
    await page.locator("#settingsDialog").waitFor({ state: "hidden" });
    await page.waitForTimeout(40);
    assert.equal(await page.locator("#settingsFields").evaluate((el) => el.childElementCount), 0);

    // #6: Gallery copy button causes 0px vertical CLS on #galleryViewer & shows inline feedback
    await page.locator("#galleryBtn").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 3);
    await page.waitForTimeout(250); // wait for 200ms dialog entrance animation to settle
    await page.locator(".gallery-image-btn").first().click();
    await page.locator("#galleryViewer:not(.hidden)").waitFor();
    const viewerBefore = await page.evaluate(() => ({
      viewerTop: document.querySelector("#galleryViewer").getBoundingClientRect().top,
      promptTop: document.querySelector("#galleryPrompt").getBoundingClientRect().top,
    }));
    await page.locator("#galleryCopyPrompt").click();
    await page.waitForFunction(() => document.querySelector("#galleryCopyPrompt").textContent.includes("已复制"));
    const viewerAfter = await page.evaluate(() => ({
      viewerTop: document.querySelector("#galleryViewer").getBoundingClientRect().top,
      promptTop: document.querySelector("#galleryPrompt").getBoundingClientRect().top,
      statusHidden: document.querySelector("#galleryStatus").classList.contains("hidden"),
    }));
    assert.equal(viewerAfter.statusHidden, true);
    assert(Math.abs(viewerAfter.viewerTop - viewerBefore.viewerTop) < 0.5, `Gallery copy shifted viewer vertically: ${JSON.stringify({ viewerBefore, viewerAfter })}`);
    assert(Math.abs(viewerAfter.promptTop - viewerBefore.promptTop) < 0.5, `Gallery copy wrapped prompt header: ${JSON.stringify({ viewerBefore, viewerAfter })}`);
    await page.locator("#galleryClose").click();
    await page.waitForTimeout(40);
    const galleryMidFade = await page.evaluate(() => ({
      flexDir: getComputedStyle(document.querySelector("#galleryDialog")).flexDirection,
      hasOriginalSrc: Boolean(document.querySelector("#galleryOriginal").getAttribute("src")),
    }));
    assert.equal(galleryMidFade.flexDir, "column", `galleryDialog flipped flex-direction mid-fade: ${JSON.stringify(galleryMidFade)}`);
    assert.equal(galleryMidFade.hasOriginalSrc, true, `galleryDialog cleared image prematurely mid-fade: ${JSON.stringify(galleryMidFade)}`);
    await page.locator("#galleryDialog").waitFor({ state: "hidden" });
    await page.waitForTimeout(40);
    assert.equal(await page.locator("#galleryOriginal").evaluate((el) => el.hasAttribute("src")), false);

    // #7: Real effective-BG WCAG AA (>= 4.5:1) contrast checks on badges, cost warning, brackets, pulse dot
    await page.locator('[data-format="direct"]').click();
    await page.locator("#size").selectOption("2K竖图");
    await page.locator("#steps").fill("36");
    await page.locator("#steps").dispatchEvent("input");
    const wcagAudit = await page.evaluate(() => {
      const parseRgba = (c) => {
        const m = String(c || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : [0, 0, 0, 0];
      };
      const effectiveBg = (el) => {
        const layers = [];
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const rgba = parseRgba(getComputedStyle(cur).backgroundColor);
          if (rgba[3] > 0) layers.push(rgba);
          cur = cur.parentElement;
        }
        let rgb = [236, 236, 230];
        for (let i = layers.length - 1; i >= 0; i--) {
          const [r, g, b, a] = layers[i];
          rgb = [
            Math.round(r * a + rgb[0] * (1 - a)),
            Math.round(g * a + rgb[1] * (1 - a)),
            Math.round(b * a + rgb[2] * (1 - a)),
          ];
        }
        return rgb;
      };
      const lum = ([r, g, b]) => {
        const lin = [r, g, b].map((c) => {
          const v = c / 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
      };
      const cr = (fg, bg) => {
        const l1 = lum(fg), l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const checkText = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        return cr(parseRgba(getComputedStyle(el).color).slice(0, 3), effectiveBg(el));
      };
      const pulse = document.querySelector(".pulse-indicator");
      const pulseCr = cr(parseRgba(getComputedStyle(pulse).backgroundColor).slice(0, 3), effectiveBg(pulse.parentElement));
      return {
        badgeSuccess: checkText(".badge-success"),
        badgeInfo: checkText(".badge-info"),
        costHigh: checkText(".cost-badge.cost-badge-high"),
        labelBracket: checkText(".label-bracket"),
        pulseDot: pulseCr,
      };
    });
    for (const [k, v] of Object.entries(wcagAudit)) {
      if (v !== null) assert(v >= 4.5, `WCAG AA contrast failed for ${k}: ${v.toFixed(2)}:1`);
    }

    // #10: Hover secondary button must NOT blast signal yellow; hover card/input must NOT erase border to white
    await page.locator("#resetBtn").hover();
    await page.waitForTimeout(260);
    const resetHoverBg = await page.locator("#resetBtn").evaluate((el) => getComputedStyle(el).backgroundColor);
    assert(!/rgb\(255,\s*245,\s*0\)/.test(resetHoverBg), `Secondary hover still blasts yellow: ${resetHoverBg}`);
    await page.locator("#naiPrompt").hover();
    await page.waitForTimeout(180);
    const inputHoverBorder = await page.locator("#naiPrompt").evaluate((el) => getComputedStyle(el).borderColor);
    assert(!/rgba?\(255,\s*255,\s*255/.test(inputHoverBorder), `Input hover erases border to white: ${inputHoverBorder}`);

    // #10: Lightbox image border is subtle translucent white, NOT harsh yellow
    await generate(page);
    await page.locator(".result-item img").first().click();
    await page.locator(".lightbox img").waitFor();
    const lbImgBorder = await page.locator(".lightbox img").evaluate((el) => getComputedStyle(el).borderColor);
    assert(!/rgb\(255,\s*245,\s*0\)/.test(lbImgBorder), `Lightbox img border still harsh yellow: ${lbImgBorder}`);
    await page.keyboard.press("Escape");
    await page.locator(".lightbox").waitFor({ state: "detached" });

    // #9: Concentric radii & #5 localized refresh label
    await page.locator('[data-format="openai"]').click();
    await page.locator("#grimQuery").fill("水手服");
    await page.locator("#btnGrimSearch").click();
    await page.locator(".grimoire-item").first().waitFor();
    await page.locator("#promptUcDrawer summary").click();
    const checks = await page.evaluate(() => {
      const r = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).borderTopLeftRadius);
      return {
        logoOuter: r(".header-logo-box"),
        logoInner: r(".logo-rhombus"),
        cardOuter: r(".tactical-card"),
        inputInner: r("#naiPrompt"),
        dockOuter: r(".sticky-action-dock"),
        dockBtn: r("#generateBtn"),
        grimOuter: r(".grimoire-item"),
        grimBtn: r(".grimoire-item-head button"),
        ucOuter: r(".uc-quick-drawer"),
        ucInner: r("#quickNegative"),
        refZone: r(".ref-drop-zone"),
        refFile: r("#refFile"),
        refreshText: document.querySelector("#usageRefreshBtn").textContent.trim(),
      };
    });
    assert(checks.logoInner < checks.logoOuter && checks.logoInner === 6, JSON.stringify(checks));
    assert(checks.cardOuter === 20 && checks.inputInner <= 12, JSON.stringify(checks));
    assert(checks.dockOuter === 18 && checks.dockBtn === 10, JSON.stringify(checks));
    assert(checks.grimBtn < checks.grimOuter, JSON.stringify(checks));
    assert(checks.ucInner < checks.ucOuter, JSON.stringify(checks));
    assert(checks.refFile < checks.refZone, JSON.stringify(checks));
    assert(checks.refreshText.includes("刷新"), `Expected localized refresh label, got ${checks.refreshText}`);
  });

  // Mobile 390x844 audit
  await withPanel({
    width: 390,
    galleryCount: 2,
    generateCount: 1,
    pluginSettings,
    wrapped: true,
  }, async (page) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);

    // #5: Mobile Card 05 title not crushed into narrow vertical sliver
    const usageTitleBox = await page.locator(".usage-card-header .card-title-group").boundingBox();
    assert(usageTitleBox.width >= 200, `Mobile Card 05 title crushed: ${JSON.stringify(usageTitleBox)}`);

    // #9: Mobile sticky dock concentric radius (14px outer, 6px pad -> exact 8px inner buttons)
    const mobileDockRadii = await page.evaluate(() => ({
      dock: parseFloat(getComputedStyle(document.querySelector(".sticky-action-dock")).borderTopLeftRadius),
      gen: parseFloat(getComputedStyle(document.querySelector("#generateBtn")).borderTopLeftRadius),
      reset: parseFloat(getComputedStyle(document.querySelector("#resetBtn")).borderTopLeftRadius),
    }));
    assert.deepEqual(mobileDockRadii, { dock: 14, gen: 8, reset: 8 });

    // #1: Mobile scroll + open settingsDialog keeps header at top=0 & dock locked at viewport bottom
    await page.evaluate(() => window.scrollTo(0, 600));
    await page.waitForTimeout(60);
    await page.locator("#settingsBtn").click();
    await page.locator("#settingsDialog[open]").waitFor();
    await page.waitForTimeout(240);
    const mobileModal = await page.evaluate(() => ({
      headerTop: document.querySelector(".app-header").getBoundingClientRect().top,
      dockBottom: document.querySelector(".sticky-action-dock").getBoundingClientRect().bottom,
    }));
    assert(Math.abs(mobileModal.headerTop) <= 1, `Mobile header vanished on modal open: ${JSON.stringify(mobileModal)}`);
    assert(mobileModal.dockBottom <= 844 && mobileModal.dockBottom >= 820, `Mobile dock vanished on modal open: ${JSON.stringify(mobileModal)}`);
    await page.keyboard.press("Escape");
    await page.locator("#settingsDialog").waitFor({ state: "hidden" });

    // #6: Mobile gallery viewer heading gets full width with ellipsis (no mid-extension .p/ng wrap)
    await page.locator("#galleryBtn").click();
    await page.waitForFunction(() => document.querySelectorAll(".gallery-item").length === 2);
    await page.waitForTimeout(240);
    await page.locator(".gallery-image-btn").first().click();
    await page.locator("#galleryViewer:not(.hidden)").waitFor();
    const mobileGalleryHeading = await page.evaluate(() => ({
      headingWidth: document.querySelector("#galleryDialog .gallery-heading").getBoundingClientRect().width,
      hintWhiteSpace: getComputedStyle(document.querySelector("#galleryHint")).whiteSpace,
    }));
    assert(mobileGalleryHeading.headingWidth >= 280, `Mobile gallery heading squeezed: ${JSON.stringify(mobileGalleryHeading)}`);
    assert.equal(mobileGalleryHeading.hintWhiteSpace, "nowrap");
    await page.locator("#galleryClose").click();
    await page.waitForTimeout(40);
    const galleryMidFade = await page.evaluate(() => ({
      flexDir: getComputedStyle(document.querySelector("#galleryDialog")).flexDirection,
      hasOriginalSrc: Boolean(document.querySelector("#galleryOriginal").getAttribute("src")),
    }));
    assert.equal(galleryMidFade.flexDir, "column", `galleryDialog flipped flex-direction mid-fade: ${JSON.stringify(galleryMidFade)}`);
    assert.equal(galleryMidFade.hasOriginalSrc, true, `galleryDialog cleared image prematurely mid-fade: ${JSON.stringify(galleryMidFade)}`);
    await page.locator("#galleryDialog").waitFor({ state: "hidden" });
    await page.waitForTimeout(40);
    assert.equal(await page.locator("#galleryOriginal").evaluate((el) => el.hasAttribute("src")), false);

    // #10: Mobile result actions stay visible without hover (opacity === 1)
    await generate(page);
    const actionOpacity = await page.locator(".result-item-actions").first().evaluate((el) => getComputedStyle(el).opacity);
    assert.equal(actionOpacity, "1");
  });
});
