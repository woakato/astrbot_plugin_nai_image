/**
 * NAI 生图测试面板 - 前端逻辑 v4.8 (Endfield Protocol)
 *
 * 包含：
 *   - 双提示词框：NAI 风格 + 自然语言
 *   - NovelAI 协议格式：多张参考图（最多 8 张，Vibe / 精准参考支持逐图强度，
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
    contourCanvas: $("contourCanvas"),
    naiPrompt: $("naiPrompt"),
    nlPrompt: $("nlPrompt"),
    sampler: $("sampler"),
    size: $("size"),
    steps: $("steps"),
    costBadge: $("costBadge"),
    scale: $("scale"),
    cfg: $("cfg"),
    variety: $("variety"),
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
    headerEndpointSub: $("headerEndpointSub"),
    netModeLabel: $("netModeLabel"),
    galleryCountBadge: $("galleryCountBadge"),
    promptUcDrawer: $("promptUcDrawer"),
    quickNegative: $("quickNegative"),
    quickNegativeBadge: $("quickNegativeBadge"),
    quickLoadDefaultNegative: $("quickLoadDefaultNegative"),
    quickClearNegative: $("quickClearNegative"),
    v5CompatNotice: $("v5CompatNotice"),
    v5CompatNoticeText: $("v5CompatNoticeText"),
    refDropZone: $("refDropZone"),
    refModeHint: $("refModeHint"),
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
    charLimitHint: $("charLimitHint"),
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
    galleryUseAsRef: $("galleryUseAsRef"),
    galleryCopyPrompt: $("galleryCopyPrompt"),
    galleryDownload: $("galleryDownload"),
    galleryDelete: $("galleryDelete"),
    gallerySearch: $("gallerySearch"),
    gallerySearchClear: $("gallerySearchClear"),
    gallerySourceFilter: $("gallerySourceFilter"),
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
  let gallerySource = "";
  let gallerySourceSupported = false;
  let gallerySearchTimer = null;
  let galleryItems = [];
  let galleryPage = null;
  let galleryIndex = -1;
  let galleryCurrentImage = null;
  let galleryRequest = 0;
  const GALLERY_PAGE_SIZE = 12;
  let activeLightbox = null;
  let closingLightbox = null;
  let galleryCopyTimer = null;
  let galleryCopyDefaultHtml = "";
  let galleryCleanupTimer = null;
  let galleryCleanupListener = null;
  // 点数用量统计：当前窗口天数与后端快照
  let usageDays = 7;
  let usageData = null;
  // 本地上传参考图列表（NovelAI 协议）：{ b64, dataUrl, name, strengths, caption }
  let referenceImages = [];
  // 精准参考描述默认值（后端配置下发，新参考图卡片初始化用）
  let defaultDirectorCaption = "character&style";
  // 参考图默认权重（后端配置下发，新参考图卡片初始化用）
  let defaultVibeStrength = 0.6;
  let defaultDirectorStrength = 1;
  // 当前调用格式："direct" | "openai"（未命中缓存时遵循后端 config.call_mode）
  let currentCallFormat = "direct";
  let hasCachedCallFormat = false;
  let hasCachedModel = false;
  let hasCachedCfg = false;
  let hasCachedRefMode = false;
  // 面板当前选用的 NovelAI 协议渠道："auto" | "primary" | "backup"
  let currentOpenaiChannel = "auto";
  const upstreamLabel = "NovelAI 协议";
  // 分段切换按钮引用
  let formatToggleBtns = [];
  // NovelAI 协议模型列表（后端配置接口下发，用于切换格式时替换模型下拉项）
  let openaiModels = [
    "nai-diffusion-5-full",
    "nai-diffusion-5-curated",
    "nai-diffusion-4-5-full",
    "nai-diffusion-4-5-curated",
  ];
  // sta1n 协议模式可用的模型下拉项
  const DIRECT_MODEL_OPTIONS = [
    { value: "nai-diffusion-4-5-full", label: "V4.5 完整版 [4.5_FULL]" },
    { value: "nai-diffusion-5-full", label: "V5 完整版 [5.0_FULL]" },
  ];
  const DIRECT_SAMPLER_OPTIONS = [
    { value: "k_dpmpp_2m_sde", label: "DPM++ 2M SDE" },
    { value: "k_dpmpp_2m", label: "DPM++ 2M" },
    { value: "k_dpmpp_sde", label: "DPM++ SDE" },
    { value: "k_dpmpp_2s_ancestral", label: "DPM++ 2S Ancestral" },
    { value: "k_euler_ancestral", label: "Euler Ancestral" },
    { value: "k_euler", label: "Euler" },
    { value: "ddim", label: "DDIM (仅 NAI 3)" },
  ];
  const OPENAI_SAMPLER_OPTIONS = [
    { value: "k_dpmpp_2m_sde", label: "DPM++ 2M SDE" },
    { value: "k_dpmpp_2m", label: "DPM++ 2M" },
    { value: "k_dpmpp_sde", label: "DPM++ SDE" },
    { value: "k_dpmpp_2s_ancestral", label: "DPM++ 2S Ancestral" },
    { value: "k_euler_ancestral", label: "Euler Ancestral" },
    { value: "k_euler", label: "Euler" },
    { value: "k_dpm_2", label: "DPM 2" },
    { value: "k_dpm_2_ancestral", label: "DPM 2 Ancestral" },
    { value: "k_lms", label: "LMS" },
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

  /**
   * 等待 Bridge SDK 就绪
   */
  async function getBridge() {
    const deadline = Date.now() + 5000;
    while (!window.AstrBotPluginPage && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!window.AstrBotPluginPage) {
      throw new Error("Bridge SDK 未就绪，请从 AstrBot 后台的插件拓展页打开此面板");
    }
    await window.AstrBotPluginPage.ready();
    return window.AstrBotPluginPage;
  }

  // =========================================================================
  // ===== 终末地等高线拓扑地形引擎（低功耗自适应 + 尊重减少动效偏好） =====
  // =========================================================================
  function initHeaderOffsetObserver() {
    const header = document.querySelector(".app-header");
    if (!header) return;
    const syncOffset = () => {
      const h = Math.ceil(header.getBoundingClientRect().height || 96);
      document.documentElement.style.setProperty("--header-offset", `${h}px`);
    };
    syncOffset();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(syncOffset);
      ro.observe(header);
    }
    window.addEventListener("resize", syncOffset);
  }

  function initContourEngine() {
    const canvas = els.contourCanvas;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = null;

    const motionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : { matches: false };
    let reducedMotion = Boolean(motionQuery.matches);

    const contourState = {
      reducedMotion,
      paused: false,
      frameCount: 0,
      fpsCap: 12,
    };
    window.__endfieldContour = contourState;

    const NUM_SOURCES = 12;
    const sources = [];

    function initSources() {
      sources.length = 0;
      for (let i = 0; i < NUM_SOURCES; i++) {
        const isPeak = i % 3 !== 0;
        sources.push({
          relX: 0.06 + ((i * 0.6180339887) % 0.88),
          relY: 0.08 + (((i * 0.3819660113) + 0.17) % 0.84),
          baseRadius: 175 + (i % 4) * 42,
          amp: (isPeak ? 1.0 : -0.8) * (0.8 + (i % 3) * 0.16),
          freq: 0.00028 + (i % 5) * 0.00009,
          phase: i * 1.15,
          radiusOscFreq: 0.0002 + (i % 4) * 0.00008,
        });
      }
    }

    // 14 层等高线切片，疏密雅致
    const NUM_LEVELS = 14;
    const ISO_LEVELS = [];
    for (let i = 0; i < NUM_LEVELS; i++) {
      ISO_LEVELS.push(-1.3 + (2.6 / (NUM_LEVELS - 1)) * i);
    }

    // Marching Squares 网格步长（36px 兼顾细腻曲线与极低 CPU 占用）
    const STEP = 36;

    const MS_EDGES = [
      [],
      [[3, 2]],
      [[2, 1]],
      [[3, 1]],
      [[0, 1]],
      [[3, 0], [2, 1]],
      [[0, 2]],
      [[3, 0]],
      [[0, 3]],
      [[0, 2]],
      [[0, 1], [3, 2]],
      [[0, 1]],
      [[1, 3]],
      [[1, 2]],
      [[2, 3]],
      []
    ];

    function evaluateField(x, y, time) {
      let val = 0;
      for (let i = 0; i < NUM_SOURCES; i++) {
        const s = sources[i];
        const driftX = Math.sin(time * s.freq + s.phase) * 38;
        const driftY = Math.cos(time * s.freq * 0.85 + s.phase) * 38;
        const sx = s.relX * width + driftX;
        const sy = s.relY * height + driftY;

        const dx = x - sx;
        const dy = y - sy;
        const distSq = dx * dx + dy * dy;

        const r = s.baseRadius + Math.sin(time * s.radiusOscFreq + s.phase) * 24;
        const twoSigmaSq = 2 * r * r;

        if (distSq < 6.0 * r * r) {
          val += s.amp * Math.exp(-distSq / twoSigmaSq);
        }
      }
      return val;
    }

    function getEdgePoint(edgeIndex, x0, y0, step, vTL, vTR, vBR, vBL, iso) {
      const interp = (vA, vB) => {
        const d = vB - vA;
        return Math.abs(d) < 1e-6 ? 0.5 : Math.max(0, Math.min(1, (iso - vA) / d));
      };

      switch (edgeIndex) {
        case 0:
          return { x: x0 + interp(vTL, vTR) * step, y: y0 };
        case 1:
          return { x: x0 + step, y: y0 + interp(vTR, vBR) * step };
        case 2:
          return { x: x0 + interp(vBL, vBR) * step, y: y0 + step };
        case 3:
          return { x: x0, y: y0 + interp(vTL, vBL) * step };
        default:
          return { x: x0, y: y0 };
      }
    }

    function stitchAndRenderPolylines(segments, isoIndex, totalLevels) {
      if (segments.length === 0) return;

      const isKeyRidge = isoIndex === totalLevels - 2 || isoIndex === totalLevels - 5;
      const isMajorLine = isoIndex % 3 === 0;

      ctx.beginPath();
      for (let s = 0; s < segments.length; s++) {
        const seg = segments[s];
        ctx.moveTo(seg[0].x, seg[0].y);
        ctx.lineTo(seg[1].x, seg[1].y);
      }

      if (isKeyRidge) {
        ctx.strokeStyle = "rgba(11, 110, 117, 0.18)";
        ctx.lineWidth = 1.2;
      } else if (isMajorLine) {
        ctx.strokeStyle = "rgba(20, 21, 23, 0.14)";
        ctx.lineWidth = 1.05;
      } else {
        ctx.strokeStyle = "rgba(20, 21, 23, 0.055)";
        ctx.lineWidth = 0.8;
      }
      ctx.stroke();
    }

    function drawFrame(timestamp) {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);

      const cols = Math.ceil(width / STEP) + 1;
      const rows = Math.ceil(height / STEP) + 1;
      const grid = new Float32Array(cols * rows);

      for (let r = 0; r < rows; r++) {
        const y = r * STEP;
        const rowOffset = r * cols;
        for (let c = 0; c < cols; c++) {
          const x = c * STEP;
          grid[rowOffset + c] = evaluateField(x, y, timestamp);
        }
      }

      for (let l = 0; l < ISO_LEVELS.length; l++) {
        const iso = ISO_LEVELS[l];
        const segments = [];

        for (let r = 0; r < rows - 1; r++) {
          const y0 = r * STEP;
          const r0 = r * cols;
          const r1 = (r + 1) * cols;

          for (let c = 0; c < cols - 1; c++) {
            const x0 = c * STEP;
            const vTL = grid[r0 + c];
            const vTR = grid[r0 + c + 1];
            const vBR = grid[r1 + c + 1];
            const vBL = grid[r1 + c];

            let cellIndex = 0;
            if (vTL >= iso) cellIndex |= 8;
            if (vTR >= iso) cellIndex |= 4;
            if (vBR >= iso) cellIndex |= 2;
            if (vBL >= iso) cellIndex |= 1;

            if (cellIndex === 0 || cellIndex === 15) continue;

            const edgePairs = MS_EDGES[cellIndex];
            for (let p = 0; p < edgePairs.length; p++) {
              const pA = getEdgePoint(edgePairs[p][0], x0, y0, STEP, vTL, vTR, vBR, vBL, iso);
              const pB = getEdgePoint(edgePairs[p][1], x0, y0, STEP, vTL, vTR, vBR, vBL, iso);
              segments.push([pA, pB]);
            }
          }
        }

        stitchAndRenderPolylines(segments, l, ISO_LEVELS.length);
      }
      contourState.frameCount += 1;
    }

    function shouldPause() {
      return Boolean(
        document.hidden ||
        isGenerating ||
        (els.galleryDialog && els.galleryDialog.open) ||
        $("settingsDialog").open ||
        activeLightbox
      );
    }

    function resize(redrawStatic = true) {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (redrawStatic && reducedMotion) {
        drawFrame(0);
      }
    }

    window.addEventListener("resize", () => resize(true));
    initSources();
    resize(false);

    let lastFrameTime = 0;
    const TARGET_INTERVAL = 1000 / contourState.fpsCap;

    function render(timestamp) {
      if (reducedMotion) {
        rafId = null;
        return;
      }
      rafId = requestAnimationFrame(render);
      const paused = shouldPause();
      contourState.paused = paused;
      if (paused) return;
      if (timestamp - lastFrameTime < TARGET_INTERVAL) return;
      lastFrameTime = timestamp;
      drawFrame(timestamp);
    }

    function syncMotionPreference() {
      reducedMotion = Boolean(motionQuery.matches);
      contourState.reducedMotion = reducedMotion;
      if (reducedMotion) {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        contourState.paused = true;
        drawFrame(0);
      } else if (rafId === null) {
        contourState.paused = false;
        rafId = requestAnimationFrame(render);
      }
    }

    if (typeof motionQuery.addEventListener === "function") {
      motionQuery.addEventListener("change", syncMotionPreference);
    }
    syncMotionPreference();
  }

  // =========================================================================
  // ===== 面板状态缓存（通过后端 API） =====
  // =========================================================================
  function getCachedFields() {
    return [
      "naiPrompt", "nlPrompt", "sampler", "size", "steps", "scale",
      "cfg", "variety", "noiseSchedule", "model", "count", "style", "customArtists", "negative",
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
        hasCachedCallFormat = true;
        setCallFormat(data.callFormat);
        restored = true;
      }
      if (data.openaiChannel === "auto" || data.openaiChannel === "primary" || data.openaiChannel === "backup") {
        currentOpenaiChannel = data.openaiChannel;
        restored = true;
      }
      if (data.model != null && String(data.model).trim()) {
        hasCachedModel = true;
      }
      if (data.refMode != null && String(data.refMode).trim()) {
        hasCachedRefMode = true;
      }
      cachedStyle = data.style == null ? null : String(data.style);
      hasCachedCfg = data.cfg != null && data.cfg !== "";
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
      syncQuickNegativeUI();
      if (Array.isArray(data.characters) && data.characters.length) {
        clearCharRows();
        const cachedMaxChars = maxCharRowsForModel(data.model || els.model?.value);
        data.characters.slice(0, cachedMaxChars).forEach((item) => {
          if (!item || typeof item.prompt !== "string" || !item.prompt.trim()) return;
          addCharRow(item.prompt, item.x ?? 0.5, item.y ?? 0.5, cachedMaxChars);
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

  // ===== 便捷负面抑制词（UC）双向同步 =====
  function syncQuickNegativeUI(sourceEl = null) {
    const mainNeg = els.negative;
    const quickNeg = els.quickNegative;
    if (mainNeg && quickNeg) {
      if (sourceEl === quickNeg) {
        mainNeg.value = quickNeg.value;
      } else {
        quickNeg.value = mainNeg.value;
      }
    }
    if (els.quickNegativeBadge && mainNeg) {
      const raw = String(mainNeg.value || "").trim();
      if (!raw) {
        els.quickNegativeBadge.textContent = "默认系统词集";
      } else {
        const count = raw
          .split(/[,，\r\n]+/)
          .map((t) => t.trim())
          .filter(Boolean).length;
        els.quickNegativeBadge.textContent = `已填 ${count} 词`;
      }
    }
  }

  // ===== 顶栏实时网络与凭据状态同步（按实际生效模式区分sta1n / NovelAI 协议） =====
  function extractHostLabel(rawUrl) {
    const text = String(rawUrl || "").trim();
    if (!text || text === "未配置" || text === "--") return "";
    try {
      const parsed = new URL(text.includes("://") ? text : `https://${text}`);
      return parsed.host.toUpperCase();
    } catch {
      return text.replace(/^https?:\/\//i, "").split("/")[0].toUpperCase();
    }
  }

  function resolveEffectiveOpenaiChannel() {
    const channels = getOpenaiChannels();
    if (!channels.length) return null;
    if (currentOpenaiChannel === "primary" || currentOpenaiChannel === "backup") {
      return channels.find((ch) => ch.id === currentOpenaiChannel) || null;
    }
    const active = channels.find((ch) => ch.is_active && ch.configured);
    if (active) return active;
    return channels.find((ch) => ch.configured) || channels[0];
  }

  function updateHeaderNetStatus() {
    if (!panelConfig) return;
    const isOpenai = currentCallFormat === "openai";
    if (els.netModeLabel) {
      els.netModeLabel.textContent = isOpenai ? "MODE.AI" : "MODE.GET";
    }
    if (isOpenai) {
      const chosen = resolveEffectiveOpenaiChannel();
      const rawBase =
        (chosen && chosen.base_url) ||
        (panelConfig.openai_api_base_url && panelConfig.openai_api_base_url !== "未配置"
          ? panelConfig.openai_api_base_url
          : "");
      const channelName = chosen?.name || "";
      const hasReadyKey = chosen
        ? Boolean(chosen.configured && chosen.has_key)
        : Boolean(panelConfig.openai_available);
      const isConfiguredNoKey = chosen ? Boolean(chosen.configured && !chosen.has_key) : false;

      if (hasReadyKey) {
        setBadge(
          els.tokenBadge,
          channelName ? `API KEY: 已就绪 (${channelName})` : "API KEY: 已就绪",
          "badge-success"
        );
      } else if (isConfiguredNoKey) {
        setBadge(
          els.tokenBadge,
          channelName ? `API KEY: 未填密钥 (${channelName})` : "API KEY: 未填密钥",
          "badge-error"
        );
      } else {
        setBadge(els.tokenBadge, "API KEY: 未配置", "badge-error");
      }

      setBadge(els.baseUrlBadge, rawBase || "NovelAI 协议未配置", rawBase ? "badge-info" : "badge-neutral");
      if (els.headerEndpointSub) {
        const host = extractHostLabel(rawBase);
        els.headerEndpointSub.textContent = host
          ? `${host} · OFFICIAL /AI PROTOCOL`
          : "OFFICIAL /AI NEURAL INTERFACE";
      }
      return;
    }

    if (panelConfig.image_gen_key === "已配置") {
      setBadge(els.tokenBadge, "sta1n TOKEN: 已配置", "badge-success");
    } else {
      setBadge(els.tokenBadge, "sta1n TOKEN: 未配置", "badge-error");
    }
    const directUrl = panelConfig.base_url || "--";
    setBadge(els.baseUrlBadge, directUrl, "badge-info");
    if (els.headerEndpointSub) {
      const host = extractHostLabel(directUrl) || "NAI.STA1N.CN";
      els.headerEndpointSub.textContent = `${host} · DIRECT INTERFACE`;
    }
  }

  // ===== 加载配置与网络状态 =====
  async function loadTokenStatus(preserveDraft = false) {
    try {
      const bridge = await getBridge();
      const resp = await bridge.apiGet("test_panel/config");
      const config = (resp && resp.data) ? resp.data : resp;
      panelConfig = config;
      els.variety.options[0].textContent = `跟随设置（${config.openai_variety ? "开启" : "关闭"}）`;
      if (!preserveDraft && !hasCachedCfg && config.cfg != null) {
        els.cfg.value = String(config.cfg);
        syncParameterRanges();
      }
      // 未命中显式缓存时，严格跟随插件后端的 call_mode（修复默认写死 direct 导致的误报）
      if (!preserveDraft && !hasCachedCallFormat && (config.call_mode === "openai" || config.call_mode === "direct")) {
        currentCallFormat = config.call_mode;
      }
      // 点数预估开关（后端下发 show_cost_estimate）：徽标是否展示
      if (typeof config.show_cost_estimate === "boolean") {
        panelShowCostEstimate = config.show_cost_estimate;
      }
      // 后端下发的 NovelAI 协议模型列表（对齐接口文档 §9）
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
      if (preserveDraft) {
        renderOpenaiChannelSelector();
        updateCostBadge();
        updateHeaderNetStatus();
        return;
      }
      setCallFormat(currentCallFormat);
      // 首次加载且无缓存时，自动同步后端配置的默认模型与参考图模式
      if (!hasCachedModel) {
        const cfgModel =
          currentCallFormat === "openai" ? config.openai_api_model : config.model;
        if (
          cfgModel &&
          cfgModel !== "未配置" &&
          Array.from(els.model.options).some((o) => o.value === cfgModel)
        ) {
          els.model.value = cfgModel;
        }
      }
      if (
        !hasCachedRefMode &&
        currentCallFormat === "openai" &&
        config.openai_reference_mode &&
        els.refMode &&
        Array.from(els.refMode.options).some((o) => o.value === config.openai_reference_mode)
      ) {
        els.refMode.value = config.openai_reference_mode;
      }
      updateV5CompatUI();
      updateSizeOptionsUI();
      updateCostBadge();
      updateHeaderNetStatus();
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

  // NovelAI 协议格式直接用像素分辨率（接口文档 §12.1），与 GET 分档名一一对应：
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

  // 实时刷新点数预估徽标（sta1n格式显示步数×画质档位；OpenAI 格式隐藏）。
  // sta1n通道固定为任务接口优先（1-50 步档位计价），上游不支持时自动回退 GET 直链。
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
    const isOpenai = currentCallFormat === "openai";
    const options = isOpenai
      ? OPENAI_SIZE_OPTIONS.map((opt) => ({
          value: opt.value,
          text: `${opt.value} · ${opt.tier}`,
          baseCost: opt.baseCost,
        }))
      : SIZE_BASE_COSTS.map((opt) => ({
          value: opt.value,
          text: opt.value,
          baseCost: opt.baseCost,
        }));
    options.forEach((opt) => {
      const elOpt = document.createElement("option");
      elOpt.value = opt.value;
      if (isOpenai) {
        // NovelAI 协议模式不显示 sta1n 协议站点 Anlas 点数，避免误导
        elOpt.textContent = opt.text;
      } else {
        const cost = Math.max(opt.baseCost, getModelCostFloor(curModel));
        elOpt.textContent = `${opt.text} (-${cost} 点)`;
      }
      if (opt.value === curSize) {
        elOpt.selected = true;
      }
      els.size.appendChild(elOpt);
    });
    if (!options.some((opt) => opt.value === curSize)) {
      els.size.value = isOpenai ? "832x1216" : "竖图";
    }
  }

  function updateSamplerOptionsUI() {
    if (!els.sampler) return;
    const curSampler = els.sampler.value;
    const options =
      currentCallFormat === "openai" ? OPENAI_SAMPLER_OPTIONS : DIRECT_SAMPLER_OPTIONS;
    els.sampler.innerHTML = "";
    options.forEach((item) => {
      const opt = document.createElement("option");
      opt.value = item.value;
      opt.textContent = item.label;
      els.sampler.appendChild(opt);
    });
    if (options.some((item) => item.value === curSampler)) {
      els.sampler.value = curSampler;
    } else {
      els.sampler.value = "k_dpmpp_2m_sde";
    }
  }

  function updateV5CompatUI() {
    const isOpenai = currentCallFormat === "openai";
    const modelName = String(els.model?.value || "");
    const isV5 = isOpenai && modelName.startsWith("nai-diffusion-5-");
    $("varietyWrap").classList.toggle("hidden", !isOpenai || !modelName.startsWith("nai-diffusion-4-5-"));
    els.cfg.closest(".field").classList.toggle("hidden", isV5);

    if (els.noiseSchedule) {
      Array.from(els.noiseSchedule.options).forEach((opt) => {
        opt.disabled = isV5 && opt.value !== "karras";
      });
      if (isV5 && els.noiseSchedule.value !== "karras") {
        els.noiseSchedule.value = "karras";
      }
    }

    if (els.refMode) {
      const vibeOpt = els.refMode.querySelector('option[value="vibe"]');
      if (vibeOpt) {
        vibeOpt.disabled = isV5;
        vibeOpt.textContent = isV5
          ? "Vibe 参考（V5 暂不支持）"
          : "Vibe 参考（仅 V4.5）";
      }
      if (isV5 && els.refMode.value === "vibe") {
        els.refMode.value = "director";
        applyRefModeUI();
      }
    }

    if (els.v5CompatNotice && els.v5CompatNoticeText) {
      if (isV5) {
        els.v5CompatNoticeText.textContent =
          "NAI V5 模型规则：噪声调度已锁定 Karras；使用参考图时请选择「精准参考 (director)」或「img2img」（V5 暂不支持 Vibe）。";
        show(els.v5CompatNotice);
      } else {
        hide(els.v5CompatNotice);
      }
    }

    updateCharRowsUI();
    if (referenceImages.length && els.refGrid.dataset.max !== String(currentRefStrengthMax())) {
      renderRefGrid();
    }
  }

  // 按当前调用格式替换模型下拉项：sta1n只有 V4.5/V5 完整版，
  // NovelAI 协议格式展示接口文档 §9 的完整模型列表。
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
      scale: safeFloat(els.scale.value, 6),
      cfg: safeFloat(els.cfg.value, 1),
      noise_schedule: els.noiseSchedule.value,
      model: els.model.value,
      n: safeInt(els.count.value, 1),
      call_format: currentCallFormat,
    };

    const neg = els.negative.value.trim();
    if (neg) body.negative = neg;

    if (body.style === "custom") {
      body.custom_artists = els.customArtists.value.trim();
    }

    // NovelAI 协议格式：附带本地上传的多张参考图（§5.2 最多 8 张）、逐图
    // 强度/精准参考描述、img2img 重绘参数、种子、参考图使用模式与
    // director-tools 动作（对齐接口文档 §4-§8）
    if (body.call_format === "openai") {
      if (body.model.startsWith("nai-diffusion-4-5-") && els.variety.value !== "default") {
        body.variety = els.variety.value === "on";
      }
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
        body.reference_strengths = refs.map(refStrengthValue);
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
      // 多角色坐标控制（§7）：收集角色行并按当前模型上限截断，空提示词的行跳过
      const chars = collectCharRows(currentMaxCharRows());
      if (chars.length) {
        body.characters = chars;
      }
    }

    return body;
  }

  // ===== 多角色坐标行管理（§7）：V4 / V4.5 最多 6 个，V5 最多 22 个 =====
  const MAX_CHAR_ROWS_V4 = 6;
  const MAX_CHAR_ROWS_V5 = 22;

  function isV5ModelName(modelName) {
    const text = String(modelName || "").trim().toLowerCase();
    if (!text) return false;
    return (
      text === "5" ||
      text === "v5" ||
      text === "nai5" ||
      /diffusion[-_]5(?:$|[-_])/.test(text) ||
      /(?:^|[-_])nai[-_]?5(?:$|[-_])/.test(text)
    );
  }

  function maxCharRowsForModel(modelName) {
    return isV5ModelName(modelName) ? MAX_CHAR_ROWS_V5 : MAX_CHAR_ROWS_V4;
  }

  function currentMaxCharRows() {
    return maxCharRowsForModel(els.model?.value);
  }

  function updateCharRowsUI() {
    const maxRows = currentMaxCharRows();
    const rowCount = els.charList ? els.charList.children.length : 0;
    if (els.charAdd) {
      els.charAdd.disabled = rowCount >= maxRows;
    }
    if (els.charLimitHint) {
      const isV5 = maxRows === MAX_CHAR_ROWS_V5;
      const baseHint = isV5
        ? `为每个角色单独写提示词并指定位置（0-1，当前 V5 模型最多 ${MAX_CHAR_ROWS_V5} 个），留空则不启用坐标控制。`
        : `为每个角色单独写提示词并指定位置（0-1，当前 V4.5 模型最多 ${MAX_CHAR_ROWS_V4} 个；切换 V5 最多 ${MAX_CHAR_ROWS_V5} 个），留空则不启用坐标控制。`;
      els.charLimitHint.textContent =
        rowCount > maxRows
          ? `${baseHint}（当前已填写 ${rowCount} 行，发送时将按当前模型上限保留前 ${maxRows} 个有效角色。）`
          : baseHint;
    }
  }

  function addCharRow(prompt = "", x = 0.5, y = 0.5, maxRowsOverride = null) {
    const maxRows =
      typeof maxRowsOverride === "number" && maxRowsOverride > 0
        ? maxRowsOverride
        : currentMaxCharRows();
    if (!els.charList || els.charList.children.length >= maxRows) return;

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
      updateCharRowsUI();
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
    updateCharRowsUI();
  }

  function clearCharRows() {
    if (els.charList) els.charList.innerHTML = "";
    updateCharRowsUI();
  }

  function collectCharRows(maxRows = MAX_CHAR_ROWS_V5) {
    if (!els.charList) return [];
    const limit =
      typeof maxRows === "number" && maxRows > 0 ? maxRows : MAX_CHAR_ROWS_V5;
    const chars = [];
    Array.from(els.charList.children).forEach((row) => {
      if (chars.length >= limit) return;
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

  // ===== 多张参考图管理（NovelAI 协议格式 §5.2，最多 8 张） =====
  const MAX_REF_IMAGES = 8;

  function currentRefMode() {
    return els.refMode ? els.refMode.value : "vibe";
  }

  function currentRefStrengthMax() {
    const modelName = els.model ? String(els.model.value || "") : "";
    return currentRefMode() === "director" && modelName.startsWith("nai-diffusion-5-") ? 5 : 1;
  }

  // 切到 V4.5 时只限制当前显示和发送的值，切回 V5 仍能取回原强度。
  function refStrengthValue(item) {
    return Math.min(currentRefStrengthMax(), item.strengths[currentRefMode()]);
  }

  function addRefImages(fileList) {
    let remaining = MAX_REF_IMAGES - referenceImages.length;
    Array.from(fileList || []).forEach((file) => {
      if (remaining <= 0) return;
      if (!file || file.type.indexOf("image/") !== 0) return;
      remaining -= 1;
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = String(e.target.result || "");
        const comma = dataUrl.indexOf(",");
        referenceImages.push({
          b64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
          dataUrl,
          name: file.name || `image_${referenceImages.length + 1}`,
          strengths: { vibe: defaultVibeStrength, director: defaultDirectorStrength },
          caption: defaultDirectorCaption,
        });
        renderRefGrid();
        saveCache();
      };
      reader.onerror = () => {
        showError(`参考图 ${file.name || ""} 读取失败，请重新选择。`);
      };
      reader.readAsDataURL(file);
    });
  }

  function addRefFromDataUrl(dataUrl, name = "image.png") {
    if (!dataUrl) return false;
    if (referenceImages.length >= MAX_REF_IMAGES) {
      showError(`参考图最多支持 ${MAX_REF_IMAGES} 张，请先移除部分参考图。`);
      return false;
    }
    if (currentCallFormat !== "openai") {
      setCallFormat("openai");
    }
    const comma = dataUrl.indexOf(",");
    referenceImages.push({
      b64: comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl,
      dataUrl,
      name: name || `ref_${referenceImages.length + 1}.png`,
      strengths: { vibe: defaultVibeStrength, director: defaultDirectorStrength },
      caption: defaultDirectorCaption,
    });
    renderRefGrid();
    saveCache();
    return true;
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
    const maxStrength = currentRefStrengthMax();
    els.refGrid.dataset.max = String(maxStrength);
    els.refGrid.innerHTML = "";

    referenceImages.forEach((item, idx) => {
      const row = $("refItemTemplate").content.firstElementChild.cloneNode(true);
      const name = `第 ${idx + 1} 张参考图`;
      const thumb = row.querySelector(".ref-thumb");
      thumb.src = item.dataUrl;
      thumb.alt = name;
      thumb.title = item.name;
      thumb.addEventListener("click", () => openLightbox(item.dataUrl));
      row.querySelector(".ref-item-meta").textContent = `REF_${String(idx + 1).padStart(2, "0")} · ${item.name}`;
      const removeBtn = row.querySelector(".ref-item-remove");
      removeBtn.setAttribute("aria-label", `移除${name}`);
      removeBtn.addEventListener("click", () => removeRefImage(idx));

      if (mode !== "img2img") {
        const field = row.querySelector(".ref-strength-input");
        const slider = row.querySelector('input[type="range"]');
        slider.id = `ref-strength-${idx}`;
        row.querySelector(".ref-strength label").htmlFor = slider.id;
        slider.setAttribute("aria-label", `${name}的参考强度`);
        field.setAttribute("aria-label", `${name}的参考强度数值`);
        field.max = String(maxStrength);
        field.value = String(refStrengthValue(item));
        bindParameterRange(field, slider);
        field.addEventListener("input", () => {
          if (field.value !== "") item.strengths[mode] = slider.valueAsNumber;
        });
      }
      if (mode === "director") {
        const group = row.querySelector(".ref-caption");
        group.setAttribute("aria-label", `${name}的参考要素`);
        for (const radio of group.querySelectorAll("input")) {
          radio.name = `ref-caption-${idx}`;
          radio.checked = radio.value === item.caption;
          radio.addEventListener("change", () => { item.caption = radio.value; });
        }
      }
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
      if (
        refCount > 0 &&
        body.reference_mode === "vibe" &&
        String(body.model || "").startsWith("nai-diffusion-5-")
      ) {
        showError(
          "NAI V5 模型暂不支持 Vibe 参考模式；请将参考图模式切换为「精准参考 (director)」或「img2img」，或改用 V4.5 模型。"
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

      let images, mergeInfo;
      if (Array.isArray(resp)) {
        images = resp;
      } else if (resp && Array.isArray(resp.data)) {
        images = resp.data;
        mergeInfo = resp.merge_info;
      } else if (resp && resp.data && Array.isArray(resp.data.data)) {
        images = resp.data.data;
        mergeInfo = resp.data.merge_info;
      } else {
        images = resp;
        mergeInfo = (resp && resp.merge_info) || (resp && resp.data && resp.data.merge_info);
      }

      if (!images || !Array.isArray(images) || images.length === 0) {
        const errMsg = (resp && resp.message) || (resp && resp.data && resp.data.message) || JSON.stringify(resp).slice(0, 200);
        throw new Error(errMsg);
      }

      if (mergeInfo) {
        displayMergeInfo(mergeInfo);
      }

      displayResults(images, body);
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
  function jumpToPanel(id) {
    const target = $(id).closest(id === "grimQuery" ? ".field" : ".card");
    target?.scrollIntoView({ block: "start" });
  }

  function setLoading(loading) {
    if (loading) {
      hide(els.emptyState);
      hide(els.errorState);
      show(els.loadingState);
      if (window.matchMedia("(max-width: 820px)").matches) jumpToPanel("resultGrid");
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
    if (!isGenerating && window.matchMedia("(max-width: 820px)").matches) jumpToPanel("resultGrid");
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
    const formatLabel = requestBody.call_format === "openai" ? getActiveOpenaiChannelLabel(requestBody.channel) : "sta1n 协议";
    const metaText = `${styleNames[requestBody.style] || requestBody.style} · ${sizeDisplayName(requestBody.size)} · ${images.length} UNIT · ${formatLabel}`;
    setBadge(els.resultMeta, metaText, "badge-tech-success");
    show(els.resultMeta);

    els.resultGrid.innerHTML = "";
    els.resultGrid.className = "result-grid";

    if (images.length > 1) {
      els.resultGrid.classList.add(images.length === 2 ? "cols-2" : "cols-4");
    }

    const resultSources = images.map((item, idx) => {
      const b64 = item.b64_json || item.b64 || item;
      return {
        b64,
        src: "data:image/png;base64," + b64,
        caption: `生成结果 ${idx + 1} / ${images.length}`,
      };
    });

    resultSources.forEach((entry, idx) => {
      const wrap = document.createElement("div");
      wrap.className = "result-item";

      const label = document.createElement("span");
      label.className = "result-item-label";
      label.textContent = `${idx + 1} / ${images.length}`;
      wrap.appendChild(label);

      const img = document.createElement("img");
      img.src = entry.src;
      img.alt = `生成结果 ${idx + 1}`;
      img.addEventListener("click", () => openLightbox(resultSources, idx));
      wrap.appendChild(img);

      const actions = document.createElement("div");
      actions.className = "result-item-actions";

      const refBtn = document.createElement("button");
      refBtn.type = "button";
      refBtn.className = "result-item-action result-item-action-ref";
      refBtn.textContent = "设为参考图";
      refBtn.title = "添加到 NovelAI 协议参考图列表";
      refBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (addRefFromDataUrl(entry.src, `generated_${idx + 1}.png`)) {
          refBtn.textContent = "已加入参考";
          setTimeout(() => { refBtn.textContent = "设为参考图"; }, 1400);
        }
      });
      actions.appendChild(refBtn);

      const zoomBtn = document.createElement("button");
      zoomBtn.type = "button";
      zoomBtn.className = "result-item-action";
      zoomBtn.textContent = "放大";
      zoomBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openLightbox(resultSources, idx);
      });
      actions.appendChild(zoomBtn);

      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className = "result-item-action";
      dlBtn.textContent = "下载";
      dlBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        downloadImage(entry.b64, idx + 1);
      });
      actions.appendChild(dlBtn);

      wrap.appendChild(actions);
      els.resultGrid.appendChild(wrap);
    });

    show(els.resultGrid);
  }

  // ===== 图片放大灯箱（支持 Esc 关闭、× 按钮、多图 ←/→ 键盘与按钮切换） =====
  function closeLightbox(immediate = false) {
    if (closingLightbox) {
      clearTimeout(closingLightbox.timer);
      closingLightbox.el.remove();
      closingLightbox = null;
    }
    if (!activeLightbox) return;
    const { el, onKeyDown } = activeLightbox;
    document.removeEventListener("keydown", onKeyDown);
    activeLightbox = null;
    const reducedMotion =
      immediate ||
      Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    if (reducedMotion) {
      el.remove();
      return;
    }
    el.setAttribute("aria-hidden", "true");
    el.classList.add("is-closing");
    const timer = setTimeout(() => {
      el.remove();
      if (closingLightbox && closingLightbox.el === el) {
        closingLightbox = null;
      }
    }, 140);
    closingLightbox = { el, timer };
  }

  function openLightbox(sourcesOrSrc, startIndex = 0) {
    closeLightbox(true);
    const list = Array.isArray(sourcesOrSrc)
      ? sourcesOrSrc.map((item, i) =>
          typeof item === "string"
            ? { src: item, caption: `${i + 1} / ${sourcesOrSrc.length}` }
            : item
        )
      : [{ src: String(sourcesOrSrc || ""), caption: "" }];
    if (!list.length || !list[0].src) return;

    let currentIdx = Math.max(0, Math.min(startIndex, list.length - 1));

    const lb = document.createElement("div");
    lb.className = "lightbox";
    lb.setAttribute("role", "dialog");
    lb.setAttribute("aria-modal", "true");
    lb.setAttribute("aria-label", "图片大图预览");

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "lightbox-close";
    closeBtn.textContent = "×";
    closeBtn.title = "关闭预览 (Esc)";
    closeBtn.setAttribute("aria-label", "关闭预览");
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeLightbox();
    });
    lb.appendChild(closeBtn);

    const stage = document.createElement("div");
    stage.className = "lightbox-stage";
    stage.addEventListener("click", (e) => e.stopPropagation());

    const img = document.createElement("img");
    stage.appendChild(img);

    let prevBtn = null;
    let nextBtn = null;
    let counter = null;
    if (list.length > 1) {
      const controls = document.createElement("div");
      controls.className = "lightbox-controls";

      prevBtn = document.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "lightbox-nav-btn";
      prevBtn.textContent = "← 上一张";
      prevBtn.addEventListener("click", () => go(-1));

      counter = document.createElement("span");
      counter.className = "lightbox-counter";

      nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "lightbox-nav-btn";
      nextBtn.textContent = "下一张 →";
      nextBtn.addEventListener("click", () => go(1));

      controls.append(prevBtn, counter, nextBtn);
      stage.appendChild(controls);
    }

    function renderSlide() {
      const item = list[currentIdx];
      img.src = item.src;
      img.alt = item.caption || `预览 ${currentIdx + 1}`;
      if (counter) counter.textContent = `${currentIdx + 1} / ${list.length}`;
      if (prevBtn) prevBtn.disabled = currentIdx <= 0;
      if (nextBtn) nextBtn.disabled = currentIdx >= list.length - 1;
    }

    function go(delta) {
      const next = currentIdx + delta;
      if (next < 0 || next >= list.length) return;
      currentIdx = next;
      renderSlide();
    }

    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeLightbox();
      } else if (e.key === "ArrowLeft" && list.length > 1) {
        e.preventDefault();
        go(-1);
      } else if (e.key === "ArrowRight" && list.length > 1) {
        e.preventDefault();
        go(1);
      }
    }

    lb.appendChild(stage);
    lb.addEventListener("click", closeLightbox);
    document.addEventListener("keydown", onKeyDown);
    document.body.appendChild(lb);
    activeLightbox = { el: lb, onKeyDown };
    renderSlide();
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

  // ===== 重置参数（遵循后端实际 call_mode，不再强制踢回 sta1n 协议） =====
  function resetParams() {
    clearCache();
    const defaultFormat =
      panelConfig && (panelConfig.call_mode === "openai" || panelConfig.call_mode === "direct")
        ? panelConfig.call_mode
        : "direct";
    els.naiPrompt.value = "";
    clearGrimoireInsertions();
    els.nlPrompt.value = "";
    els.sampler.value = "k_dpmpp_2m_sde";
    els.steps.value = "24";
    els.scale.value = "6";
    els.cfg.value = String(panelConfig?.cfg ?? 1);
    els.variety.value = "default";
    els.noiseSchedule.value = "karras";
    slotState.appliedId = null;
    els.style.value = slotState.enabled ? "custom" : "vertical";
    els.count.value = "1";
    els.negative.value = "";
    syncQuickNegativeUI();
    els.customArtists.value = "";
    clearReferenceImage();
    els.refStrength.value = "0.7";
    hasCachedRefMode = false;
    els.refMode.value =
      (panelConfig && panelConfig.openai_reference_mode) ||
      (defaultFormat === "openai" ? "director" : "vibe");
    els.refNoise.value = "0.7";
    syncParameterRanges();
    els.openaiSeed.value = "-1";
    els.directorAction.value = "";
    clearCharRows();
    toggleCustomArtists();
    currentOpenaiChannel = "auto";
    setCallFormat(defaultFormat);
    const defaultModel =
      defaultFormat === "openai"
        ? (panelConfig?.openai_api_model && panelConfig.openai_api_model !== "未配置"
            ? panelConfig.openai_api_model
            : openaiModels[0] || "nai-diffusion-5-full")
        : (panelConfig?.model || "nai-diffusion-4-5-full");
    if (Array.from(els.model.options).some((o) => o.value === defaultModel)) {
      els.model.value = defaultModel;
    }
    updateV5CompatUI();
    updateSizeOptionsUI();
    els.size.value = defaultFormat === "openai" ? "832x1216" : "竖图";
    const active = slotState.enabled && slotState.slots.find(
      (slot) => String(slot.id) === slotState.activeId
    );
    if (active) applySlotToPanel(active);
    else refreshSlotStatus();
    updateCostBadge();
    updateHeaderNetStatus();
    saveCache();
  }

  // ===== 调用格式切换（sta1n 协议 / NovelAI 协议） =====
  function initFormatToggle() {
    formatToggleBtns = Array.from(
      els.callFormat.querySelectorAll(".format-toggle-btn")
    );
    formatToggleBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var fmt = btn.getAttribute("data-format");
        if (fmt === currentCallFormat) return;
        setCallFormat(fmt);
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
    updateHeaderNetStatus();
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

  function setCallFormat(fmt) {
    currentCallFormat = fmt;
    formatToggleBtns.forEach(function (btn) {
      var active = btn.getAttribute("data-format") === fmt;
      btn.classList.toggle("active", active);
    });
    var openai = fmt === "openai";
    if (openai) {
      if (
        !hasCachedRefMode &&
        panelConfig &&
        panelConfig.openai_reference_mode &&
        els.refMode &&
        Array.from(els.refMode.options).some((o) => o.value === panelConfig.openai_reference_mode)
      ) {
        els.refMode.value = panelConfig.openai_reference_mode;
      }
      show(els.refUploadWrap);
      show(els.refModeWrap);
      show(els.openaiSeedWrap);
      show(els.directorActionWrap);
      show(els.charListWrap);
      if (els.openaiConfigStatus) show(els.openaiConfigStatus);
      els.callFormatHint.textContent =
        `适用于星桥等兼容 NovelAI /ai/ 接口的第三方站点。`;
      els.trialBtn.title = "试用生成仅支持 sta1n 协议";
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
        "适用于 nai.sta1n.cn 及兼容其接口的第三方站点。";
      els.trialBtn.title = "";
      loadTrialStatus();
    }
    renderOpenaiChannelSelector();
    updateTrialUI(trialStatus);
    applyRefModeUI();
    updateModelOptionsUI();
    updateSamplerOptionsUI();
    updateV5CompatUI();
    updateSizeOptionsUI();
    updateCostBadge();
    updateHeaderNetStatus();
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
    syncQuickNegativeUI();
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

      let images, mergeInfo, trialUsed, trialRemaining;
      if (Array.isArray(resp)) {
        images = resp;
      } else if (resp && Array.isArray(resp.data)) {
        images = resp.data;
        mergeInfo = resp.merge_info;
        trialUsed = resp.trial_used;
        trialRemaining = resp.trial_remaining;
      } else if (resp && resp.data && Array.isArray(resp.data.data)) {
        images = resp.data.data;
        mergeInfo = resp.data.merge_info;
        trialUsed = resp.data.trial_used;
        trialRemaining = resp.data.trial_remaining;
      } else {
        images = resp;
      }

      if (!images || !Array.isArray(images) || images.length === 0) {
        const errMsg = (resp && resp.message) || (resp && resp.data && resp.data.message) || JSON.stringify(resp).slice(0, 200);
        throw new Error(errMsg);
      }

      if (mergeInfo) displayMergeInfo(mergeInfo);
      displayResults(images, body);

      if (trialUsed != null && trialRemaining != null) {
        updateTrialUI({ available: trialRemaining > 0, key_loaded: true, used: trialUsed, max_uses: 3, remaining: trialRemaining });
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
          `<rect class="usage-bar" x="${(cx - barW / 2).toFixed(2)}" y="${y.toFixed(
            2
          )}" width="${barW.toFixed(2)}" height="${barH.toFixed(2)}" rx="2"><title>${title}</title></rect>`
        );
      } else {
        // 零消耗日：画一个贴地的占位点，保持日期轴连续
        parts.push(
          `<rect class="usage-bar" x="${(cx - barW / 2).toFixed(2)}" y="${(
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

  function detectGallerySourceCapability(data, items) {
    if (!data || typeof data !== "object") return false;
    if (data.supports_source_filter === false || data.source_filter_supported === false) {
      return false;
    }
    if (
      data.supports_source_filter === true ||
      data.source_filter_supported === true ||
      (Array.isArray(data.supported_sources) && data.supported_sources.length > 0) ||
      typeof data.source === "string"
    ) {
      return true;
    }
    return Array.isArray(items) && items.some(
      (item) =>
        item &&
        typeof item === "object" &&
        typeof item.source === "string" &&
        item.source.trim().length > 0
    );
  }

  function syncGallerySourceFilterUI(supported) {
    gallerySourceSupported = Boolean(supported);
    if (!gallerySourceSupported) {
      gallerySource = "";
    }
    if (!els.gallerySourceFilter) return;
    els.gallerySourceFilter.classList.toggle("hidden", !gallerySourceSupported);
    Array.from(els.gallerySourceFilter.querySelectorAll(".gallery-source-btn")).forEach((b) => {
      b.classList.toggle("is-active", (b.dataset.source || "") === gallerySource);
    });
  }

  async function getGalleryPage(offset, request) {
    const bridge = await getBridge();
    const payload = { offset, limit: GALLERY_PAGE_SIZE };
    if (galleryQuery) payload.query = galleryQuery;
    if (gallerySourceSupported && gallerySource) payload.source = gallerySource;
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
    const sourceLabels = {
      companion: "陪伴生图",
      panel: "测试面板",
      command: "聊天指令",
      tool: "LLM 工具",
      proxy: "本地代理",
    };
    const labels = [
      ["source", "来源"],
      ["workflow_kind", "场景"],
      ["model", "模型"],
      ["size", "尺寸"],
      ["steps", "步数"],
      ["scale", "Scale"],
      ["cfg", "CFG Rescale"],
      ["variety", "Variety+"],
      ["sampler", "采样器"],
      ["seed", "Seed"],
      ["mode", "模式"],
    ];
    let count = 0;
    labels.forEach(([key, label]) => {
      let value = metadata[key];
      if (value === undefined || value === null || value === "") return;
      if (key === "variety") value = value ? "开启" : "关闭";
      if (key === "source") {
        value = sourceLabels[String(value).toLowerCase()] || value;
      }
      const chip = document.createElement("span");
      chip.className = "gallery-meta-chip";
      chip.textContent = `${label}: ${value}`;
      els.galleryMetaList.appendChild(chip);
      count++;
    });
    if (count) show(els.galleryMetaList);
    else hide(els.galleryMetaList);
  }

  function applyGalleryRecordToPanel(image) {
    if (!image) return;
    const prompt = typeof image.prompt === "string" ? image.prompt : "";
    const meta = image.metadata && typeof image.metadata === "object" ? image.metadata : {};
    if (prompt) {
      els.naiPrompt.value = prompt;
      clearGrimoireInsertions();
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
    els.variety.value = meta.variety == null ? "default" : meta.variety ? "on" : "off";
    syncParameterRanges();
    if (meta.sampler && Array.from(els.sampler.options).some((o) => o.value === String(meta.sampler))) {
      els.sampler.value = String(meta.sampler);
    }
    if (meta.negative !== undefined && meta.negative !== null) {
      els.negative.value = String(meta.negative);
      syncQuickNegativeUI();
    }
    if (meta.seed != null && meta.seed !== "random" && els.openaiSeed) {
      const parsedSeed = parseInt(meta.seed, 10);
      if (!Number.isNaN(parsedSeed) && parsedSeed >= 0) {
        els.openaiSeed.value = String(parsedSeed);
      }
    }
    updateV5CompatUI();
    updateCostBadge();
    saveCache();
    els.galleryDialog.close();
  }

  function resetGalleryCopyFeedback() {
    if (galleryCopyTimer) {
      clearTimeout(galleryCopyTimer);
      galleryCopyTimer = null;
    }
    if (!els.galleryCopyPrompt) return;
    if (galleryCopyDefaultHtml && els.galleryCopyPrompt.innerHTML !== galleryCopyDefaultHtml) {
      els.galleryCopyPrompt.innerHTML = galleryCopyDefaultHtml;
    }
    els.galleryCopyPrompt.classList.remove("is-copied", "is-copy-error");
    els.galleryCopyPrompt.title = "复制提示词";
    els.galleryCopyPrompt.setAttribute("aria-label", "复制提示词");
  }

  async function loadGallery(offset = 0, focusName = "", previousPage = null) {
    const request = ++galleryRequest;
    const keepExistingGrid =
      els.galleryGrid.childElementCount > 0 &&
      els.galleryViewer.classList.contains("hidden");
    resetGalleryCopyFeedback();
    galleryOffset = offset;
    galleryItems = [];
    galleryIndex = -1;
    galleryCurrentImage = null;
    els.galleryTitle.textContent = "画廊";
    if (!keepExistingGrid) {
      els.galleryHint.textContent = "";
      els.galleryStatus.textContent = "正在读取图片…";
      els.galleryPageInfo.textContent = "";
      els.galleryGrid.replaceChildren();
    } else {
      els.galleryGrid.classList.add("is-loading");
    }
    els.galleryImageInfo.textContent = "";
    els.galleryOriginal.removeAttribute("src");
    els.galleryDownload.removeAttribute("href");
    renderGalleryMetadata(null);
    hide(els.galleryBack);
    hide(els.galleryDownload);
    hide(els.galleryDelete);
    hide(els.galleryViewer);
    if (!keepExistingGrid) {
      show(els.galleryStatus);
    } else {
      hide(els.galleryStatus);
    }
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
      const data = previousPage || await getGalleryPage(offset, request);
      if (!data) return;
      galleryPage = data;
      const items = Array.isArray(data.items) ? data.items : [];
      const explicitUnsupported =
        data.supports_source_filter === false || data.source_filter_supported === false;
      const detectedSourceSupport = detectGallerySourceCapability(data, items);
      syncGallerySourceFilterUI(
        !explicitUnsupported &&
          (detectedSourceSupport || (gallerySourceSupported && Boolean(gallerySource || galleryQuery)))
      );
      galleryTotal = Number(data.total) || 0;
      galleryAllTotal = data.all_total != null ? Number(data.all_total) || 0 : galleryTotal;
      if (els.galleryCountBadge) {
        if (galleryAllTotal > 0) {
          els.galleryCountBadge.textContent = String(galleryAllTotal);
          show(els.galleryCountBadge);
        } else {
          hide(els.galleryCountBadge);
        }
      }
      galleryOffset = Number.isInteger(Number(data.offset))
        ? Number(data.offset) : offset;
      galleryItems = items;
      const countText = (galleryQuery || gallerySource) && galleryAllTotal !== galleryTotal
        ? `匹配 ${galleryTotal} / 共 ${galleryAllTotal} 张`
        : `共 ${galleryTotal} 张`;
      els.galleryHint.textContent = countText +
        (data.saving_enabled === false ? " · 图片历史保存已关闭" : "");
      const fragment = document.createDocumentFragment();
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
        if (item.source === "companion") {
          const badge = document.createElement("span");
          badge.className = "gallery-source-badge";
          badge.textContent = "陪伴";
          button.appendChild(badge);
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
        fragment.appendChild(article);
      });
      els.galleryGrid.replaceChildren(fragment);
      els.galleryGrid.classList.remove("is-loading");
      if (items.length) {
        hide(els.galleryStatus);
      } else {
        els.galleryStatus.textContent = galleryQuery
          ? `未找到包含「${galleryQuery}」的图片`
          : gallerySource
            ? "该来源分类下暂无图片"
            : "还没有已保存的图片";
        show(els.galleryStatus);
      }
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
        els.galleryGrid.replaceChildren();
        els.galleryStatus.textContent = `读取画廊失败：${err?.message || err}`;
        show(els.galleryStatus);
      }
    } finally {
      if (request === galleryRequest) {
        els.galleryGrid.classList.remove("is-loading");
        els.galleryRefresh.disabled = false;
      }
    }
  }

  async function openGalleryImage(item, index, focusBack = true) {
    const request = ++galleryRequest;
    resetGalleryCopyFeedback();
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
    if (els.galleryUseAsRef) els.galleryUseAsRef.disabled = true;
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
      if (els.galleryUseAsRef) els.galleryUseAsRef.disabled = false;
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
      galleryPage = data;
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

  const rangeKeys = ["steps", "scale", "cfg", "refStrength", "refNoise"];

  function bindParameterRange(field, slider) {
    slider.min = field.min;
    slider.max = field.max;
    slider.step = field.step || "1";
    slider.value = field.value;
    slider.addEventListener("input", () => {
      field.value = slider.value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    field.addEventListener("input", () => {
      if (field.value !== "") slider.value = field.value;
    });
    field.addEventListener("change", () => {
      field.value = slider.value;
    });
  }

  function syncParameterRanges() {
    for (const key of rangeKeys) $(key + "Range").value = els[key].value;
  }

  // ===== 事件绑定 =====
  function bindEvents() {
    $("mobileJump").addEventListener("click", event => {
      const id = event.target.closest("button")?.dataset.target;
      if (id) jumpToPanel(id);
    });
    els.naiPrompt.addEventListener("input", trackGrimoireEdits);
    window.bindPanelSettings(getBridge, unwrapData, () => {
      loadTokenStatus(true);
      loadUsageStats();
    });
    for (const key of rangeKeys) bindParameterRange(els[key], $(key + "Range"));
    function cancelGalleryDomCleanup() {
      if (galleryCleanupTimer !== null) {
        clearTimeout(galleryCleanupTimer);
        galleryCleanupTimer = null;
      }
      if (galleryCleanupListener) {
        els.galleryDialog.removeEventListener("transitionend", galleryCleanupListener);
        galleryCleanupListener = null;
      }
    }
    function clearGalleryDom() {
      resetGalleryCopyFeedback();
      els.galleryGrid.classList.remove("is-loading");
      syncGallerySourceFilterUI(false);
      els.galleryImageInfo.textContent = "";
      els.galleryOriginal.removeAttribute("src");
      els.galleryDownload.removeAttribute("href");
      renderGalleryMetadata(null);
      els.galleryGrid.replaceChildren();
    }
    function scheduleGalleryDomCleanup() {
      cancelGalleryDomCleanup();
      const reducedMotion = Boolean(
        window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
      );
      if (reducedMotion) {
        if (!els.galleryDialog.open) clearGalleryDom();
        return;
      }
      const finish = () => {
        cancelGalleryDomCleanup();
        if (!els.galleryDialog.open) clearGalleryDom();
      };
      galleryCleanupListener = (event) => {
        if (event.target === els.galleryDialog && event.propertyName === "opacity") finish();
      };
      els.galleryDialog.addEventListener("transitionend", galleryCleanupListener);
      galleryCleanupTimer = setTimeout(finish, 220);
    }
    els.galleryBtn.addEventListener("click", () => {
      cancelGalleryDomCleanup();
      if (!els.galleryDialog.open) {
        clearGalleryDom();
        els.galleryDialog.showModal();
      }
      loadGallery();
    });
    els.galleryClose.addEventListener("click", () => els.galleryDialog.close());
    galleryCopyDefaultHtml = els.galleryCopyPrompt.innerHTML;
    els.galleryCopyPrompt.addEventListener("click", async () => {
      const prompt = els.galleryPrompt.dataset.value || "";
      if (!prompt) return;
      resetGalleryCopyFeedback();
      try {
        await navigator.clipboard.writeText(prompt);
        els.galleryCopyPrompt.classList.add("is-copied");
        els.galleryCopyPrompt.textContent = "已复制 ✓";
        els.galleryCopyPrompt.title = "提示词已复制";
        els.galleryCopyPrompt.setAttribute("aria-label", "提示词已复制");
        galleryCopyTimer = setTimeout(resetGalleryCopyFeedback, 1400);
      } catch {
        els.galleryCopyPrompt.classList.add("is-copy-error");
        els.galleryCopyPrompt.textContent = "复制失败";
        els.galleryCopyPrompt.title = "复制失败，请检查浏览器剪贴板权限";
        els.galleryCopyPrompt.setAttribute("aria-label", "复制失败");
        galleryCopyTimer = setTimeout(resetGalleryCopyFeedback, 1800);
      }
    });
    if (els.galleryApplyPrompt) {
      els.galleryApplyPrompt.addEventListener("click", () => {
        applyGalleryRecordToPanel(galleryCurrentImage);
      });
    }
    if (els.galleryUseAsRef) {
      els.galleryUseAsRef.addEventListener("click", () => {
        if (!galleryCurrentImage || !galleryCurrentImage.b64_json) return;
        const mime = galleryCurrentImage.mime_type || "image/png";
        const src = `data:${mime};base64,${galleryCurrentImage.b64_json}`;
        if (addRefFromDataUrl(src, galleryCurrentImage.name || "gallery_ref.png")) {
          els.galleryDialog.close();
        }
      });
    }
    if (els.gallerySourceFilter) {
      els.gallerySourceFilter.addEventListener("click", (event) => {
        if (!gallerySourceSupported) return;
        const btn = event.target.closest(".gallery-source-btn");
        if (!btn) return;
        const nextSource = btn.dataset.source || "";
        if (nextSource === gallerySource) return;
        gallerySource = nextSource;
        Array.from(els.gallerySourceFilter.querySelectorAll(".gallery-source-btn")).forEach((b) => {
          b.classList.toggle("is-active", b === btn);
        });
        loadGallery(0);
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
      loadGallery(galleryOffset, galleryItems[galleryIndex]?.name || "", galleryPage));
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
      galleryPage = null;
      galleryIndex = -1;
      galleryCurrentImage = null;
      scheduleGalleryDomCleanup();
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
      updateV5CompatUI();
      updateSizeOptionsUI();
      updateCostBadge();
    });
    // 步数 / 画幅 / 张数变化时实时刷新点数预估
    ["steps", "size", "count"].forEach((key) => {
      const el = els[key];
      if (!el) return;
      el.addEventListener("input", updateCostBadge);
      el.addEventListener("change", updateCostBadge);
    });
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
    if (els.refDropZone) {
      els.refDropZone.addEventListener("dragover", (event) => {
        event.preventDefault();
        els.refDropZone.classList.add("is-dragover");
      });
      els.refDropZone.addEventListener("dragleave", () => {
        els.refDropZone.classList.remove("is-dragover");
      });
      els.refDropZone.addEventListener("drop", (event) => {
        event.preventDefault();
        els.refDropZone.classList.remove("is-dragover");
        if (event.dataTransfer?.files?.length) {
          addRefImages(event.dataTransfer.files);
        }
      });
    }
    document.addEventListener("paste", (event) => {
      if (currentCallFormat !== "openai") return;
      const items = event.clipboardData?.items;
      if (!items || !items.length) return;
      const imageFiles = [];
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length) {
        event.preventDefault();
        addRefImages(imageFiles);
      }
    });
    if (els.negative) {
      els.negative.addEventListener("input", () => syncQuickNegativeUI(els.negative));
    }
    if (els.quickNegative) {
      els.quickNegative.addEventListener("input", () => {
        syncQuickNegativeUI(els.quickNegative);
        saveCache();
      });
    }
    if (els.quickLoadDefaultNegative) {
      els.quickLoadDefaultNegative.addEventListener("click", loadDefaultNegative);
    }
    if (els.quickClearNegative) {
      els.quickClearNegative.addEventListener("click", () => {
        if (els.negative) els.negative.value = "";
        syncQuickNegativeUI(els.negative);
        saveCache();
      });
    }
    if (els.refMode) {
      els.refMode.addEventListener("change", () => {
        hasCachedRefMode = true;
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
      row.className = "slot-row";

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
      const active = slotState.enabled && String(slot.id) === slotState.activeId;
      apply.className = "btn btn-accent tactical-btn btn-slot-apply" + (active ? " is-active" : "");
      apply.textContent = active ? "全局生效" : "全局启用";
      apply.setAttribute("aria-pressed", String(active));
      apply.title = "保存槽位并将该画风设为全局默认";
      apply.disabled = !slotState.enabled || slotState.saving;
      apply.addEventListener("click", () => saveSlots(slot.id));

      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn btn-secondary tactical-btn";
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
    updateV5CompatUI();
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

  const grimoireInsertions = new Map();
  let trackedPrompt = "";

  function refreshGrimoireActions() {
    for (const button of $("grimResults").querySelectorAll("[data-entry]")) {
      const inserted = grimoireInsertions.has(button.dataset.entry);
      button.textContent = inserted ? "撤销插入" : "插入提示词";
      button.classList.toggle("is-inserted", inserted);
    }
  }

  function clearGrimoireInsertions() {
    grimoireInsertions.clear();
    trackedPrompt = els.naiPrompt.value;
    refreshGrimoireActions();
  }

  // Move untouched ranges with edits; a manually rewritten entry no longer belongs to us.
  function trackGrimoireEdits() {
    const next = els.naiPrompt.value;
    if (next === trackedPrompt) return;
    const delta = next.length - trackedPrompt.length;
    let start = 0, end = trackedPrompt.length;
    while (start < end && trackedPrompt[start] === next[start]) start++;
    while (end > start && end + delta > start && trackedPrompt[end - 1] === next[end + delta - 1]) end--;
    for (const [key, range] of grimoireInsertions) {
      if (range.start >= end) range.start += delta;
      else if (range.start + range.text.length > start) grimoireInsertions.delete(key);
    }
    trackedPrompt = next;
    refreshGrimoireActions();
  }

  function toggleGrimoireEntry(key, text) {
    trackGrimoireEdits();
    const prompt = els.naiPrompt;
    const range = grimoireInsertions.get(key);
    if (range) {
      const before = prompt.value.slice(0, range.start);
      const after = prompt.value.slice(range.start + range.text.length);
      const prefix = range.prefix && before.endsWith(range.prefix) ? range.prefix.length : 0;
      const suffix = !before && after.startsWith(", ") ? 2 : 0;
      prompt.value = before.slice(0, before.length - prefix) + after.slice(suffix);
      grimoireInsertions.delete(key);
      for (const other of grimoireInsertions.values()) {
        if (other.start > range.start) other.start -= prefix + range.text.length + suffix;
      }
    } else {
      const prefix = !prompt.value.trim() || /[,，]\s*$/.test(prompt.value) ? "" : ", ";
      grimoireInsertions.set(key, { start: prompt.value.length + prefix.length, text, prefix });
      prompt.value += prefix + text;
    }
    trackedPrompt = prompt.value;
    refreshGrimoireActions();
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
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
      insert.className = "btn btn-secondary tactical-btn";
      const text = (item.clean_tags || "").trim();
      insert.disabled = !text;
      insert.dataset.entry = String(item.id ?? text);
      insert.addEventListener("click", () => toggleGrimoireEntry(insert.dataset.entry, text));

      head.append(title, insert);

      const meta = document.createElement("div");
      meta.className = "grimoire-item-meta";
      meta.textContent = `${item.volume || ""} · ${item.category || ""} · ${item.model_ver || ""}`;

      const tags = document.createElement("div");
      tags.className = "grimoire-item-tags";
      if (text.length > 120 && window.matchMedia("(max-width: 820px)").matches) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = `${text.slice(0, 56)}…`;
        details.addEventListener("toggle", () => {
          summary.textContent = details.open ? "收起标签" : `${text.slice(0, 56)}…`;
        });
        details.append(summary, text);
        tags.append(details);
      } else {
        tags.textContent = text;
      }

      card.append(head, meta, tags);
      e.grimResults.appendChild(card);
    });
    refreshGrimoireActions();
  }

  async function searchGrimoire() {
    const e = slotEls();
    if (!e.grimQuery) return;
    const query = e.grimQuery.value.trim();
    if (!query) return;
    if (window.matchMedia("(max-width: 820px)").matches) e.grimQuery.blur();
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
      if (window.matchMedia("(max-width: 820px)").matches) jumpToPanel("grimQuery");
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
    // 启动低功耗等高线拓扑地形引擎与吸顶高度同步
    initHeaderOffsetObserver();
    initContourEngine();

    els.generateBtn.disabled = true;
    bindEvents();
    // 从后端恢复面板状态
    await loadCache();
    syncParameterRanges();
    syncQuickNegativeUI();
    updateSizeOptionsUI();
    toggleCustomArtists();
    setCallFormat(currentCallFormat);
    updateCostBadge();
    // 加载配置并同步网络状态（未命中缓存时遵循后端 call_mode）
    await loadTokenStatus();
    // 加载画风槽位与法典面板
    bindSlotEvents();
    await loadSlots();
    updateV5CompatUI();
    updateHeaderNetStatus();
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
