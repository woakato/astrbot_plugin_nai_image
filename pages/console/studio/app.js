/**
 * NAI 生图测试面板 - 前端逻辑 v4.8 (Endfield Protocol)
 *
 * 包含：
 *   - 双提示词框：NAI 风格 + 自然语言
 *   - OpenAI 兼容格式：多张参考图（最多 8 张，Vibe / 精准参考支持逐图强度，
 *     精准参考可逐图指定 base_caption）、img2img 重绘、噪声、种子、
 *     director-tools 图片处理动作、多角色坐标控制与完整模型列表
 *     （对齐接口文档 §4-§9）
 *   - 终末地高可见度动态等高线拓扑地形引擎 (Multi-Peak Gaussian + Dense Marching Squares)
 *   - 柔和战术圆角与亚克力毛玻璃材质交互
 *   - 自动转译与生图流水线展示
 */

(function () {
  "use strict";

  // ===== DOM 引用 =====
  const $ = (id) => document.getElementById(id);
  const els = {
    naiPrompt: $("naiPrompt"),
    nlPrompt: $("nlPrompt"),
    sampler: $("sampler"),
    size: $("size"),
    steps: $("steps"),
    costBadge: $("costBadge"),
    scale: $("scale"),
    cfg: $("cfg"),
    noiseSchedule: $("noiseSchedule"),
    model: $("model"),
    count: $("count"),
    styleFields: $("styleFields"),
    stylePresetField: $("stylePresetField"),
    style: $("style"),
    customArtistsWrapper: $("customArtistsWrapper"),
    customArtists: $("customArtists"),
    negative: $("negative"),
    loadDefaultNegative: $("loadDefaultNegative"),
    generateBtn: $("generateBtn"),
    trialBtn: $("trialBtn"),
    trialStatus: $("trialStatus"),
    trialStatusText: $("trialStatusText"),
    resetBtn: $("resetBtn"),
    tokenBadge: $("tokenBadge"),
    baseUrlBadge: $("baseUrlBadge"),
    resultMeta: $("resultMeta"),
    emptyState: $("emptyState"),
    loadingState: $("loadingState"),
    loadingText: $("loadingText"),
    errorState: $("errorState"),
    errorMsg: $("errorMsg"),
    retryBtn: $("retryBtn"),
    resultGrid: $("resultGrid"),
    mergeInfo: $("mergeInfo"),
    mergeSteps: $("mergeSteps"),
    callFormat: $("callFormat"),
    callFormatHint: $("callFormatHint"),
    openaiConfigStatus: $("openaiConfigStatus"),
    openaiConfigStatusText: $("openaiConfigStatusText"),
    openaiChannelWrap: $("openaiChannelWrap"),
    openaiChannelGroup: $("openaiChannelGroup"),
    openaiChannelHint: $("openaiChannelHint"),
    openaiSetDefaultChannelBtn: $("openaiSetDefaultChannelBtn"),
    refUploadWrap: $("refUploadWrap"),
    refFile: $("refFile"),
    refCountTag: $("refCountTag"),
    refGridWrap: $("refGridWrap"),
    refGrid: $("refGrid"),
    refRemove: $("refRemove"),
    refStrengthWrap: $("refStrengthWrap"),
    refStrength: $("refStrength"),
    refModeWrap: $("refModeWrap"),
    refMode: $("refMode"),
    refNoiseWrap: $("refNoiseWrap"),
    refNoise: $("refNoise"),
    openaiSeedWrap: $("openaiSeedWrap"),
    openaiSeed: $("openaiSeed"),
    directorActionWrap: $("directorActionWrap"),
    directorAction: $("directorAction"),
    charListWrap: $("charListWrap"),
    charList: $("charList"),
    charAdd: $("charAdd"),
    usageRangeSwitch: $("usageRangeSwitch"),
    usageRefreshBtn: $("usageRefreshBtn"),
    usageSummary: $("usageSummary"),
    usageChart: $("usageChart"),
    usageBreakdown: $("usageBreakdown"),
    usageEmpty: $("usageEmpty"),
    usageDisabled: $("usageDisabled"),
    usageError: $("usageError"),
    galleryBtn: $("galleryBtn"),
    galleryDialog: $("galleryDialog"),
    galleryTitle: $("galleryTitle"),
    galleryHint: $("galleryHint"),
    galleryStatus: $("galleryStatus"),
    galleryGrid: $("galleryGrid"),
    galleryViewer: $("galleryViewer"),
    galleryOriginal: $("galleryOriginal"),
    galleryPrompt: $("galleryPrompt"),
    galleryMetaList: $("galleryMetaList"),
    galleryApplyPrompt: $("galleryApplyPrompt"),
    galleryCopyPrompt: $("galleryCopyPrompt"),
    galleryDownload: $("galleryDownload"),
    galleryDelete: $("galleryDelete"),
    gallerySearch: $("gallerySearch"),
    gallerySearchClear: $("gallerySearchClear"),
    galleryBack: $("galleryBack"),
    galleryRefresh: $("galleryRefresh"),
    galleryClose: $("galleryClose"),
    galleryPager: $("galleryPager"),
    galleryPageInfo: $("galleryPageInfo"),
    galleryPrev: $("galleryPrev"),
    galleryNext: $("galleryNext"),
    galleryImageInfo: $("galleryImageInfo"),
    galleryImagePrev: $("galleryImagePrev"),
    galleryImageNext: $("galleryImageNext"),
  };
  const LEGACY_STYLE_OPTIONS = Array.from(els.style.options, (option) => ({
    value: option.value,
    label: option.textContent,
  }));

  // ===== 状态 =====
  let isGenerating = false;
  let isInitializing = true;
  let lastRequestBody = null;
  let lastRequestWasTrial = false;
  let trialStatus = null;
  let panelConfig = null;
  let cachedStyle = null;
  let galleryOffset = 0;
  let galleryTotal = 0;
  let galleryAllTotal = 0;
  let galleryQuery = "";
  let gallerySearchTimer = null;
  let galleryItems = [];
  let galleryIndex = -1;
  let galleryCurrentImage = null;
  let galleryRequest = 0;
  const GALLERY_PAGE_SIZE = 12;
  // 点数用量统计：当前窗口天数与后端快照
  let usageDays = 7;
  let usageData = null;
  // 本地上传参考图列表（官方协议接口）：{ b64, dataUrl, name, strength, caption }
  let referenceImages = [];
  // 精准参考描述默认值（后端配置下发，新参考图卡片初始化用）
  let defaultDirectorCaption = "character&style";
  // 参考图默认权重（后端配置下发，新参考图卡片初始化用）
  let defaultVibeStrength = 0.6;
  let defaultDirectorStrength = 1;
  // 当前调用格式："direct" | "openai"
  let currentCallFormat = "direct";
  // 面板当前选用的官方协议渠道："auto" | "primary" | "backup"
  let currentOpenaiChannel = "auto";
  let upstreamLabel = "官方协议接口";
  // 分段切换按钮引用
  let formatToggleBtns = [];
  // 官方协议模型列表（后端配置接口下发，用于切换格式时替换模型下拉项）
  let openaiModels = [
    "nai-diffusion-5-full",
    "nai-diffusion-5-curated",
    "nai-diffusion-4-5-full",
    "nai-diffusion-4-5-curated",
  ];
  // NAI 直连模式可用的模型下拉项
  const DIRECT_MODEL_OPTIONS = [
    { value: "nai-diffusion-4-5-full", label: "V4.5 完整版 [4.5_FULL]" },
    { value: "nai-diffusion-5-full", label: "V5 完整版 [5.0_FULL]" },
  ];
  // 是否展示点数预估徽标（后端下发 show_cost_estimate）
  let panelShowCostEstimate = true;

  // ===== 工具函数 =====
  function show(el) { if (el) el.classList.remove("hidden"); }
  function hide(el) { if (el) el.classList.add("hidden"); }

  function setBadge(el, text, type) {
    if (!el) return;
    el.textContent = text;
    el.className = "badge " + (type || "badge-neutral");
  }

  // 瞬时提示：复用外壳已有的 #toast（shell.js 的 toast() 同一个元素），
  // 只在需要告知用户时出现，不改任何静态布局。
  let notifyTimer = null;
  function notify(message, isError) {
    const el = $("toast");
    if (!el) {
      console.warn("[NAI Panel]", message);
      return;
    }
    el.textContent = message;
    el.classList.toggle("is-error", Boolean(isError));
    el.classList.add("is-on");
    if (notifyTimer) clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => el.classList.remove("is-on"), 3200);
  }

  // 图片这类「看着能点、键盘点不到」的元素补上键盘等价操作（AUD-29）：
  // Enter / Space 触发与 click 相同的动作。
  function bindKeyActivate(el, action) {
    el.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
      event.preventDefault();
      action(event);
    });
  }

  // ===== 数据通道（AUD-11 / AUD-25） =====
  // 插件页有两种运行形态，能力不同，必须分开处理：
  //   1) AstrBot 面板内嵌：iframe 内没有同源 cookie，只能走 postMessage bridge；
  //   2) 直接打开 content_path（调试 / 独立窗口）：同源可用，而 bridge 的 message
  //      发给自己的窗口、永远没人应答（实测 4 s 不 resolve，同源 fetch 同一接口 200）
  //      ⇒ 必须走同源 fetch。
  // 两条通道对外返回同一个形状（宿主口径 response.data?.data ?? response.data），
  // 调用方仍按 `resp.data ?? resp` 取值，无需改动。
  const PLUGIN_ID = "astrbot_plugin_nai_image";
  const API_TIMEOUT_MS = 20000; // 普通接口
  const GENERATE_TIMEOUT_MS = 240000; // 生图：上游本身慢，给足 4 分钟
  const GENERATE_ENDPOINTS = [
    "test_panel/generate",
    "test_panel/generate_openai",
    "test_panel/trial_generate",
  ];

  function apiTimeoutFor(endpoint) {
    return GENERATE_ENDPOINTS.indexOf(endpoint) >= 0 ? GENERATE_TIMEOUT_MS : API_TIMEOUT_MS;
  }

  function timeoutError(endpoint, ms) {
    return new Error(`${endpoint} 超时（${Math.round(ms / 1000)} s），请求已中断`);
  }

  // 超时只负责让调用方脱身；宿主侧迟到的回包会被丢弃，不能再改 UI 状态。
  function withTimeout(promise, ms, endpoint) {
    let timer = 0;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(timeoutError(endpoint, ms)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  // 与宿主 Bridge 的取值口径保持一致（见 loadUsageStats 的注释）：
  // 内嵌形态由宿主解包，fetch 形态得自己解，否则两种形态的形状不同。
  function unwrapPayload(payload) {
    if (!payload || typeof payload !== "object") return payload;
    if (!Object.prototype.hasOwnProperty.call(payload, "data")) return payload;
    const inner = payload.data;
    if (
      inner && typeof inner === "object" && !Array.isArray(inner) &&
      Object.prototype.hasOwnProperty.call(inner, "data") && inner.data != null
    ) {
      return inner.data;
    }
    return inner;
  }

  // 直接打开 content_path：同源 fetch，路径与 bridge 的 endpoint 一一对应。
  async function fetchApi(method, endpoint, options) {
    const opts = options || {};
    const url = `/api/plug/${PLUGIN_ID}/${endpoint}${opts.query || ""}`;
    const ms = apiTimeoutFor(endpoint);
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), ms) : 0;
    let response;
    try {
      response = await fetch(url, {
        method,
        credentials: "same-origin",
        signal: controller ? controller.signal : undefined,
        headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify(opts.body || {}),
      });
    } catch (err) {
      if (err && err.name === "AbortError") throw timeoutError(endpoint, ms);
      throw new Error((err && err.message) || "网络请求失败");
    } finally {
      if (timer) clearTimeout(timer);
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      throw new Error(`${endpoint} 响应不是 JSON（HTTP ${response.status}）`);
    }
    if (!response.ok || (body && body.status === "error")) {
      throw new Error((body && body.message) || `HTTP ${response.status}`);
    }
    return unwrapPayload(body);
  }

  function makeChannel() {
    // 关键：**只有内嵌形态**才用 bridge。直接打开 content_path 时宿主也会注入
    // `/api/plugin/page/bridge-sdk.js`，所以「SDK 存在」不能当作内嵌的判据 ——
    // 此时 apiGet/apiPost 把 message 发给自己的窗口，永远没人应答（实测不 resolve）。
    const sdk = window.parent !== window ? window.AstrBotPluginPage : null;
    if (sdk) {
      return {
        mode: "bridge",
        apiGet(endpoint, params) {
          return withTimeout(sdk.apiGet(endpoint, params || {}), apiTimeoutFor(endpoint), endpoint);
        },
        apiPost(endpoint, body) {
          return withTimeout(sdk.apiPost(endpoint, body || {}), apiTimeoutFor(endpoint), endpoint);
        },
      };
    }
    return {
      mode: "fetch",
      apiGet(endpoint, params) {
        const keys = params ? Object.keys(params) : [];
        const query = keys.length ? `?${new URLSearchParams(params)}` : "";
        return fetchApi("GET", endpoint, { query });
      },
      apiPost(endpoint, body) {
        return fetchApi("POST", endpoint, { body });
      },
    };
  }

  /**
   * 取得数据通道：面板内嵌（iframe + SDK）走 bridge，直接打开 content_path 走 fetch。
   * 返回 { apiGet, apiPost }，形状与 Bridge SDK 一致，并且每条请求都带超时。
   */
  async function getBridge() {
    const framed = window.parent !== window;
    // 只有内嵌形态才值得等 SDK：直接打开时即便它被注入也不该用（见 makeChannel）。
    if (framed && !window.AstrBotPluginPage) {
      const deadline = Date.now() + 5000;
      while (!window.AstrBotPluginPage && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    if (framed && window.AstrBotPluginPage) {
      try {
        await withTimeout(window.AstrBotPluginPage.ready(), API_TIMEOUT_MS, "bridge.ready");
      } catch (err) {
        // ready() 卡住不该拖死整个面板：通道本身仍可用，记录后继续。
        console.warn("[NAI Panel] bridge.ready 未在超时内完成:", err);
      }
    }
    return makeChannel();
  }

  // =========================================================================
  // ===== 面板状态缓存（通过后端 API） =====
  // =========================================================================
  function getCachedFields() {
    return [
      "naiPrompt", "nlPrompt", "sampler", "size", "steps", "scale",
      "cfg", "noiseSchedule", "model", "count", "style", "customArtists", "negative",
      "refStrength", "refMode", "refNoise", "openaiSeed", "directorAction"
    ];
  }

  let _saveCacheTimer = null;
  function saveCache() {
    if (isInitializing) return;
    if (_saveCacheTimer) clearTimeout(_saveCacheTimer);
    _saveCacheTimer = setTimeout(async () => {
      try {
        const data = {};
        getCachedFields().forEach((key) => {
          const el = els[key];
          if (el) data[key] = el.value;
        });
        data.callFormat = currentCallFormat;
        data.openaiChannel = currentOpenaiChannel;
        const chars = collectCharRows();
        if (chars.length) data.characters = chars;
        const bridge = await getBridge();
        await bridge.apiPost("test_panel/save_cache", data);
      } catch (e) {
        console.warn("[NAI Panel] 缓存保存失败:", e);
      }
    }, 500);
  }

  async function loadCache() {
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiGet("test_panel/load_cache");
      const data = (resp && resp.data) ? resp.data : resp;
      if (!data || typeof data !== "object") return false;
      let restored = false;
      if (data.callFormat === "openai" || data.callFormat === "direct") {
        setCallFormat(data.callFormat);
        restored = true;
      }
      if (data.openaiChannel === "auto" || data.openaiChannel === "primary" || data.openaiChannel === "backup") {
        currentOpenaiChannel = data.openaiChannel;
        restored = true;
      }
      cachedStyle = data.style == null ? null : String(data.style);
      getCachedFields().forEach((key) => {
        const el = els[key];
        if (el && data[key] != null) {
          if (key === "style" && String(data[key]).startsWith("slot:")) {
            const option = document.createElement("option");
            option.dataset.slotOption = "true";
            option.value = data[key];
            option.textContent = "正在读取画风槽位";
            el.appendChild(option);
          }
          if (el.tagName !== "SELECT" ||
              Array.from(el.options).some((option) => option.value === String(data[key]))) {
            el.value = data[key];
          }
          restored = true;
        }
      });
      if (Array.isArray(data.characters) && data.characters.length) {
        clearCharRows();
        data.characters.slice(0, MAX_CHAR_ROWS).forEach((item) => {
          if (!item || typeof item.prompt !== "string" || !item.prompt.trim()) return;
          addCharRow(item.prompt, item.x ?? 0.5, item.y ?? 0.5);
        });
        restored = true;
      }
      return restored;
    } catch (e) {
      console.warn("[NAI Panel] 缓存加载失败:", e);
      return false;
    }
  }

  function clearCache() {
    saveCache();
  }

  // ===== 加载 Token 状态 =====
  async function loadTokenStatus() {
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiGet("test_panel/config");
      const config = (resp && resp.data) ? resp.data : resp;
      panelConfig = config;
      if (config.image_gen_key === "已配置") {
        setBadge(els.tokenBadge, "Token: 已配置", "badge-success");
      } else {
        setBadge(els.tokenBadge, "Token: 未配置", "badge-error");
      }
      setBadge(els.baseUrlBadge, config.base_url || "--", "badge-info");
      // 点数预估开关（后端下发 show_cost_estimate）：徽标是否展示
      if (typeof config.show_cost_estimate === "boolean") {
        panelShowCostEstimate = config.show_cost_estimate;
      }
      updateCostBadge();
      // 后端下发的 OpenAI 兼容模型列表（对齐接口文档 §9）
      if (Array.isArray(config.openai_models) && config.openai_models.length) {
        openaiModels = config.openai_models;
      }
      // 精准参考描述默认值：后端配置下发，新参考图卡片以此初始化
      if (config.openai_director_caption) {
        defaultDirectorCaption = String(config.openai_director_caption);
      }
      // 参考图默认权重：后端配置下发，新参考图卡片以此初始化
      const vibeStrength = parseFloat(config.openai_vibe_strength);
      if (!Number.isNaN(vibeStrength) && vibeStrength >= 0 && vibeStrength <= 1) {
        defaultVibeStrength = vibeStrength;
      }
      const directorStrength = parseFloat(config.openai_director_strength);
      if (
        !Number.isNaN(directorStrength) &&
        directorStrength >= 0 &&
        directorStrength <= 5
      ) {
        defaultDirectorStrength = directorStrength;
      }
      // 第三方官方协议配置状态（仅在第三方模式展示）
      upstreamLabel = "官方协议接口";
      const upstreamEndpoint = "/ai";
      const upstreamButton = els.callFormat.querySelector('[data-format="openai"]');
      if (upstreamButton) {
        upstreamButton.querySelector(".format-toggle-label").textContent = upstreamLabel;
        upstreamButton.querySelector(".format-toggle-sub").textContent =
          upstreamEndpoint + " 原生端点";
      }
      renderOpenaiChannelSelector();
      setCallFormat(currentCallFormat);
    } catch (err) {
      setBadge(els.tokenBadge, "配置加载失败", "badge-error");
    }
  }

  // ===== 尺寸与点数消耗映射 =====
  const SIZE_BASE_COSTS = [
    { value: "竖图", baseCost: 1 },
    { value: "横图", baseCost: 1 },
    { value: "方图", baseCost: 1 },
    { value: "2K竖图", baseCost: 15 },
    { value: "2K横图", baseCost: 15 },
    { value: "2K方图", baseCost: 15 },
    { value: "4K竖图", baseCost: 25 },
    { value: "4K横图", baseCost: 25 },
    { value: "4K方图", baseCost: 25 },
  ];

  // OpenAI 兼容格式直接用像素分辨率（接口文档 §12.1），与 GET 分档名一一对应：
  // 分档名经后端映射后的实际分辨率即为此处的 value。
  const OPENAI_SIZE_OPTIONS = [
    { value: "832x1216", tier: "竖图", baseCost: 1 },
    { value: "1216x832", tier: "横图", baseCost: 1 },
    { value: "1024x1024", tier: "方图", baseCost: 1 },
    { value: "1088x1920", tier: "2K竖图", baseCost: 15 },
    { value: "1920x1088", tier: "2K横图", baseCost: 15 },
    { value: "1472x1472", tier: "2K方图", baseCost: 15 },
  ];

  // 分档名 ↔ OpenAI 像素分辨率互查（结果徽标显示用）。
  function sizeDisplayName(value) {
    const opt = OPENAI_SIZE_OPTIONS.find((o) => o.value === value);
    return opt ? `${opt.value}（${opt.tier}）` : value;
  }

  // 任务接口（/api/web/jobs）步数上限。
  const WEB_JOB_STEPS_MAX = 50;

  // V5 完整版普通画幅起步 8 点（2026-09 上游计费模块；旧版为 5 点）。
  function getModelCostFloor(modelName) {
    return modelName === "nai-diffusion-5-full" ? 8 : 1;
  }

  // 步数档位加价：≤28 步 +0，29-35 +4，36-45 +6，46-50 +8。
  function getStepsExtra(steps) {
    if (steps > 45) return 8;
    if (steps > 35) return 6;
    if (steps > 28) return 4;
    return 0;
  }

  // 单张点数（任务接口档位表）；Web 侧镜像 pricing.py 的计价规则：
  // 画幅基础档 > 1（2K/4K）→ base + extra；V5 标准画幅 → 8 + extra；
  // V4.5 标准画幅 → 有加价时 2 + extra，否则 1。
  function computeUnitCost(sizeValue, modelName, steps) {
    const baseCost = getSizeBaseCost(sizeValue);
    const capped = Math.max(1, Math.min(parseInt(steps, 10) || 1, WEB_JOB_STEPS_MAX));
    const extra = getStepsExtra(capped);
    if (baseCost > 1) return baseCost + extra;
    const floor = getModelCostFloor(modelName);
    if (floor > 1) return floor + extra;
    return extra ? 2 + extra : 1;
  }

  function getSizeBaseCost(sizeValue) {
    const opt =
      SIZE_BASE_COSTS.find((o) => o.value === sizeValue) ||
      OPENAI_SIZE_OPTIONS.find((o) => o.value === sizeValue);
    return opt ? opt.baseCost : 1;
  }

  // 实时刷新点数预估徽标（直连格式显示步数×画质档位；OpenAI 格式隐藏）。
  // 直连通道固定为任务接口优先（1-50 步档位计价），上游不支持时自动回退 GET 直链。
  function updateCostBadge() {
    const badge = els.costBadge;
    if (!badge) return;
    if (currentCallFormat === "openai") {
      hide(badge);
      return;
    }
    if (panelShowCostEstimate === false) {
      hide(badge);
      return;
    }
    const steps = parseInt(els.steps.value, 10) || 1;
    const count = parseInt(els.count.value, 10) || 1;
    const capped = Math.max(1, Math.min(steps, WEB_JOB_STEPS_MAX));
    const unit = computeUnitCost(els.size.value, els.model.value, steps);
    let text = `💰 预计 ${unit} 点/张 · 任务接口`;
    if (count > 1) text += ` · ${count} 张共 ${unit * count} 点`;
    if (steps !== capped) text += `（步数按 ${capped} 计）`;
    badge.textContent = text;
    // 超过基础档（>1 点）时高亮，提示本次为加价档位。
    badge.classList.toggle("cost-badge-high", unit > 1);
    show(badge);
  }

  function updateSizeOptionsUI() {
    const curSize = els.size.value;
    const curModel = els.model.value;
    els.size.innerHTML = "";
    const options =
      currentCallFormat === "openai"
        ? OPENAI_SIZE_OPTIONS.map((opt) => ({
            value: opt.value,
            text: opt.value,
            baseCost: opt.baseCost,
          }))
        : SIZE_BASE_COSTS.map((opt) => ({
            value: opt.value,
            text: opt.value,
            baseCost: opt.baseCost,
          }));
    options.forEach((opt) => {
      const cost = Math.max(opt.baseCost, getModelCostFloor(curModel));
      const elOpt = document.createElement("option");
      elOpt.value = opt.value;
      elOpt.textContent = `${opt.text}(-${cost})`;
      if (opt.value === curSize) {
        elOpt.selected = true;
      }
      els.size.appendChild(elOpt);
    });
    if (!options.some((opt) => opt.value === curSize)) {
      els.size.value = currentCallFormat === "openai" ? "832x1216" : "竖图";
    }
  }

  // AUD-27：scale 上限按通道动态设置——官方协议后端钳 0-10，直连钳 0-20。
  // 超限时把值夹回上限并明确提示（不再让后端静默夹取）。
  function currentScaleMax() {
    return currentCallFormat === "openai" ? 10 : 20;
  }

  function applyScaleLimit(warnOnClamp) {
    const el = els.scale;
    if (!el) return;
    const max = currentScaleMax();
    el.max = String(max);
    const value = parseFloat(el.value);
    if (!Number.isFinite(value) || value <= max) return;
    el.value = String(max);
    if (warnOnClamp) {
      notify(
        `Prompt 引导（scale）超过${currentCallFormat === "openai" ? "官方协议" : "直连"}上限 ${max}，已按 ${max} 填写`,
        true
      );
    }
  }

  // 按当前调用格式替换模型下拉项：直连只有 V4.5/V5 完整版，
  // OpenAI 兼容格式展示接口文档 §9 的完整模型列表。
  function updateModelOptionsUI() {
    const curModel = els.model.value;
    els.model.innerHTML = "";
    if (currentCallFormat === "openai") {
      openaiModels.forEach((name) => {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        els.model.appendChild(opt);
      });
    } else {
      DIRECT_MODEL_OPTIONS.forEach((item) => {
        const opt = document.createElement("option");
        opt.value = item.value;
        opt.textContent = item.label;
        els.model.appendChild(opt);
      });
    }
    if (Array.from(els.model.options).some((o) => o.value === curModel)) {
      els.model.value = curModel;
    }
    if (els.model.value !== curModel && slotState.appliedId) {
      slotState.appliedId = null;
      els.style.value = "custom";
      toggleCustomArtists();
      refreshSlotStatus();
    }
  }

  // ===== 表单交互 =====
  function toggleCustomArtists() {
    const custom = els.style.value === "custom";
    els.styleFields.classList.toggle("hidden", slotState.enabled && !custom);
    els.stylePresetField.classList.toggle("hidden", slotState.enabled);
    if (custom) {
      show(els.customArtistsWrapper);
    } else {
      hide(els.customArtistsWrapper);
    }
    saveCache();
  }

  function buildRequestBody() {
    const safeInt = (v, d) => { const n = parseInt(v, 10); return Number.isNaN(n) ? d : n; };
    const safeFloat = (v, d) => { const n = parseFloat(v); return Number.isNaN(n) ? d : n; };

    const body = {
      nai_prompt: els.naiPrompt.value.trim(),
      nl_prompt: els.nlPrompt.value.trim(),
      style: els.style.value.startsWith("slot:") ? "custom" : els.style.value,
      size: els.size.value,
      sampler: els.sampler.value,
      steps: safeInt(els.steps.value, 24),
      scale: Math.min(currentScaleMax(), Math.max(0, safeFloat(els.scale.value, 6))),
      noise_schedule: els.noiseSchedule.value,
      model: els.model.value,
      n: safeInt(els.count.value, 1),
      call_format: currentCallFormat,
    };

    // AUD-26：官方协议路由根本不读 cfg（main.py 的 generate_openai 只解 steps /
    // scale / sampler / seed…），前端照发只会被静默丢弃。该通道本来就不用它，
    // 因此只在直连通道发送；UI 保持原样，不做功能删减。
    if (currentCallFormat !== "openai") {
      body.cfg = safeFloat(els.cfg.value, 1);
    }

    const neg = els.negative.value.trim();
    if (neg) body.negative = neg;

    if (body.style === "custom") {
      body.custom_artists = els.customArtists.value.trim();
    }

    // OpenAI 兼容格式：附带本地上传的多张参考图（§5.2 最多 8 张）、逐图
    // 强度/精准参考描述、img2img 重绘参数、种子、参考图使用模式与
    // director-tools 动作（对齐接口文档 §4-§8）
    if (body.call_format === "openai") {
      if (currentOpenaiChannel && currentOpenaiChannel !== "auto") {
        body.channel = currentOpenaiChannel;
      }
      const refs = referenceImages;
      if (refs.length) {
        body.reference_image_b64_list = refs.map((r) => r.b64);
      }
      const mode = els.refMode ? els.refMode.value : "vibe";
      if (els.refMode) {
        body.reference_mode = mode;
      }
      if (mode === "img2img") {
        // img2img 仅取第一张主输入图，使用全局重绘强度与附加噪声；
        // 其余模式走逐图强度（后端按 vibe 默认 0.6 / 精准参考默认 1.0）
        if (els.refStrength) {
          const strength = parseFloat(els.refStrength.value);
          if (!Number.isNaN(strength) && strength > 0 && strength <= 1) {
            body.strength = strength;
          }
        }
        if (els.refNoise) {
          const noise = parseFloat(els.refNoise.value);
          if (!Number.isNaN(noise) && noise >= 0 && noise <= 1) {
            body.noise = noise;
          }
        }
      } else if (refs.length) {
        const maxStrength = currentRefStrengthMax();
        body.reference_strengths = refs.map((r) =>
          Math.min(maxStrength, Math.max(0, Number(r.strength) || 0))
        );
        if (mode === "director") {
          body.director_captions = refs.map((r) => r.caption);
        }
      }
      if (els.openaiSeed && els.openaiSeed.value !== "") {
        const seed = parseInt(els.openaiSeed.value, 10);
        if (!Number.isNaN(seed) && seed >= -1) {
          body.seed = seed;
        }
      }
      if (els.directorAction && els.directorAction.value) {
        body.director_action = els.directorAction.value;
      }
      // 多角色坐标控制（§7）：收集角色行，空提示词的行跳过
      const chars = collectCharRows();
      if (chars.length) {
        body.characters = chars;
      }
    }

    return body;
  }

  // ===== 多角色坐标行管理（§7） =====
  const MAX_CHAR_ROWS = 6;

  function addCharRow(prompt = "", x = 0.5, y = 0.5) {
    if (!els.charList || els.charList.children.length >= MAX_CHAR_ROWS) return;

    const row = document.createElement("div");
    row.className = "char-row";

    const promptInput = document.createElement("input");
    promptInput.type = "text";
    promptInput.className = "input acrylic-input char-prompt";
    promptInput.placeholder = "角色提示词，如 1girl, red dress";
    promptInput.value = prompt;

    const xInput = document.createElement("input");
    xInput.type = "number";
    xInput.className = "input acrylic-input char-coord";
    xInput.min = "0";
    xInput.max = "1";
    xInput.step = "0.05";
    x = parseFloat(x);
    xInput.value = String(Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0.5);
    xInput.title = "x 坐标（0-1，从左到右）";

    const yInput = document.createElement("input");
    yInput.type = "number";
    yInput.className = "input acrylic-input char-coord";
    yInput.min = "0";
    yInput.max = "1";
    yInput.step = "0.05";
    y = parseFloat(y);
    yInput.value = String(Number.isFinite(y) ? Math.min(1, Math.max(0, y)) : 0.5);
    yInput.title = "y 坐标（0-1，从上到下）";

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn-link char-remove";
    removeBtn.title = "移除该角色";
    removeBtn.innerHTML = '<span class="link-icon">✕</span>';
    removeBtn.addEventListener("click", () => {
      row.remove();
      saveCache();
    });

    row.appendChild(promptInput);
    row.appendChild(xInput);
    row.appendChild(yInput);
    row.appendChild(removeBtn);
    els.charList.appendChild(row);

    promptInput.addEventListener("input", saveCache);
    xInput.addEventListener("change", saveCache);
    yInput.addEventListener("change", saveCache);
  }

  function clearCharRows() {
    if (els.charList) els.charList.innerHTML = "";
  }

  function collectCharRows() {
    if (!els.charList) return [];
    const chars = [];
    Array.from(els.charList.children).forEach((row) => {
      const inputs = row.querySelectorAll("input");
      if (inputs.length < 3) return;
      const prompt = String(inputs[0].value || "").trim();
      if (!prompt) return;
      let x = parseFloat(inputs[1].value);
      let y = parseFloat(inputs[2].value);
      if (Number.isNaN(x)) x = 0.5;
      if (Number.isNaN(y)) y = 0.5;
      x = Math.min(1, Math.max(0, x));
      y = Math.min(1, Math.max(0, y));
      chars.push({ prompt, x, y });
    });
    return chars;
  }

  // ===== 多张参考图管理（OpenAI 兼容格式 §5.2，最多 8 张） =====
  const MAX_REF_IMAGES = 8;
  // AUD-28：单张体积上限 8 MB。base64 后约膨胀 4/3，再大对一次请求体没有好处。
  const MAX_REF_BYTES = 8 * 1024 * 1024;
  const REF_CAPTIONS = ["character&style", "character", "style"];
  // AUD-28：串行入队的队列头。FileReader 的完成顺序不可控（大图更慢），
  // 只有「读完一张、再读下一张」才能同时保证两件事：
  //   ① 计数发生在入队之后 ⇒ 连点两次多选也不会突破 8 张；
  //   ② 顺序等于用户的选择顺序 ⇒ 逐图 strength / caption 不会错配。
  let refQueue = Promise.resolve();

  function currentRefMode() {
    return els.refMode ? els.refMode.value : "vibe";
  }

  function currentRefStrengthMax() {
    const modelName = els.model ? String(els.model.value || "") : "";
    return currentRefMode() === "director" && modelName.startsWith("nai-diffusion-5-") ? 5 : 1;
  }

  // 新参考图卡片按模式取插件设置的默认权重：精准参考 1.0（§8.5）、
  // Vibe 参考 0.6，均可在设置中修改
  function defaultRefStrength() {
    const raw = currentRefMode() === "director" ? defaultDirectorStrength : defaultVibeStrength;
    return Math.min(currentRefStrengthMax(), Math.max(0, raw));
  }

  function addRefImages(fileList) {
    const files = Array.from(fileList || []).filter(
      (file) => file && String(file.type || "").indexOf("image/") === 0
    );
    if (!files.length) return;
    files.forEach((file) => {
      // 串到队尾：读一张、入队一张，读失败也不阻塞后续文件
      refQueue = refQueue.then(() => readRefImage(file)).catch(() => {});
    });
  }

  function readRefImage(file) {
    return new Promise((resolve) => {
      if (referenceImages.length >= MAX_REF_IMAGES) {
        showError(`参考图最多 ${MAX_REF_IMAGES} 张，多出的 ${file.name || "文件"} 已忽略。`);
        resolve();
        return;
      }
      if (Number(file.size) > MAX_REF_BYTES) {
        showError(
          `参考图 ${file.name || ""} 有 ${(Number(file.size) / 1024 / 1024).toFixed(1)} MB，` +
          `超过 ${MAX_REF_BYTES / 1024 / 1024} MB 上限，已跳过。`
        );
        resolve();
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = String(e.target.result || "");
        const comma = dataUrl.indexOf(",");
        referenceImages.push({
          b64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
          dataUrl,
          name: file.name || `image_${referenceImages.length + 1}`,
          strength: defaultRefStrength(),
          caption: defaultDirectorCaption,
        });
        renderRefGrid();
        saveCache();
        resolve();
      };
      reader.onerror = () => {
        showError(`参考图 ${file.name || ""} 读取失败，请重新选择。`);
        resolve();
      };
      reader.readAsDataURL(file);
    });
  }

  function removeRefImage(index) {
    referenceImages.splice(index, 1);
    renderRefGrid();
    saveCache();
  }

  function clearReferenceImage() {
    referenceImages = [];
    if (els.refFile) els.refFile.value = "";
    renderRefGrid();
  }

  function renderRefGrid() {
    if (!els.refGrid) return;
    const mode = currentRefMode();
    els.refGrid.className = "ref-grid mode-" + mode;
    els.refGrid.innerHTML = "";

    referenceImages.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = "ref-item";

      const thumb = document.createElement("img");
      thumb.className = "ref-thumb";
      thumb.src = item.dataUrl;
      thumb.alt = `参考图 ${idx + 1}`;
      thumb.title = item.name;
      // AUD-29：缩略图是「按钮」，键盘 Enter / Space 与点击等价；
      // 外观完全不变（只加语义属性，焦点环由 zmd/base.css 的 :focus-visible 提供）
      thumb.setAttribute("role", "button");
      thumb.setAttribute("tabindex", "0");
      thumb.setAttribute("aria-label", `放大查看第 ${idx + 1} 张参考图`);
      thumb.addEventListener("click", () => openLightbox(item.dataUrl, thumb));
      bindKeyActivate(thumb, () => openLightbox(item.dataUrl, thumb));
      row.appendChild(thumb);

      const body = document.createElement("div");
      body.className = "ref-item-body";

      const controls = document.createElement("div");
      controls.className = "ref-item-controls";

      // 逐图强度：vibe 写入 reference_strength_multiple（0-1），
      // 精准参考写入 director_reference_strength_values（V4.5 为 0-1，V5 为 0-5）
      const maxStrength = currentRefStrengthMax();
      const clampedStrength = Math.min(maxStrength, Math.max(0, Number(item.strength) || 0));
      item.strength = clampedStrength;
      const strengthInput = document.createElement("input");
      strengthInput.type = "number";
      strengthInput.className =
        "input acrylic-input ref-strength-input";
      strengthInput.min = "0";
      strengthInput.max = String(maxStrength);
      strengthInput.step = "0.05";
      strengthInput.value = String(clampedStrength);
      strengthInput.title = `第 ${idx + 1} 张参考图的强度（0-${maxStrength}）`;
      strengthInput.addEventListener("change", () => {
        const value = parseFloat(strengthInput.value);
        if (!Number.isNaN(value)) {
          item.strength = Math.min(currentRefStrengthMax(), Math.max(0, value));
        }
        strengthInput.value = String(item.strength);
        saveCache();
      });
      controls.appendChild(strengthInput);

      // 逐图精准参考描述（仅 director 模式显示）
      const captionSelect = document.createElement("select");
      captionSelect.className = "select acrylic-input ref-caption-select";
      REF_CAPTIONS.forEach((cap) => {
        const opt = document.createElement("option");
        opt.value = cap;
        opt.textContent = cap;
        captionSelect.appendChild(opt);
      });
      if (REF_CAPTIONS.indexOf(item.caption) < 0) {
        item.caption = defaultDirectorCaption;
      }
      captionSelect.value = item.caption;
      captionSelect.title = `第 ${idx + 1} 张参考图的 base_caption`;
      captionSelect.addEventListener("change", () => {
        item.caption = captionSelect.value;
        saveCache();
      });
      controls.appendChild(captionSelect);

      body.appendChild(controls);

      const meta = document.createElement("div");
      meta.className = "ref-item-meta";
      meta.textContent = `REF_${String(idx + 1).padStart(2, "0")} · ${item.name}`;
      body.appendChild(meta);

      row.appendChild(body);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn-link ref-item-remove";
      removeBtn.title = "移除该参考图";
      removeBtn.innerHTML = '<span class="link-icon">✕</span>';
      removeBtn.addEventListener("click", () => removeRefImage(idx));
      row.appendChild(removeBtn);

      els.refGrid.appendChild(row);
    });

    if (els.refCountTag) {
      els.refCountTag.textContent = `${referenceImages.length} / ${MAX_REF_IMAGES}`;
    }
    if (els.refGridWrap) {
      if (referenceImages.length) show(els.refGridWrap);
      else hide(els.refGridWrap);
    }
  }

  // 按参考图使用模式切换可见性：全局重绘强度/附加噪声仅 img2img 使用，
  // vibe / 精准参考改用逐图强度（CSS 按 mode-* 类控制卡片内控件显隐）
  function applyRefModeUI() {
    const openai = currentCallFormat === "openai";
    const mode = currentRefMode();
    if (els.refGrid) {
      els.refGrid.classList.remove("mode-vibe", "mode-img2img", "mode-director");
      els.refGrid.classList.add("mode-" + mode);
    }
    if (openai && mode === "img2img") {
      show(els.refStrengthWrap);
      show(els.refNoiseWrap);
    } else {
      hide(els.refStrengthWrap);
      hide(els.refNoiseWrap);
    }
  }

  // ===== 生成图片 =====
  // 生图响应解析：后端三种生图接口统一返回 data:{ images, merge_info,
  // trial_used, trial_remaining, elapsed_info }。页面拿到的 resp 已经是 data
  // 内层（bridge 由宿主解包、fetch 由通道解包），所以优先认 resp.images；
  // 同时保留旧形状（data 直接是数组 / 整体是数组）以防旧版后端或旧缓存。
  function parseGenResponse(resp) {
    const layers = [resp, resp && resp.data];
    for (const layer of layers) {
      if (!layer || typeof layer !== "object" || Array.isArray(layer)) continue;
      const list = Array.isArray(layer.images)
        ? layer.images
        : Array.isArray(layer.data)
          ? layer.data
          : null;
      if (list) {
        return {
          images: list,
          merge_info: layer.merge_info,
          trial_used: layer.trial_used,
          trial_remaining: layer.trial_remaining,
          message: layer.message,
        };
      }
    }
    if (Array.isArray(resp)) return { images: resp };
    return {
      images: null,
      message: (resp && resp.message) || (resp && resp.data && resp.data.message) || "",
    };
  }

  async function generate() {
    if (isGenerating || isInitializing) return;

    const body = buildRequestBody();
    if (!body.nai_prompt && !body.nl_prompt && !body.director_action) {
      showError("请至少填写一个提示词框（NAI 风格或自然语言）。");
      return;
    }
    if (body.call_format === "openai") {
      const refCount = (body.reference_image_b64_list || []).length;
      if (body.director_action && !refCount) {
        showError("图片处理动作需要先在「调用格式」卡片上传一张源图片。");
        return;
      }
      if (body.reference_mode === "director" && !refCount) {
        showError(
          "精准参考（director）需要先在「调用格式」卡片上传至少一张参考图（可多选，最多 8 张）。"
        );
        return;
      }
    }

    lastRequestBody = body;
    lastRequestWasTrial = false;
    isGenerating = true;
    const refCountText = (body.reference_image_b64_list || []).length
      ? `（含 ${(body.reference_image_b64_list || []).length} 张参考图）`
      : "";
    els.loadingText.textContent = body.director_action
      ? "正在以 director-tools 处理图片..."
      : body.call_format === "openai"
        ? `正在通过 ${getActiveOpenaiChannelLabel()} 生成${refCountText}...`
        : "正在转译 + 生成图片...";
    hideError();
    hideResults();
    hideMergeInfo();
    setLoading(true);

    try {
      const bridge = await getBridge();
      const endpoint =
        body.call_format === "openai"
          ? "test_panel/generate_openai"
          : "test_panel/generate";
      const resp = await bridge.apiPost(endpoint, body);

      const parsed = parseGenResponse(resp);
      if (!parsed.images || !parsed.images.length) {
        throw new Error(parsed.message || JSON.stringify(resp).slice(0, 200));
      }
      if (parsed.merge_info) {
        displayMergeInfo(parsed.merge_info);
      }

      displayResults(parsed.images, body);
      // 出图成功后刷新点数台账（新消耗已写入统计）
      await loadUsageStats();
    } catch (err) {
      const msg = err?.message || String(err);
      showError(msg);
    } finally {
      isGenerating = false;
      setLoading(false);
    }
  }

  // ===== 合并步骤展示 =====
  function displayMergeInfo(info) {
    hide(els.emptyState);
    els.mergeSteps.innerHTML = "";

    const steps = [];

    if (info.nai_prompt) {
      steps.push({ label: "NAI 风格提示词（原样保留）", value: info.nai_prompt });
    }

    if (info.nl_prompt) {
      steps.push({ label: "自然语言提示词（待转译）", value: info.nl_prompt });
    }

    if (info.nl_prompt && info.translated_nl) {
      const same = info.translated_nl === info.nl_prompt;
      steps.push({
        label: same ? "转译结果（未配置转译模型，原样使用）" : "转译结果（模型转译为 NAI 标签）",
        value: info.translated_nl,
      });
    }

    steps.push({ label: "完整 Prompt（发送至生图站点）", value: info.full_prompt, highlight: true });

    steps.forEach((step, idx) => {
      const row = document.createElement("div");
      row.className = "merge-step";

      const num = document.createElement("span");
      num.className = "merge-step-num";
      num.textContent = String(idx + 1);

      const body = document.createElement("div");
      body.className = "merge-step-body";

      const label = document.createElement("div");
      label.className = "merge-step-label";
      label.textContent = step.label;

      const value = document.createElement("div");
      value.className = "merge-step-value" + (step.highlight ? " highlight" : "");
      value.textContent = step.value;

      body.appendChild(label);
      body.appendChild(value);
      row.appendChild(num);
      row.appendChild(body);
      els.mergeSteps.appendChild(row);
    });

    show(els.mergeInfo);
  }

  function hideMergeInfo() {
    hide(els.mergeInfo);
  }

  // ===== UI 状态控制 =====
  function setLoading(loading) {
    if (loading) {
      hide(els.emptyState);
      hide(els.errorState);
      show(els.loadingState);
    } else {
      hide(els.loadingState);
    }
    els.generateBtn.disabled = loading || isInitializing;
    els.resetBtn.disabled = loading;
    updateTrialUI(trialStatus);
  }

  function showError(msg) {
    hide(els.emptyState);
    hide(els.loadingState);
    hide(els.resultGrid);
    hideMergeInfo();
    show(els.errorState);
    els.errorMsg.textContent = msg || "未知错误";
  }

  function hideError() {
    hide(els.errorState);
  }

  function hideResults() {
    hide(els.resultGrid);
    hide(els.resultMeta);
    hideMergeInfo();
    show(els.emptyState);
  }

  function displayResults(images, requestBody) {
    hide(els.emptyState);
    hide(els.errorState);

    const styleNames = {
      vertical: "韩漫小清新风",
      comicDoujin: "漫画同人风",
      r18: "2.5D唯美风",
      lolita25d: "2.5D唯美风（萝）",
      anime: "本子里番风",
      galgame: "GalGame风",
      custom: "自定义",
    };
    const formatLabel = requestBody.call_format === "openai" ? getActiveOpenaiChannelLabel(requestBody.channel) : "NAI直连";
    const metaText = `${styleNames[requestBody.style] || requestBody.style} · ${sizeDisplayName(requestBody.size)} · ${images.length} UNIT · ${formatLabel}`;
    setBadge(els.resultMeta, metaText, "badge-tech-success");
    show(els.resultMeta);

    els.resultGrid.innerHTML = "";
    els.resultGrid.className = "result-grid";

    if (images.length > 1) {
      els.resultGrid.classList.add(images.length === 2 ? "cols-2" : "cols-4");
    }

    images.forEach((item, idx) => {
      const b64 = item.b64_json || item.b64 || item;
      const wrap = document.createElement("div");
      wrap.className = "result-item";

      const label = document.createElement("span");
      label.className = "result-item-label";
      label.textContent = `${idx + 1} / ${images.length}`;
      wrap.appendChild(label);

      const img = document.createElement("img");
      img.src = "data:image/png;base64," + b64;
      img.alt = `生成结果 ${idx + 1}`;
      // AUD-29：结果图是「按钮」，键盘 Enter / Space 与点击等价；
      // 只加语义属性，不套 <button>，避免默认盒模型/背景改变外观
      img.setAttribute("role", "button");
      img.setAttribute("tabindex", "0");
      img.setAttribute("aria-label", `放大查看第 ${idx + 1} 张生成结果`);
      img.addEventListener("click", () => openLightbox(img.src, img));
      bindKeyActivate(img, () => openLightbox(img.src, img));
      wrap.appendChild(img);

      const actions = document.createElement("div");
      actions.className = "result-item-actions";

      const dlBtn = document.createElement("button");
      dlBtn.className = "result-item-action";
      dlBtn.textContent = "下载";
      dlBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadImage(b64, idx + 1);
      });
      actions.appendChild(dlBtn);

      wrap.appendChild(actions);
      els.resultGrid.appendChild(wrap);
    });

    show(els.resultGrid);
  }

  // ===== 图片放大（AUD-29 键盘可达 + AUD-53 样式迁入 studio.css） =====
  // 语义是模态对话框：role=dialog + aria-modal，Esc 关闭，打开时聚焦关闭按钮，
  // 关闭后焦点回到触发元素，Tab 不跑到遮罩底下的页面里。
  let lightboxClose = null;

  function openLightbox(src, trigger) {
    if (lightboxClose) return; // 已有一层遮罩：不叠层
    const origin =
      trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    const lb = document.createElement("div");
    lb.className = "lightbox";
    lb.setAttribute("role", "dialog");
    lb.setAttribute("aria-modal", "true");
    lb.setAttribute("aria-label", "图片放大查看");
    lb.tabIndex = -1;

    const img = document.createElement("img");
    img.src = src;
    img.alt = "放大的图片";
    img.addEventListener("click", (e) => e.stopPropagation());
    lb.appendChild(img);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "lightbox-close";
    closeBtn.setAttribute("aria-label", "关闭放大查看（Esc）");
    closeBtn.innerHTML = '<span aria-hidden="true">✕</span>';
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      close();
    });
    lb.appendChild(closeBtn);

    function onKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === "Tab") {
        // 遮罩里只有关闭按钮一个可聚焦点，Tab 就停在它上面
        event.preventDefault();
        closeBtn.focus();
      }
    }

    function close() {
      document.removeEventListener("keydown", onKeydown, true);
      lb.remove();
      lightboxClose = null;
      if (origin && typeof origin.focus === "function") origin.focus();
    }

    // 点遮罩空白处关闭（点图片本身不关闭，沿用原交互）
    lb.addEventListener("click", () => close());
    document.addEventListener("keydown", onKeydown, true);
    document.body.appendChild(lb);
    lightboxClose = close;
    closeBtn.focus();
  }

  function downloadImage(b64, index) {
    const link = document.createElement("a");
    link.href = "data:image/png;base64," + b64;
    link.download = `nai_test_${Date.now()}_${index}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  // ===== 重置参数 =====
  function resetParams() {
    clearCache();
    els.naiPrompt.value = "";
    els.nlPrompt.value = "";
    els.sampler.value = "k_dpmpp_2m_sde";
    els.steps.value = "24";
    els.scale.value = "6";
    els.cfg.value = "1";
    els.noiseSchedule.value = "karras";
    els.model.value = "nai-diffusion-4-5-full";
    slotState.appliedId = null;
    els.style.value = slotState.enabled ? "custom" : "vertical";
    updateSizeOptionsUI();
    els.size.value = "竖图";
    els.count.value = "1";
    els.negative.value = "";
    els.customArtists.value = "";
    clearReferenceImage();
    els.refStrength.value = "0.7";
    els.refMode.value = "vibe";
    els.refNoise.value = "0.7";
    els.openaiSeed.value = "-1";
    els.directorAction.value = "";
    clearCharRows();
    toggleCustomArtists();
    currentOpenaiChannel = "auto";
    renderOpenaiChannelSelector();
    setCallFormat("direct");
    const active = slotState.enabled && slotState.slots.find(
      (slot) => String(slot.id) === slotState.activeId
    );
    if (active) applySlotToPanel(active);
    else refreshSlotStatus();
    saveCache();
  }

  // ===== 调用格式切换（NAI 直连 / OpenAI 兼容） =====
  function initFormatToggle() {
    formatToggleBtns = Array.from(
      els.callFormat.querySelectorAll(".format-toggle-btn")
    );
    formatToggleBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var fmt = btn.getAttribute("data-format");
        if (fmt === currentCallFormat) return;
        setCallFormat(fmt, true);
        saveCache();
      });
    });
  }

  function getOpenaiChannels() {
    return Array.isArray(panelConfig?.openai_channels) ? panelConfig.openai_channels : [];
  }

  function getActiveOpenaiChannelLabel(overrideChannel) {
    const channels = getOpenaiChannels();
    if (!channels.length) return upstreamLabel;
    const target = overrideChannel || currentOpenaiChannel || "auto";
    if (target === "primary" || target === "backup") {
      const matched = channels.find((ch) => ch.id === target);
      if (matched) return matched.name || upstreamLabel;
    }
    const active = channels.find((ch) => ch.is_active) || channels.find((ch) => ch.configured) || channels[0];
    return active?.name || upstreamLabel;
  }

  function updateOpenaiChannelStatusUI() {
    if (!els.openaiConfigStatus || !panelConfig) return;
    const channels = getOpenaiChannels();
    if (!channels.length) {
      const available = Boolean(panelConfig.openai_available);
      els.openaiConfigStatusText.textContent = available
        ? upstreamLabel + " 已配置：" + (panelConfig.openai_api_base_url || "")
        : upstreamLabel + " 未配置：请在插件设置填写渠道接口地址和 API Key";
      els.openaiConfigStatus.querySelector(".status-dot").className =
        "status-dot " + (available ? "ok" : "error");
      return;
    }

    const active = channels.find((ch) => ch.is_active) || channels[0];
    const configuredList = channels.filter((ch) => ch.configured);
    if (currentOpenaiChannel === "primary" || currentOpenaiChannel === "backup") {
      const chosen = channels.find((ch) => ch.id === currentOpenaiChannel);
      if (chosen && chosen.configured) {
        const keyHint = chosen.has_key ? "" : "（未填 Key）";
        els.openaiConfigStatusText.textContent =
          `当前测试渠道：${chosen.name}${keyHint} · ${chosen.base_url}`;
        els.openaiConfigStatus.querySelector(".status-dot").className = "status-dot ok";
      } else {
        els.openaiConfigStatusText.textContent =
          `所选渠道未配置：请在插件设置填写「${chosen ? chosen.slot_label : currentOpenaiChannel}」的接口地址`;
        els.openaiConfigStatus.querySelector(".status-dot").className = "status-dot error";
      }
      return;
    }

    if (configuredList.length) {
      const primaryTarget = active.configured ? active : configuredList[0];
      const backupTarget = channels.find((ch) => ch.id !== primaryTarget.id && ch.configured);
      const fallbackNote =
        backupTarget && panelConfig.openai_enable_fallback !== false
          ? `（备选：${backupTarget.name}）`
          : "";
      els.openaiConfigStatusText.textContent =
        `自动主备：优先 ${primaryTarget.name} · ${primaryTarget.base_url}${fallbackNote}`;
      els.openaiConfigStatus.querySelector(".status-dot").className = "status-dot ok";
    } else {
      els.openaiConfigStatusText.textContent =
        upstreamLabel + " 未配置：请在插件设置填写至少一条渠道的接口地址和 API Key";
      els.openaiConfigStatus.querySelector(".status-dot").className = "status-dot error";
    }
  }

  function renderOpenaiChannelSelector() {
    const wrap = els.openaiChannelWrap;
    const group = els.openaiChannelGroup;
    if (!wrap || !group) return;
    const channels = getOpenaiChannels();
    if (!channels.length || currentCallFormat !== "openai") {
      hide(wrap);
      if (els.openaiSetDefaultChannelBtn) hide(els.openaiSetDefaultChannelBtn);
      updateOpenaiChannelStatusUI();
      return;
    }

    if (
      currentOpenaiChannel !== "auto" &&
      !channels.some((ch) => ch.id === currentOpenaiChannel && ch.configured)
    ) {
      currentOpenaiChannel = "auto";
    }

    show(wrap);
    group.innerHTML = "";

    const active = channels.find((ch) => ch.is_active) || channels[0];
    const configuredCount = channels.filter((ch) => ch.configured).length;
    const autoBtn = document.createElement("button");
    autoBtn.type = "button";
    autoBtn.className = "channel-toggle-btn" + (currentOpenaiChannel === "auto" ? " active" : "");
    autoBtn.dataset.channel = "auto";
    const autoTop = document.createElement("div");
    autoTop.className = "channel-toggle-top";
    const autoDot = document.createElement("span");
    autoDot.className = "format-toggle-dot";
    const autoLabel = document.createElement("span");
    autoLabel.className = "channel-toggle-label";
    autoLabel.textContent = "自动（主备）";
    autoTop.append(autoDot, autoLabel);
    const autoSub = document.createElement("span");
    autoSub.className = "channel-toggle-sub";
    autoSub.textContent = configuredCount
      ? `默认: ${active.configured ? active.name : configuredCount + "条可用"}`
      : "未配置渠道";
    autoBtn.append(autoTop, autoSub);
    autoBtn.addEventListener("click", () => {
      if (currentOpenaiChannel === "auto") return;
      currentOpenaiChannel = "auto";
      renderOpenaiChannelSelector();
      saveCache();
    });
    group.appendChild(autoBtn);

    channels.forEach((ch) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "channel-toggle-btn" + (currentOpenaiChannel === ch.id ? " active" : "");
      btn.dataset.channel = ch.id;
      btn.disabled = !ch.configured;

      const top = document.createElement("div");
      top.className = "channel-toggle-top";
      const dot = document.createElement("span");
      dot.className = "format-toggle-dot";
      const label = document.createElement("span");
      label.className = "channel-toggle-label";
      label.textContent = ch.name || ch.slot_label;
      top.append(dot, label);

      if (ch.is_active && ch.configured) {
        const badge = document.createElement("span");
        badge.className = "channel-toggle-badge";
        badge.textContent = "默认";
        top.appendChild(badge);
      }

      const sub = document.createElement("span");
      sub.className = "channel-toggle-sub";
      sub.textContent = ch.configured ? ch.base_url : `${ch.slot_label} 未配置`;

      btn.append(top, sub);
      btn.addEventListener("click", () => {
        if (!ch.configured || currentOpenaiChannel === ch.id) return;
        currentOpenaiChannel = ch.id;
        renderOpenaiChannelSelector();
        saveCache();
      });
      group.appendChild(btn);
    });

    if (els.openaiSetDefaultChannelBtn) {
      const selected = channels.find((ch) => ch.id === currentOpenaiChannel);
      const canPromote =
        selected && selected.configured && !selected.is_active;
      if (canPromote) {
        show(els.openaiSetDefaultChannelBtn);
      } else {
        hide(els.openaiSetDefaultChannelBtn);
      }
    }
    updateOpenaiChannelStatusUI();
  }

  async function switchGlobalDefaultChannel() {
    if (currentOpenaiChannel !== "primary" && currentOpenaiChannel !== "backup") return;
    const btn = els.openaiSetDefaultChannelBtn;
    if (btn) btn.disabled = true;
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiPost("test_panel/channel_switch", {
        channel: currentOpenaiChannel,
      });
      const data = (resp && resp.data) ? resp.data : resp;
      if (panelConfig && data) {
        if (Array.isArray(data.openai_channels)) {
          panelConfig.openai_channels = data.openai_channels;
        }
        if (data.openai_active_channel) {
          panelConfig.openai_active_channel = data.openai_active_channel;
        }
        if (data.openai_api_base_url) {
          panelConfig.openai_api_base_url = data.openai_api_base_url;
        }
      }
      renderOpenaiChannelSelector();
      if (els.openaiConfigStatusText) {
        els.openaiConfigStatusText.textContent =
          `已将「${getActiveOpenaiChannelLabel()}」设为全局默认渠道`;
      }
    } catch (err) {
      showError(err?.message || String(err));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function setCallFormat(fmt, warnOnClamp) {
    currentCallFormat = fmt;
    formatToggleBtns.forEach(function (btn) {
      var active = btn.getAttribute("data-format") === fmt;
      btn.classList.toggle("active", active);
    });
    var openai = fmt === "openai";
    if (openai) {
      show(els.refUploadWrap);
      show(els.refModeWrap);
      show(els.openaiSeedWrap);
      show(els.directorActionWrap);
      show(els.charListWrap);
      if (els.openaiConfigStatus) show(els.openaiConfigStatus);
      els.callFormatHint.textContent =
        `使用插件设置中的 ${upstreamLabel} 渠道地址和密钥。`;
      els.trialBtn.title = "试用生成仅支持 NAI 直连格式";
    } else {
      hide(els.refUploadWrap);
      hide(els.refStrengthWrap);
      hide(els.refModeWrap);
      hide(els.refNoiseWrap);
      hide(els.openaiSeedWrap);
      hide(els.directorActionWrap);
      hide(els.charListWrap);
      if (els.openaiConfigStatus) hide(els.openaiConfigStatus);
      if (els.openaiChannelWrap) hide(els.openaiChannelWrap);
      els.callFormatHint.textContent =
        "直连 nai.sta1n.cn 原生接口生成。";
      els.trialBtn.title = "";
      loadTrialStatus();
    }
    renderOpenaiChannelSelector();
    updateTrialUI(trialStatus);
    applyRefModeUI();
    updateModelOptionsUI();
    updateSizeOptionsUI();
    // AUD-27：切换通道后立刻按下新通道的上限夹取 scale（切换时给出提示）
    applyScaleLimit(warnOnClamp);
    updateCostBadge();
    if (referenceImages.length) {
      renderRefGrid();
    }
  }

  function handleReferenceFileChange() {
    if (!els.refFile || !els.refFile.files) return;
    addRefImages(els.refFile.files);
    // 允许再次选择同一批文件
    els.refFile.value = "";
  }

  // ===== 载入默认负面词 =====
  async function loadDefaultNegative() {
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiGet("test_panel/config");
      const config = (resp && resp.data) ? resp.data : resp;
      if (config.default_negative) {
        els.negative.value = config.default_negative;
      } else {
        fallbackDefaultNegative();
      }
    } catch (e) {
      fallbackDefaultNegative();
    }
    saveCache();
  }

  function fallbackDefaultNegative() {
    els.negative.value =
      "{{bad anatomy}},{bad feet},bad hands,{{{bad proportions}}},{blurry},cloned face,cropped," +
      "{{{deformed}}},{{{disfigured}}},error,{{{extra arms}}},{extra digit},{{{extra legs}}},extra limbs," +
      "{{extra limbs}},{fewer digits},{{{fused fingers}}},gross proportions,ink eyes,ink hair," +
      "jpeg artifacts,{{{{long neck}}}},low quality,{malformed limbs},{{missing arms}},{missing fingers}," +
      "{{missing legs}},{{{more than 2 nipples}}},mutated hands,{{{mutation}}},normal quality,owres," +
      "{{poorly drawn face}},{{poorly drawn hands}},reen eyes,signature,text,{{too many fingers}}," +
      "{{{ugly}}},username,uta,watermark,worst quality,{{{more than 2 legs}}}";
  }

  // ===== 试用生成 =====
  async function loadTrialStatus() {
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiGet("test_panel/trial_status");
      const status = (resp && resp.data) ? resp.data : resp;
      updateTrialUI(status);
    } catch (err) {
      updateTrialUI(null);
    }
  }

  function updateTrialUI(status) {
    trialStatus = status;
    els.trialBtn.disabled = isInitializing || isGenerating ||
      currentCallFormat !== "direct" || !status?.available;
    if (!status || currentCallFormat !== "direct") {
      hide(els.trialStatus);
      return;
    }
    const remaining = status.remaining || 0;
    const used = status.used || 0;
    const max = status.max_uses || 3;

    if (status.available) {
      show(els.trialStatus);
      els.trialStatusText.textContent = `🌟 试用生成可用 · 已用 ${used}/${max} 次 · 剩余 ${remaining} 次`;
    } else if (status.key_loaded && used >= max) {
      show(els.trialStatus);
      els.trialStatusText.textContent = `⚠ 试用次数已达上限（${max} 次）。请配置自己的密钥后使用正式生图。`;
    } else {
      hide(els.trialStatus);
    }
  }

  async function trialGenerate() {
    if (isGenerating || isInitializing || currentCallFormat !== "direct" ||
        !trialStatus?.available) return;

    const body = buildRequestBody();
    if (!body.nai_prompt && !body.nl_prompt) {
      showError("请至少填写一个提示词框（NAI 风格或自然语言）。");
      return;
    }

    body.n = 1;
    lastRequestBody = body;
    lastRequestWasTrial = true;
    isGenerating = true;
    hideError();
    hideResults();
    hideMergeInfo();
    setLoading(true);
    els.loadingText.textContent = "正在使用试用密钥转译 + 生成...";

    try {
      const bridge = await getBridge();
      const resp = await bridge.apiPost("test_panel/trial_generate", body);

      const parsed = parseGenResponse(resp);
      if (!parsed.images || !parsed.images.length) {
        throw new Error(parsed.message || JSON.stringify(resp).slice(0, 200));
      }

      if (parsed.merge_info) displayMergeInfo(parsed.merge_info);
      displayResults(parsed.images, body);

      if (parsed.trial_used != null && parsed.trial_remaining != null) {
        updateTrialUI({ available: parsed.trial_remaining > 0, key_loaded: true, used: parsed.trial_used, max_uses: 3, remaining: parsed.trial_remaining });
      } else {
        await loadTrialStatus();
      }
      await loadUsageStats();
    } catch (err) {
      const msg = err?.message || String(err);
      showError(msg);
      await loadTrialStatus();
    } finally {
      isGenerating = false;
      setLoading(false);
    }
  }

  // ===== 点数用量统计（05 卡片） =====

  // 柱状图 + 趋势折线：rows 为 [{date, cost, count, failed}]，按日期升序。
  function renderUsageChart(rows) {
    if (!els.usageChart) return;
    if (!rows || !rows.length) {
      els.usageChart.innerHTML = "";
      return;
    }
    const W = 720;
    const H = 210;
    const padL = 34;
    const padR = 10;
    const padT = 14;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const n = rows.length;
    const peak = Math.max(
      1,
      ...rows.map((r) => Math.max(r.cost || 0, r.upstream_cost || 0))
    );
    const slot = innerW / n;
    const barW = Math.max(1.5, Math.min(slot * 0.62, 26));
    const yOf = (value) => padT + innerH - (value / peak) * innerH;

    const parts = [];
    // 网格线与 Y 轴刻度（4 档）
    for (let i = 0; i <= 4; i += 1) {
      const value = Math.round((peak * i) / 4);
      const y = yOf((peak * i) / 4);
      parts.push(
        `<line class="usage-grid-line" x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" />`
      );
      parts.push(
        `<text class="usage-axis-text" x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end">${value}</text>`
      );
    }

    const centers = [];
    const upstreamCenters = [];
    rows.forEach((row, index) => {
      const cx = padL + slot * (index + 0.5);
      const cost = row.cost || 0;
      const upstreamCost = row.upstream_cost || 0;
      const y = yOf(cost);
      centers.push([cx, y]);
      upstreamCenters.push([cx, yOf(upstreamCost)]);
      const barH = Math.max(cost > 0 ? 1.5 : 0, padT + innerH - y);
      const title = `${row.date} · 估算 ${cost} 点 / ${row.count || 0} 张${
        row.failed ? ` · 失败 ${row.failed} 次` : ""
      }${upstreamCost ? ` · 上游实际 ${upstreamCost} 点` : ""}`;
      if (barH > 0) {
        parts.push(
          `<rect class="usage-bar" style="--i:${index}" x="${(cx - barW / 2).toFixed(2)}" y="${y.toFixed(
            2
          )}" width="${barW.toFixed(2)}" height="${barH.toFixed(2)}" rx="2"><title>${title}</title></rect>`
        );
      } else {
        // 零消耗日：画一个贴地的占位点，保持日期轴连续
        parts.push(
          `<rect class="usage-bar" style="--i:${index}" x="${(cx - barW / 2).toFixed(2)}" y="${(
            padT +
            innerH -
            1.5
          ).toFixed(2)}" width="${barW.toFixed(2)}" height="1.5" rx="0.75" opacity="0.45"><title>${title}</title></rect>`
        );
      }
    });

    if (centers.length > 1) {
      const points = centers.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
      parts.push(`<polyline class="usage-line" points="${points}" />`);
    }
    // 上游实际扣费（余额同步）：虚线叠加在估算值上，避免两个口径混在一起。
    if (rows.some((row) => (row.upstream_cost || 0) > 0)) {
      const upstreamPoints = upstreamCenters
        .map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`)
        .join(" ");
      parts.push(
        `<polyline class="usage-line usage-line-upstream" points="${upstreamPoints}" />`
      );
    }

    // X 轴标签：最多 10 个，避免拥挤
    const step = Math.max(1, Math.ceil(n / 10));
    rows.forEach((row, index) => {
      if (index % step !== 0 && index !== n - 1) return;
      const cx = padL + slot * (index + 0.5);
      parts.push(
        `<text class="usage-axis-text" x="${cx.toFixed(2)}" y="${H - 8}" text-anchor="middle">${row.date.slice(
          5
        )}</text>`
      );
    });

    els.usageChart.innerHTML =
      `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="每日点数消耗">${parts.join("")}</svg>`;
  }

  function renderUsageSummary(payload) {
    if (!els.usageSummary) return;
    const window_ = (payload.windows || {})[String(usageDays)] || {};
    const overall = payload.overall || {};
    const today = payload.today || {};
    const since = payload.first_day ? `自 ${payload.first_day}` : "暂无记录";
    const cards = [
      { label: "TODAY // 今日", value: today.cost || 0, unit: "点", sub: `${today.count || 0} 张` },
      {
        label: `LAST ${usageDays}D // 近 ${usageDays} 日`,
        value: window_.cost || 0,
        unit: "点",
        sub: `${window_.count || 0} 张 · 日均 ${window_.avg_cost || 0}`,
      },
      {
        label: "PEAK // 峰值",
        value: window_.peak_cost || 0,
        unit: "点",
        sub: window_.peak_date || "—",
      },
      {
        label: "TOTAL // 累计",
        value: overall.cost || 0,
        unit: "点",
        sub: `${overall.count || 0} 张 · ${since}`,
      },
    ];
    const upstream = payload.upstream || {};
    const upstreamWindow = window_.upstream_cost || 0;
    const upstreamOverall = overall.upstream_cost || 0;
    if (
      payload.upstream_enabled ||
      upstreamWindow ||
      upstreamOverall ||
      upstream.balance != null
    ) {
      const syncedAt = upstream.checked_at
        ? new Date(upstream.checked_at * 1000).toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
          })
        : "—";
      let sub = "等待余额同步";
      if (upstream.balance != null) {
        sub = `余额 ${upstream.balance} 点 · ${syncedAt} 同步`;
      } else if (upstream.last_error) {
        sub = "同步异常";
      }
      cards.push({
        label: "UPSTREAM // 上游实际",
        value: upstreamWindow,
        unit: "点",
        sub,
      });
    }
    els.usageSummary.innerHTML = cards
      .map(
        (card) =>
          `<div class="usage-stat"><span class="usage-stat-label">${card.label}</span>` +
          `<span class="usage-stat-value">${card.value}<span class="usage-unit">${card.unit}</span></span>` +
          `<span class="usage-stat-sub">${card.sub}</span></div>`
      )
      .join("");
  }

  function renderUsageBreakdown(payload) {
    if (!els.usageBreakdown) return;
    const groups = (payload.breakdowns || {})[String(usageDays)] || {};
    const labels = { model: "MODEL", size: "SIZE", transport: "CHANNEL" };
    els.usageBreakdown.replaceChildren();
    Object.keys(labels).forEach((field) => {
      const items = groups[field] || [];
      if (!items.length) return;
      const row = document.createElement("div");
      row.className = "usage-bd-row";
      const label = document.createElement("span");
      label.className = "usage-bd-tag";
      label.textContent = labels[field];
      const chips = document.createElement("span");
      chips.className = "usage-bd-items";
      items.forEach((item) => {
        const chip = document.createElement("span");
        chip.className = "usage-bd-item";
        chip.textContent = `${item.name} · ${item.cost} 点`;
        chips.appendChild(chip);
      });
      row.append(label, chips);
      els.usageBreakdown.appendChild(row);
    });
  }

  function renderUsage() {
    if (!usageData) return;
    const series = usageData.series || [];
    const rows = series.slice(-usageDays);
    const overall = usageData.overall || {};
    const hasCost =
      (overall.cost || 0) > 0 ||
      (overall.upstream_cost || 0) > 0 ||
      (usageData.upstream && usageData.upstream.balance != null);
    if (els.usageEmpty) els.usageEmpty.classList.toggle("hidden", hasCost);
    renderUsageSummary(usageData);
    renderUsageChart(rows);
    renderUsageBreakdown(usageData);
  }

  async function loadUsageStats() {
    if (!els.usageChart) return;
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiGet("test_panel/usage");
      // 宿主 Bridge 会自动解包 handler 返回 JSON 的 data 字段（response.data?.data ?? response.data），
      // 因此 resp 可能已是数据本体；兼容两种形态，与 loadTokenStatus 的取值方式保持一致。
      usageData = (resp && resp.data) ? resp.data : resp;
      if (!usageData || typeof usageData !== "object") throw new Error("返回数据为空");
      if (els.usageDisabled) {
        els.usageDisabled.classList.toggle("hidden", usageData.enabled !== false);
      }
      if (els.usageError) els.usageError.classList.add("hidden");
      if (usageData.enabled === false) {
        if (els.usageSummary) els.usageSummary.innerHTML = "";
        if (els.usageChart) els.usageChart.innerHTML = "";
        if (els.usageBreakdown) els.usageBreakdown.innerHTML = "";
        if (els.usageEmpty) els.usageEmpty.classList.add("hidden");
        return;
      }
      renderUsage();
    } catch (err) {
      const msg = err?.message || String(err);
      if (els.usageError) {
        els.usageError.textContent = `用量统计加载失败：${msg}`;
        els.usageError.classList.remove("hidden");
      }
    }
  }

  // ===== Saved image gallery =====
  function formatGallerySize(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return "";
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB"];
    let size = bytes / 1024;
    let unit = units[0];
    for (let index = 1; size >= 1024 && index < units.length; index++) {
      size /= 1024;
      unit = units[index];
    }
    return `${size.toFixed(size >= 10 ? 0 : 1)} ${unit}`;
  }

  function updateGalleryImageNavigation() {
    const absoluteIndex = galleryOffset + galleryIndex;
    els.galleryImageInfo.textContent = galleryIndex >= 0
      ? `${absoluteIndex + 1} / ${galleryTotal}`
      : "";
    els.galleryImagePrev.disabled = absoluteIndex <= 0;
    els.galleryImageNext.disabled =
      galleryIndex < 0 || absoluteIndex >= galleryTotal - 1;
  }

  async function getGalleryPage(offset, request) {
    const bridge = await getBridge();
    const payload = { offset, limit: GALLERY_PAGE_SIZE };
    if (galleryQuery) payload.query = galleryQuery;
    const data = unwrapData(await bridge.apiPost("test_panel/gallery", payload)) || {};
    if (request !== galleryRequest || !els.galleryDialog.open) return null;
    return data;
  }

  function renderGalleryMetadata(metadata) {
    if (!els.galleryMetaList) return;
    els.galleryMetaList.replaceChildren();
    if (!metadata || typeof metadata !== "object") {
      hide(els.galleryMetaList);
      return;
    }
    const labels = [
      ["model", "模型"],
      ["size", "尺寸"],
      ["steps", "步数"],
      ["scale", "Scale"],
      ["cfg", "CFG"],
      ["sampler", "采样器"],
      ["seed", "Seed"],
      ["mode", "模式"],
    ];
    let count = 0;
    labels.forEach(([key, label]) => {
      const value = metadata[key];
      if (value === undefined || value === null || value === "") return;
      const chip = document.createElement("span");
      chip.className = "gallery-meta-chip";
      chip.textContent = `${label}: ${value}`;
      els.galleryMetaList.appendChild(chip);
      count++;
    });
    if (count) show(els.galleryMetaList);
    else hide(els.galleryMetaList);
  }

  // 相册「发到生图台」：只回填参数（提示词/画师串/模型/尺寸/步数/scale/cfg/采样器/负面/seed）。
  document.addEventListener("nai:apply-gallery-record", (event) => {
    const detail = event && event.detail;
    if (!detail) return;
    applyGalleryRecordToPanel(detail);
  });

  function applyGalleryRecordToPanel(image) {
    if (!image) return;
    const prompt = typeof image.prompt === "string" ? image.prompt : "";
    const meta = image.metadata && typeof image.metadata === "object" ? image.metadata : {};
    if (prompt) {
      els.naiPrompt.value = prompt;
      els.nlPrompt.value = "";
    }
    if (meta.artist !== undefined && meta.artist !== null) {
      slotState.appliedId = null;
      els.style.value = "custom";
      els.customArtists.value = String(meta.artist);
      toggleCustomArtists();
      refreshSlotStatus();
    }
    if (meta.model && Array.from(els.model.options).some((o) => o.value === String(meta.model))) {
      els.model.value = String(meta.model);
    }
    if (meta.size) {
      const sizeValue = String(meta.size);
      if (Array.from(els.size.options).some((o) => o.value === sizeValue)) {
        els.size.value = sizeValue;
      }
    }
    if (meta.steps != null) els.steps.value = String(meta.steps);
    if (meta.scale != null) els.scale.value = String(meta.scale);
    if (meta.cfg != null) els.cfg.value = String(meta.cfg);
    if (meta.sampler && Array.from(els.sampler.options).some((o) => o.value === String(meta.sampler))) {
      els.sampler.value = String(meta.sampler);
    }
    if (meta.negative !== undefined && meta.negative !== null) {
      els.negative.value = String(meta.negative);
    }
    if (meta.seed != null && meta.seed !== "random" && els.openaiSeed) {
      const parsedSeed = parseInt(meta.seed, 10);
      if (!Number.isNaN(parsedSeed) && parsedSeed >= 0) {
        els.openaiSeed.value = String(parsedSeed);
      }
    }
    updateCostBadge();
    saveCache();
    els.galleryDialog.close();
  }

  async function loadGallery(offset = 0, focusName = "") {
    const request = ++galleryRequest;
    galleryOffset = offset;
    galleryItems = [];
    galleryIndex = -1;
    galleryCurrentImage = null;
    els.galleryTitle.textContent = "画廊";
    els.galleryHint.textContent = "";
    els.galleryStatus.textContent = "正在读取图片…";
    els.galleryPageInfo.textContent = "";
    els.galleryImageInfo.textContent = "";
    els.galleryGrid.replaceChildren();
    els.galleryOriginal.removeAttribute("src");
    els.galleryDownload.removeAttribute("href");
    renderGalleryMetadata(null);
    hide(els.galleryBack);
    hide(els.galleryDownload);
    hide(els.galleryDelete);
    hide(els.galleryViewer);
    show(els.galleryStatus);
    show(els.galleryGrid);
    show(els.galleryPager);
    if (els.gallerySearch?.parentElement?.parentElement) {
      show(els.gallerySearch.parentElement.parentElement);
    }
    if (els.gallerySearchClear) {
      els.gallerySearchClear.classList.toggle("hidden", !galleryQuery);
    }
    els.galleryPrev.disabled = true;
    els.galleryNext.disabled = true;
    els.galleryImagePrev.disabled = true;
    els.galleryImageNext.disabled = true;
    els.galleryRefresh.disabled = true;
    try {
      const data = await getGalleryPage(offset, request);
      if (!data) return;
      const items = Array.isArray(data.items) ? data.items : [];
      galleryTotal = Number(data.total) || 0;
      galleryAllTotal = data.all_total != null ? Number(data.all_total) || 0 : galleryTotal;
      galleryOffset = Number.isInteger(Number(data.offset))
        ? Number(data.offset) : offset;
      galleryItems = items;
      const countText = galleryQuery && galleryAllTotal !== galleryTotal
        ? `匹配 ${galleryTotal} / 共 ${galleryAllTotal} 张`
        : `共 ${galleryTotal} 张`;
      els.galleryHint.textContent = countText +
        (data.saving_enabled === false ? " · 图片历史保存已关闭" : "");
      items.forEach((item, index) => {
        const article = document.createElement("article");
        article.className = "gallery-item";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "gallery-image-btn";
        button.title = "查看原图";
        button.dataset.galleryName = item.name;
        button.setAttribute("aria-label", `查看原图 ${item.name}`);
        if (item.thumbnail_b64) {
          const image = document.createElement("img");
          image.src = "data:image/jpeg;base64," + item.thumbnail_b64;
          image.alt = item.name;
          image.loading = "lazy";
          button.appendChild(image);
        } else {
          button.textContent = "预览不可用";
        }
        button.addEventListener("click", () => openGalleryImage(item, index));
        const caption = document.createElement("p");
        caption.className = "gallery-item-caption";
        caption.textContent = new Date(item.created_at).toLocaleString("zh-CN") +
          (item.width && item.height ? ` · ${item.width} × ${item.height}` : "");
        const prompt = document.createElement("p");
        prompt.className = "gallery-item-prompt";
        prompt.textContent = item.prompt_preview || "提示词未记录";
        article.append(button, prompt, caption);
        els.galleryGrid.appendChild(article);
      });
      if (items.length) hide(els.galleryStatus);
      else els.galleryStatus.textContent = galleryQuery
        ? `未找到包含「${galleryQuery}」的图片`
        : "还没有已保存的图片";
      els.galleryPageInfo.textContent =
        `${Math.floor(galleryOffset / GALLERY_PAGE_SIZE) + 1} / ${Math.max(1, Math.ceil(galleryTotal / GALLERY_PAGE_SIZE))}`;
      els.galleryPrev.disabled = galleryOffset === 0;
      els.galleryNext.disabled = galleryOffset + items.length >= galleryTotal;
      if (focusName) {
        Array.from(els.galleryGrid.querySelectorAll("[data-gallery-name]"))
          .find((button) => button.dataset.galleryName === focusName)
          ?.focus();
      }
    } catch (err) {
      if (request === galleryRequest && els.galleryDialog.open) {
        els.galleryStatus.textContent = `读取画廊失败：${err?.message || err}`;
      }
    } finally {
      if (request === galleryRequest) els.galleryRefresh.disabled = false;
    }
  }

  async function openGalleryImage(item, index, focusBack = true) {
    const request = ++galleryRequest;
    galleryIndex = index;
    galleryCurrentImage = null;
    els.galleryTitle.textContent = "图片预览";
    const dimensions = item.width && item.height
      ? `${item.width} × ${item.height}` : "";
    const fileSize = formatGallerySize(item.size_bytes);
    els.galleryHint.textContent =
      [item.name, dimensions, fileSize].filter(Boolean).join(" · ");
    els.galleryStatus.textContent = "正在读取原图…";
    els.galleryPrompt.textContent = "";
    els.galleryPrompt.dataset.value = "";
    els.galleryCopyPrompt.disabled = true;
    if (els.galleryApplyPrompt) els.galleryApplyPrompt.disabled = true;
    if (els.galleryDelete) els.galleryDelete.disabled = true;
    renderGalleryMetadata(null);
    els.galleryOriginal.removeAttribute("src");
    els.galleryDownload.removeAttribute("href");
    hide(els.galleryGrid);
    hide(els.galleryPager);
    hide(els.galleryDownload);
    hide(els.galleryDelete);
    hide(els.galleryViewer);
    if (els.gallerySearch?.parentElement?.parentElement) {
      hide(els.gallerySearch.parentElement.parentElement);
    }
    show(els.galleryBack);
    show(els.galleryStatus);
    els.galleryImagePrev.disabled = true;
    els.galleryImageNext.disabled = true;
    els.galleryImageInfo.textContent = "读取中…";
    try {
      const bridge = await getBridge();
      const image = unwrapData(await bridge.apiPost("test_panel/gallery_image", { name: item.name }));
      if (request !== galleryRequest || !els.galleryDialog.open) return;
      if (!image?.b64_json || !["image/png", "image/jpeg", "image/webp"].includes(image.mime_type)) {
        throw new Error("图片格式无效");
      }
      galleryCurrentImage = image;
      const src = `data:${image.mime_type};base64,${image.b64_json}`;
      els.galleryOriginal.src = src;
      els.galleryOriginal.alt = item.name;
      const prompt = typeof image.prompt === "string" ? image.prompt : "";
      els.galleryPrompt.textContent = prompt || "提示词未记录";
      els.galleryPrompt.dataset.value = prompt;
      els.galleryCopyPrompt.disabled = !prompt;
      if (els.galleryApplyPrompt) {
        els.galleryApplyPrompt.disabled = !(prompt || (image.metadata && Object.keys(image.metadata).length));
      }
      if (els.galleryDelete) els.galleryDelete.disabled = false;
      renderGalleryMetadata(image.metadata);
      await els.galleryOriginal.decode();
      if (request !== galleryRequest || !els.galleryDialog.open) return;
      els.galleryDownload.href = src;
      els.galleryDownload.download = image.name;
      hide(els.galleryStatus);
      show(els.galleryViewer);
      show(els.galleryDownload);
      show(els.galleryDelete);
      updateGalleryImageNavigation();
      if (focusBack) els.galleryBack.focus();
    } catch (err) {
      if (request === galleryRequest && els.galleryDialog.open) {
        els.galleryStatus.textContent = `读取原图失败：${err?.message || err}`;
        els.galleryImageInfo.textContent = "";
      }
    }
  }

  async function navigateGalleryImage(direction) {
    const targetAbsoluteIndex = galleryOffset + galleryIndex + direction;
    if (targetAbsoluteIndex < 0 || targetAbsoluteIndex >= galleryTotal) return;
    const currentPageEnd = galleryOffset + galleryItems.length;
    if (targetAbsoluteIndex >= galleryOffset && targetAbsoluteIndex < currentPageEnd) {
      await openGalleryImage(
        galleryItems[targetAbsoluteIndex - galleryOffset],
        targetAbsoluteIndex - galleryOffset,
        false
      );
      return;
    }

    const request = ++galleryRequest;
    els.galleryImagePrev.disabled = true;
    els.galleryImageNext.disabled = true;
    els.galleryImageInfo.textContent = "读取中…";
    try {
      const targetOffset =
        Math.floor(targetAbsoluteIndex / GALLERY_PAGE_SIZE) * GALLERY_PAGE_SIZE;
      const data = await getGalleryPage(targetOffset, request);
      if (!data) return;
      const items = Array.isArray(data.items) ? data.items : [];
      const actualOffset = Number.isInteger(Number(data.offset))
        ? Number(data.offset) : targetOffset;
      const targetIndex = targetAbsoluteIndex - actualOffset;
      const item = items[targetIndex];
      if (!item) throw new Error("图片列表已变化，请返回画廊刷新");
      galleryItems = items;
      galleryOffset = actualOffset;
      galleryTotal = Number(data.total) || 0;
      await openGalleryImage(item, targetIndex, false);
    } catch (err) {
      if (request === galleryRequest && els.galleryDialog.open) {
        els.galleryImageInfo.textContent = "读取失败";
        els.galleryStatus.textContent = err?.message || String(err);
        show(els.galleryStatus);
        updateGalleryImageNavigation();
      }
    }
  }

  // ===== 事件绑定 =====
  function bindEvents() {
    els.galleryBtn.addEventListener("click", () => {
      if (!els.galleryDialog.open) els.galleryDialog.showModal();
      loadGallery();
    });
    els.galleryClose.addEventListener("click", () => els.galleryDialog.close());
    els.galleryCopyPrompt.addEventListener("click", async () => {
      const prompt = els.galleryPrompt.dataset.value || "";
      if (!prompt) return;
      try {
        await navigator.clipboard.writeText(prompt);
        els.galleryStatus.textContent = "提示词已复制";
        show(els.galleryStatus);
      } catch {
        els.galleryStatus.textContent = "复制失败，请检查浏览器剪贴板权限";
        show(els.galleryStatus);
      }
    });
    if (els.galleryApplyPrompt) {
      els.galleryApplyPrompt.addEventListener("click", () => {
        applyGalleryRecordToPanel(galleryCurrentImage);
      });
    }
    if (els.galleryDelete) {
      els.galleryDelete.addEventListener("click", async () => {
        const target = galleryItems[galleryIndex];
        if (!target) return;
        if (!window.confirm(`确定要从画廊删除「${target.name}」吗？`)) return;
        els.galleryDelete.disabled = true;
        try {
          const bridge = await getBridge();
          await bridge.apiPost("test_panel/gallery_delete", { name: target.name });
          await loadGallery(galleryOffset);
        } catch (err) {
          els.galleryStatus.textContent = `删除失败：${err?.message || err}`;
          show(els.galleryStatus);
          els.galleryDelete.disabled = false;
        }
      });
    }
    if (els.gallerySearch) {
      els.gallerySearch.addEventListener("input", () => {
        galleryQuery = els.gallerySearch.value.trim();
        if (gallerySearchTimer) clearTimeout(gallerySearchTimer);
        gallerySearchTimer = setTimeout(() => loadGallery(0), 220);
      });
      els.gallerySearch.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          if (gallerySearchTimer) clearTimeout(gallerySearchTimer);
          galleryQuery = els.gallerySearch.value.trim();
          loadGallery(0);
        }
      });
    }
    if (els.gallerySearchClear) {
      els.gallerySearchClear.addEventListener("click", () => {
        galleryQuery = "";
        if (els.gallerySearch) els.gallerySearch.value = "";
        loadGallery(0);
      });
    }
    els.galleryRefresh.addEventListener("click", () => {
      if (!els.galleryViewer.classList.contains("hidden") && galleryItems[galleryIndex]) {
        openGalleryImage(galleryItems[galleryIndex], galleryIndex, false);
      } else {
        loadGallery(galleryOffset);
      }
    });
    els.galleryBack.addEventListener("click", () =>
      loadGallery(galleryOffset, galleryItems[galleryIndex]?.name || ""));
    els.galleryPrev.addEventListener("click", () =>
      loadGallery(Math.max(0, galleryOffset - GALLERY_PAGE_SIZE)));
    els.galleryNext.addEventListener("click", () =>
      loadGallery(galleryOffset + GALLERY_PAGE_SIZE));
    els.galleryImagePrev.addEventListener("click", () => navigateGalleryImage(-1));
    els.galleryImageNext.addEventListener("click", () => navigateGalleryImage(1));
    els.galleryDialog.addEventListener("keydown", (event) => {
      if (!els.galleryDialog.open || els.galleryViewer.classList.contains("hidden") ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target.matches("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        navigateGalleryImage(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        navigateGalleryImage(1);
      }
    });
    els.galleryDialog.addEventListener("close", () => {
      galleryRequest++;
      galleryItems = [];
      galleryIndex = -1;
      galleryCurrentImage = null;
      els.galleryImageInfo.textContent = "";
      els.galleryOriginal.removeAttribute("src");
      els.galleryDownload.removeAttribute("href");
      renderGalleryMetadata(null);
      els.galleryGrid.replaceChildren();
    });
    els.galleryDialog.addEventListener("click", (event) => {
      if (event.target !== els.galleryDialog) return;
      const bounds = els.galleryDialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) {
        els.galleryDialog.close();
      }
    });
    els.model.addEventListener("change", (event) => {
      if (event.isTrusted && slotState.appliedId) {
        slotState.appliedId = null;
        els.style.value = "custom";
        toggleCustomArtists();
        refreshSlotStatus();
      }
      updateSizeOptionsUI();
      updateCostBadge();
      if (referenceImages.length) {
        renderRefGrid();
      }
    });
    // 步数 / 画幅 / 张数变化时实时刷新点数预估
    ["steps", "size", "count"].forEach((key) => {
      const el = els[key];
      if (!el) return;
      el.addEventListener("input", updateCostBadge);
      el.addEventListener("change", updateCostBadge);
    });
    // AUD-27：手填 scale 超过当前通道上限时夹取并提示（放在 change，
    // 不跟用户抢输入；input 事件里改值会打断正在输入的数字）
    els.scale.addEventListener("change", () => applyScaleLimit(true));
    els.style.addEventListener("change", () => {
      const slot = slotState.slots.find((item) => `slot:${item.id}` === els.style.value);
      if (slot) applySlotToPanel(slot);
      else {
        slotState.appliedId = null;
        toggleCustomArtists();
        refreshSlotStatus();
      }
    });
    els.customArtists.addEventListener("input", (event) => {
      if (event.isTrusted && slotState.appliedId) {
        slotState.appliedId = null;
        els.style.value = "custom";
        refreshSlotStatus();
      }
    });
    initFormatToggle();
    if (els.openaiSetDefaultChannelBtn) {
      els.openaiSetDefaultChannelBtn.addEventListener("click", switchGlobalDefaultChannel);
    }
    els.refFile.addEventListener("change", handleReferenceFileChange);
    els.refRemove.addEventListener("click", clearReferenceImage);
    if (els.refMode) {
      els.refMode.addEventListener("change", () => {
        applyRefModeUI();
        renderRefGrid();
        saveCache();
      });
    }
    if (els.charAdd) {
      els.charAdd.addEventListener("click", () => {
        addCharRow();
        saveCache();
      });
    }
    els.generateBtn.addEventListener("click", generate);
    els.trialBtn.addEventListener("click", trialGenerate);
    els.resetBtn.addEventListener("click", resetParams);
    els.retryBtn.addEventListener("click", () => {
      if (lastRequestBody) {
        hideError();
        if (lastRequestWasTrial) trialGenerate();
        else generate();
      }
    });
    els.loadDefaultNegative.addEventListener("click", loadDefaultNegative);
    if (els.usageRefreshBtn) {
      els.usageRefreshBtn.addEventListener("click", loadUsageStats);
    }
    if (els.usageRangeSwitch) {
      els.usageRangeSwitch.addEventListener("click", (e) => {
        const btn = e.target.closest(".usage-range-btn");
        if (!btn) return;
        usageDays = parseInt(btn.dataset.days, 10) || 7;
        Array.from(els.usageRangeSwitch.querySelectorAll(".usage-range-btn")).forEach((b) => {
          b.classList.toggle("is-active", b === btn);
        });
        renderUsage();
      });
    }

    // 所有表单字段变更时自动缓存
    getCachedFields().forEach((key) => {
      const el = els[key];
      if (el) {
        el.addEventListener("input", saveCache);
        el.addEventListener("change", saveCache);
      }
    });

    // Ctrl+Enter 快捷生成
    [els.naiPrompt, els.nlPrompt].forEach((ta) => {
      ta.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          generate();
        }
      });
    });
  }

  // ===== 画风槽位与法典 =====
  const slotState = { slots: [], activeId: "1", models: [], enabled: false, appliedId: null, autoApplied: false, saving: false };

  function slotEls() {
    return {
      rows: document.getElementById("slotRows"),
      add: document.getElementById("btnSlotAdd"),
      save: document.getElementById("btnSlotSave"),
      reset: document.getElementById("btnSlotReset"),
      status: document.getElementById("slotStatus"),
      grimQuery: document.getElementById("grimQuery"),
      grimSearch: document.getElementById("btnGrimSearch"),
      grimResults: document.getElementById("grimResults"),
    };
  }

  function unwrapData(resp) {
    if (resp && typeof resp === "object" && "data" in resp) return resp.data;
    return resp;
  }

  function renderSlotRows() {
    const e = slotEls();
    if (!e.rows) return;
    e.rows.textContent = "";
    renderSlotOptions();
    if (!slotState.slots.length) {
      const empty = document.createElement("div");
      empty.className = "grimoire-empty";
      empty.textContent = "还没有槽位，点「新增槽位」开始。";
      e.rows.appendChild(empty);
      return;
    }
    const models = slotState.models.length
      ? slotState.models
      : ["nai-diffusion-4-5-full", "nai-diffusion-5-full"];

    slotState.slots.forEach((slot) => {
      const row = document.createElement("div");
      const active = slotState.enabled && String(slot.id) === slotState.activeId;
      // 当前全局生效的画风：整行黄色高亮（左列黄条 + 淡黄底），比只给按钮加条更醒目
      row.className = "slot-row" + (active ? " is-active" : "");

      const name = document.createElement("input");
      name.className = "input acrylic-input";
      name.type = "text";
      name.placeholder = "画风名";
      name.value = slot.name || "";
      name.addEventListener("input", () => {
        slot.name = name.value;
        renderSlotOptions();
        refreshSlotStatus();
      });

      const model = document.createElement("select");
      model.className = "select acrylic-input";
      models.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = m;
        if (m === slot.model) opt.selected = true;
        model.appendChild(opt);
      });
      if (slot.model && !models.includes(slot.model)) {
        const opt = document.createElement("option");
        opt.value = slot.model;
        opt.textContent = slot.model;
        opt.selected = true;
        model.appendChild(opt);
      }
      model.addEventListener("change", () => {
        slot.model = model.value;
        if (String(slotState.appliedId) === String(slot.id)) applySlotToPanel(slot);
      });

      const artists = document.createElement("input");
      artists.className = "input acrylic-input";
      artists.type = "text";
      artists.placeholder = "对应画师串";
      artists.value = slot.artists || "";
      artists.addEventListener("input", () => {
        slot.artists = artists.value;
        if (String(slotState.appliedId) === String(slot.id)) applySlotToPanel(slot);
      });

      const actions = document.createElement("div");
      actions.className = "slot-row-actions";

      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "btn btn-primary btn-slot-apply" + (active ? " is-active" : "");
      apply.textContent = active ? "全局生效" : "全局启用";
      apply.setAttribute("aria-pressed", String(active));
      apply.title = "保存槽位并将该画风设为全局默认";
      apply.disabled = !slotState.enabled || slotState.saving;
      apply.addEventListener("click", () => saveSlots(slot.id));

      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn btn-secondary";
      del.textContent = "删除";
      del.addEventListener("click", () => {
        slotState.slots = slotState.slots.filter((s) => s.id !== slot.id);
        if (String(slotState.appliedId) === String(slot.id)) {
          slotState.appliedId = null;
          els.style.value = "custom";
        }
        renderSlotRows();
        refreshSlotStatus();
      });

      actions.append(apply, del);
      row.append(name, model, artists, actions);
      e.rows.appendChild(row);
    });
  }

  function renderSlotOptions() {
    const selected = els.style.value;
    const options = slotState.enabled
      ? [
          ...slotState.slots.map((slot) => ({
            value: `slot:${slot.id}`,
            label: slot.name || `槽位 ${slot.id}`,
          })),
          ...LEGACY_STYLE_OPTIONS.filter((option) => option.value === "custom"),
        ]
      : LEGACY_STYLE_OPTIONS;
    els.style.replaceChildren(...options.map((item) => {
      const option = document.createElement("option");
      option.value = item.value;
      option.textContent = item.label;
      return option;
    }));
    els.style.value = options.some((option) => option.value === selected)
      ? selected
      : "custom";
    toggleCustomArtists();
  }

  // Keep the selected slot and generation parameters in sync.
  function applySlotToPanel(slot) {
    const e = slotEls();
    if (!slot) return;
    if (!slotState.enabled) {
      if (e.status) {
        e.status.textContent =
          "「启用画风槽位」当前关闭，槽位不参与生图；请到插件设置里打开后再应用。";
      }
      return;
    }
    const modelValue = String(slot.model || "").trim();
    if (els.model && modelValue) {
      if (!Array.from(els.model.options).some((o) => o.value === modelValue)) {
        const opt = document.createElement("option");
        opt.value = modelValue;
        opt.textContent = modelValue;
        els.model.appendChild(opt);
      }
      els.model.value = modelValue;
    }
    if (els.style) els.style.value = `slot:${slot.id}`;
    if (els.customArtists) {
      els.customArtists.value = String(slot.artists || "");
      els.customArtists.dispatchEvent(new Event("input", { bubbles: true }));
    }
    toggleCustomArtists();
    updateSizeOptionsUI();
    updateCostBadge();
    slotState.appliedId = String(slot.id);
    refreshSlotStatus();
  }

  function refreshSlotStatus() {
    const e = slotEls();
    if (!e.status) return;
    if (!slotState.enabled) {
      e.status.textContent =
        "「启用画风槽位」当前是关闭的：这里的槽位可以编辑保存，但不会影响聊天生图。" +
        "想让它生效，请到插件设置里打开「启用画风槽位」。";
      return;
    }
    const active = slotState.slots.find(
      (s) => String(s.id) === String(slotState.activeId)
    );
    const activeName = active ? active.name || `槽位 ${active.id}` : slotState.activeId;
    const applied = slotState.slots.find(
      (s) => String(s.id) === String(slotState.appliedId)
    );
    const appliedText = applied
      ? `本面板已套用「${applied.name || `槽位 ${applied.id}`}」。`
      : "";
    e.status.textContent =
      `全局画风：${activeName}（槽位 ${slotState.activeId}），共 ${slotState.slots.length} 个。` +
      appliedText;
  }

  async function loadSlots() {
    const e = slotEls();
    if (!e.rows) return;
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiGet("test_panel/slots");
      const data = unwrapData(resp) || {};
      slotState.slots = Array.isArray(data.slots)
        ? data.slots.map((s) => ({
            id: Number(s.id) || 0,
            name: String(s.name || ""),
            model: String(s.model || ""),
            artists: String(s.artists || ""),
          }))
        : [];
      slotState.activeId = String(data.active_slot_id || "1");
      slotState.models = Array.isArray(data.model_options) ? data.model_options : [];
      slotState.enabled = data.enabled === true;
      renderSlotRows();
      refreshSlotStatus();
      if (slotState.enabled && !slotState.autoApplied) {
        slotState.autoApplied = true;
        const selected = slotState.slots.find((slot) => `slot:${slot.id}` === els.style.value);
        const active = slotState.slots.find(
          (s) => String(s.id) === String(slotState.activeId)
        );
        if (selected) applySlotToPanel(selected);
        else if (cachedStyle !== "custom" && active) applySlotToPanel(active);
      }
    } catch (err) {
      if (e.status) e.status.textContent = `读取槽位失败：${err && err.message ? err.message : err}`;
    }
  }

  async function saveSlots(activeSlotId = null) {
    const e = slotEls();
    if (slotState.saving) return;
    if (!slotState.slots.length) {
      if (e.status) e.status.textContent = "至少保留一个槽位。";
      return;
    }
    slotState.saving = true;
    if (e.save) e.save.disabled = true;
    try {
      const appliedIndex = slotState.slots.findIndex(
        (slot) => String(slot.id) === String(activeSlotId ?? slotState.appliedId)
      );
      const activeIndex = slotState.slots.findIndex(
        (slot) => String(slot.id) === String(activeSlotId ?? slotState.activeId)
      );
      const bridge = await getBridge();
      const resp = await bridge.apiPost("test_panel/slots_save", {
        slots: slotState.slots,
        active_slot_id: String(Math.max(0, activeIndex) + 1),
      });
      const data = unwrapData(resp) || {};
      slotState.activeId = String(data.active_slot_id || slotState.activeId);
      if (Array.isArray(data.slots) && data.slots.length) {
        slotState.slots = data.slots.map((s) => ({
          id: Number(s.id) || 0,
          name: String(s.name || ""),
          model: String(s.model || ""),
          artists: String(s.artists || ""),
        }));
        renderSlotRows();
        if (appliedIndex >= 0 && slotState.slots[appliedIndex]) {
          applySlotToPanel(slotState.slots[appliedIndex]);
        }
      }
      refreshSlotStatus();
      if (e.status) e.status.textContent = `槽位已保存。${e.status.textContent}`;
    } catch (err) {
      if (e.status) e.status.textContent = `保存失败：${err && err.message ? err.message : err}`;
    } finally {
      slotState.saving = false;
      if (e.save) e.save.disabled = false;
      renderSlotRows();
    }
  }

  function appendToNaiPrompt(text) {
    if (!els.naiPrompt || !text) return;
    const cur = els.naiPrompt.value.trim();
    els.naiPrompt.value = cur ? `${cur}, ${text}` : text;
    els.naiPrompt.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function renderGrimoireResults(items) {
    const e = slotEls();
    if (!e.grimResults) return;
    e.grimResults.textContent = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "grimoire-empty";
      empty.textContent = "当前模型可用的词库里没有匹配词条，换个短一点的中文关键词试试。";
      e.grimResults.appendChild(empty);
      return;
    }
    items.forEach((item) => {
      const card = document.createElement("div");
      card.className = "grimoire-item";

      const head = document.createElement("div");
      head.className = "grimoire-item-head";

      const title = document.createElement("span");
      title.className = "grimoire-item-title";
      title.textContent = `【${item.title || ""}】`;

      const insert = document.createElement("button");
      insert.type = "button";
      insert.className = "btn btn-secondary";
      insert.textContent = "插入提示词";
      insert.addEventListener("click", () => appendToNaiPrompt(item.clean_tags || ""));

      head.append(title, insert);

      const meta = document.createElement("div");
      meta.className = "grimoire-item-meta";
      meta.textContent = `${item.volume || ""} · ${item.category || ""} · ${item.model_ver || ""}`;

      const tags = document.createElement("div");
      tags.className = "grimoire-item-tags";
      tags.textContent = item.clean_tags || "";

      card.append(head, meta, tags);
      e.grimResults.appendChild(card);
    });
  }

  async function searchGrimoire() {
    const e = slotEls();
    if (!e.grimQuery) return;
    const query = e.grimQuery.value.trim();
    if (!query) return;
    if (e.grimResults) e.grimResults.textContent = "检索中…";
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiPost("test_panel/grimoire_search", {
        query,
        limit: 12,
        model: els.model.value,
      });
      const payload = unwrapData(resp) || {};
      if (payload.message && !(payload.items && payload.items.length)) {
        if (e.grimResults) e.grimResults.textContent = payload.message;
        return;
      }
      renderGrimoireResults(Array.isArray(payload.items) ? payload.items : []);
    } catch (err) {
      if (e.grimResults) {
        e.grimResults.textContent = `检索失败：${err && err.message ? err.message : err}`;
      }
    }
  }

  function bindSlotEvents() {
    const e = slotEls();
    if (!e.rows) return;
    if (e.add) {
      e.add.addEventListener("click", () => {
        const nextId = slotState.slots.reduce((m, s) => Math.max(m, Number(s.id) || 0), 0) + 1;
        slotState.slots.push({
          id: nextId,
          name: `新画风 ${nextId}`,
          model: (slotState.models[0] || "nai-diffusion-4-5-full"),
          artists: "",
        });
        renderSlotRows();
      });
    }
    if (e.save) e.save.addEventListener("click", () => saveSlots());
    if (e.reset) {
      e.reset.addEventListener("click", async () => {
        if (!window.confirm("会用内置画风重建槽位表，当前槽位（含自定义）会被覆盖，确定吗？")) {
          return;
        }
        try {
          const bridge = await getBridge();
          const resp = await bridge.apiPost("test_panel/slots_reset", {});
          const data = unwrapData(resp) || {};
          if (Array.isArray(data.slots)) {
            slotState.activeId = String(data.active_slot_id || "1");
            slotState.slots = data.slots.map((s) => ({
              id: Number(s.id) || 0,
              name: String(s.name || ""),
              model: String(s.model || ""),
              artists: String(s.artists || ""),
            }));
            renderSlotRows();
            slotState.appliedId = null;
            const active = slotState.enabled && slotState.slots.find(
              (slot) => String(slot.id) === slotState.activeId
            );
            if (active) applySlotToPanel(active);
            else {
              els.style.value = "custom";
              toggleCustomArtists();
            }
            refreshSlotStatus();
          }
          if (e.status) e.status.textContent = "已恢复为内置画风。";
        } catch (err) {
          if (e.status) {
            e.status.textContent = `恢复失败：${err && err.message ? err.message : err}`;
          }
        }
      });
    }
    if (e.grimSearch) e.grimSearch.addEventListener("click", searchGrimoire);
    if (e.grimQuery) {
      e.grimQuery.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          searchGrimoire();
        }
      });
    }
  }

  // ===== 初始化 =====
  async function init() {
    console.log(
      "%c ENDFIELD PROTOCOL %c NAI VISUAL SYNTHESIS SYSTEM 04 INITIALIZED ",
      "background: #fff500; color: #101110; font-weight: bold; padding: 2px 4px; border-radius: 4px;",
      "background: #e8e8e2; color: #101110; padding: 2px 4px; border-radius: 4px;"
    );

    els.generateBtn.disabled = true;
    bindEvents();
    // 从后端恢复面板状态
    await loadCache();
    updateSizeOptionsUI();
    toggleCustomArtists();
    setCallFormat(currentCallFormat);
    updateCostBadge();
    // 仅加载 token 状态 badge（不填表单）
    await loadTokenStatus();
    // 加载画风槽位与法典面板
    bindSlotEvents();
    await loadSlots();
    isInitializing = false;
    setLoading(false);
    saveCache();
    // Metadata must not delay restoring the generation form.
    loadTrialStatus();
    loadUsageStats();
  }

  // DOM 就绪后启动
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
