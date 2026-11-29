/* shell.js — NAI 控制台外壳
 *
 * 三件事：
 *   1) 左栏切换 生图台 / 相册 / 配置；
 *   2) 三个视图**同在一个文档里**（`index.html` 一次性内联），靠
 *      `#console[data-view]` 与各 `[data-view-panel][hidden]` 切换；没有 iframe，
 *      也没有 srcdoc 注入。宿主面板内嵌时用 `window.AstrBotPluginView` 走
 *      postMessage；直接打开 content_path（调试）时退回同源 fetch。
 *   3) 配置页在壳内原生渲染（读 schema + 当前值，改动进 patch，保存后计入 dirty）。
 *
 * 历史说明：V3 之前子页是独立 HTML + `bridge-shim.js` 两跳中继；三视图合并后
 * 那条链路已经不存在，`bridge-shim.js`、`album/index.html`、`studio/index.html`
 * 与 `studio/app.css` 已确认无引用并移出仓库（见 docs/audit/AUDIT-ISSUES.md AUD-31）。
 */
(function bootstrapConsoleShell() {
  "use strict";

  const PLUGIN = "astrbot_plugin_nai_image";

  const shellEl = document.getElementById("console");
  const statusEl = document.getElementById("rail-status");
  const statusTextEl = document.getElementById("rail-status-text");
  const toastEl = document.getElementById("toast");
  const viewButtons = Array.from(document.querySelectorAll("[data-view-button]"));
  const viewPanels = Array.from(document.querySelectorAll("[data-view-panel]"));
  const railSub = document.getElementById("rail-sub");
  let context = null;

  /* ── 基础工具 ─────────────────────────────────────────────────── */

  let toastTimer = 0;
  function toast(message, isError) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.toggle("is-error", Boolean(isError));
    toastEl.classList.add("is-on");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove("is-on"), 2600);
  }

  function setStatus(state, text) {
    if (statusEl) statusEl.dataset.state = state;
    if (statusTextEl) statusTextEl.textContent = text;
  }

  function getSdk() {
    return window.AstrBotPluginView || window.AstrBotPluginPage || null;
  }

  // 宿主面板内嵌时用 bridge；直接打开 content_path（预览/调试）时退回 fetch。
  function canBridge() {
    return window.parent !== window && Boolean(getSdk());
  }

  function unwrapPayload(payload) {
    if (!payload || typeof payload !== "object") return payload;
    if (payload.status === "error") {
      throw new Error(payload.message || "接口返回错误");
    }
    if (Object.prototype.hasOwnProperty.call(payload, "data")) return payload.data;
    return payload;
  }

  async function fetchApi(endpoint, options) {
    const opts = options || {};
    const path = String(endpoint).replace(/^\/+/, "");
    const url = new URL(`/api/plug/${PLUGIN}/${path}`, window.location.origin);
    if (opts.params) {
      for (const [key, value] of Object.entries(opts.params)) {
        if (value === undefined || value === null) continue;
        url.searchParams.set(key, String(value));
      }
    }
    const method = opts.method || "GET";
    let response;
    try {
      response = await fetch(url.href, {
        method,
        credentials: "same-origin",
        headers: method === "GET" ? undefined : { "Content-Type": "application/json" },
        body: method === "GET" ? undefined : JSON.stringify(opts.body || {}),
      });
    } catch (error) {
      throw new Error((error && error.message) || "网络请求失败");
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error("未登录 AstrBot 面板，无法读取插件数据");
    }
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error(`响应不是 JSON（HTTP ${response.status}）`);
    }
    if (!response.ok && (!payload || payload.status !== "error")) {
      throw new Error((payload && payload.message) || `HTTP ${response.status}`);
    }
    return unwrapPayload(payload);
  }

  async function apiGet(endpoint, params) {
    if (canBridge()) return getSdk().apiGet(endpoint, params || {});
    return fetchApi(endpoint, { method: "GET", params });
  }

  async function apiPost(endpoint, body) {
    if (canBridge()) return getSdk().apiPost(endpoint, body || {});
    return fetchApi(endpoint, { method: "POST", body });
  }


  /* ── 视图切换 ─────────────────────────────────────────────────── */

const VIEW_KEY = "nai.console.view";
  const VIEW_NAMES = ["studio", "album", "config"];

  async function readStoredView() {
    try {
      const saved = await apiGet("ui-state");
      const view = saved && saved.consoleView;
      if (VIEW_NAMES.includes(view)) return view;
    } catch {
      /* 后端不可用时用默认视图 */
    }
    return null;
  }

  function showView(name) {
    if (VIEW_NAMES.includes(name)) {
      apiPost("ui-state", { consoleView: name }).catch(() => {
        /* 保存失败不影响切换 */
      });
    }
    shellEl.dataset.view = name;
    for (const button of viewButtons) {
      const on = button.dataset.viewButton === name;
      button.classList.toggle("is-active", on);
      if (on) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    for (const panel of viewPanels) {
      panel.hidden = panel.dataset.viewPanel !== name;
    }
    /* 相册子导航只在相册视图展开：三个主视图的位置因此不会随切换跳动 */
    if (railSub) railSub.hidden = name !== "album";
    if (name === "config") loadConfigPage();
  }

  for (const button of viewButtons) {
    button.addEventListener("click", () => showView(button.dataset.viewButton));
  }

  /* ── 配置页 ───────────────────────────────────────────────────── */

  // 分组按「显式键表 + obvious + 前缀」维护；schema 键是固定的 72 项，
  // 未列入的键会落到「其它」而不是消失。
  const CONFIG_GROUPS = [
    {
      name: "基础",
      hint: "接入方式与最常用的几项",
      keys: [
        "call_mode",
        "image_gen_key",
        "base_url",
        "request_timeout",
        "show_cost_estimate",
        "enable_usage_stats",
      ],
    },
    {
      name: "官方协议渠道",
      hint: "call_mode = 第三方接口时生效",
      keys: [
        "openai_active_channel",
        "openai_enable_fallback",
        "openai_api_model",
        "openai_api_name",
        "openai_api_base_url",
        "openai_api_key",
        "openai_backup_name",
        "openai_backup_base_url",
        "openai_backup_key",
        "openai_reference_mode",
        "openai_director_caption",
        "openai_vibe_strength",
        "openai_director_strength",
        "openai_director_secondary_strength",
        "openai_director_fallback_images",
        "openai_seed",
      ],
    },
    {
      name: "画风与模型",
      hint: "槽位、模型、采样参数",
      keys: [
        "model",
        "image_size",
        "image_count",
        "enable_artist_slots",
        "artist_slots",
        "active_artist_slot",
        "image_style",
        "custom_artists",
        "steps",
        "scale",
        "cfg",
        "sampler",
        "negative",
      ],
    },
    {
      name: "提示词与翻译",
      hint: "模板、转译、反推与回复形态",
      keys: [
        "enable_template",
        "character_preset",
        "enable_translate",
        "translate_provider",
        "default_outfit",
        "enable_outfit_cache",
        "outfit_cache_ttl_seconds",
        "interrogate_provider",
        "interrogate_max_tokens",
        "bot_reply_mode",
        "enable_grimoire",
      ],
    },
    {
      name: "用量与对账",
      hint: "点数统计与上游余额同步",
      keys: ["enable_upstream_billing_sync", "upstream_billing_sync_interval"],
    },
    {
      name: "历史与 LLM 工具",
      hint: "生图历史留存与 LLM 工具开关",
      keys: [
        "save_image_history",
        "save_generation_parameters",
        "image_history_limit",
        "enable_llm_tool",
        "enable_tool_style",
        "enable_character_blocks",
        "enable_nsfw_skill",
      ],
    },
    {
      name: "陪伴与代理",
      hint: "陪伴插件直连与本地 OpenAI 兼容代理（二选一）",
      keys: [
        "enable_companion_link",
        "companion_prompt_format",
        "companion_image_retention_days",
        "enable_proxy",
        "proxy_port",
        "bypass_system_proxy",
      ],
    },
    {
      name: "相册",
      hint: "相册页的索引目录与缩略图",
      keys: [
        "enable_nai_source",
        "nai_history_dir",
        "extra_dirs",
        "auto_scan_on_start",
        "thumb_max_size",
        "cache_limit_mb",
        "default_nsfw_visible",
      ],
    },
  ];

  // schema 里把「开启」写成条件值，但 hint 说明「自动」同样生效的键。
  const CONDITION_ALIASES = {
    enable_translate: ["开启", "自动"],
  };

  const NUMERIC_TYPES = new Set(["int", "float"]);
  const READONLY_TYPES = new Set(["template_list", "file"]);

  const cfgState = {
    schema: {},
    values: {},
    draft: {},
    dirty: new Set(),
    rows: [],
    groups: [],
    query: "",
    status: "idle", // idle | loading | ready | failed
  };

  const cfgEl = {
    list: document.getElementById("cfg-list"),
    meta: document.getElementById("cfg-meta"),
    search: document.getElementById("cfg-search"),
    save: document.getElementById("cfg-save"),
    revert: document.getElementById("cfg-revert"),
    dirty: document.getElementById("cfg-dirty"),
    expand: document.getElementById("cfg-expand"),
    collapse: document.getElementById("cfg-collapse"),
  };

  function typeOf(field) {
    return String((field && field.type) || "string").toLowerCase();
  }

  function labelOf(key, field) {
    const text = String((field && field.description) || "").trim();
    return text || key;
  }

  function currentValue(key) {
    if (Object.prototype.hasOwnProperty.call(cfgState.draft, key)) {
      return cfgState.draft[key];
    }
    return cfgState.values[key];
  }

  function looseEqual(a, b) {
    if (a === b) return true;
    if (a === null || a === undefined) return false;
    if (typeof b === "boolean" || typeof a === "boolean") {
      return Boolean(a) === Boolean(b);
    }
    return String(a) === String(b);
  }

  function conditionMatches(dep, expected) {
    const actual = currentValue(dep);
    if (Array.isArray(expected)) {
      return expected.some((item) => looseEqual(actual, item));
    }
    const alias = CONDITION_ALIASES[dep];
    if (alias && expected === "开启" && alias.some((item) => looseEqual(actual, item))) {
      return true;
    }
    return looseEqual(actual, expected);
  }

  function isVisible(key, field) {
    if (!field || field.invisible) return false;
    const condition = field.condition;
    if (!condition || typeof condition !== "object") return true;
    for (const [dep, expected] of Object.entries(condition)) {
      // 依赖的键不在 schema 里时无从判断，按可见处理，避免整列消失
      if (!Object.prototype.hasOwnProperty.call(cfgState.schema, dep)) continue;
      if (!conditionMatches(dep, expected)) return false;
    }
    return true;
  }

  function matchesQuery(key, field) {
    if (!cfgState.query) return true;
    const hay = `${key} ${field && field.description ? field.description : ""} ${
      field && field.hint ? field.hint : ""
    }`.toLowerCase();
    return hay.includes(cfgState.query);
  }

  function assignGroupOf(key, field) {
    if (field && field.obvious) {
      const explicit = CONFIG_GROUPS.find((group) => group.keys.includes(key));
      return explicit ? explicit.name : "基础";
    }
    for (const group of CONFIG_GROUPS) {
      if (group.keys.includes(key)) return group.name;
    }
    return "其它";
  }

  function createControl(key, field) {
    const type = typeOf(field);
    const value = currentValue(key);

    if (type === "bool") {
      const wrap = document.createElement("label");
      wrap.className = "cfg-switch";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = value === true;
      input.addEventListener("change", () => setDraft(key, input.checked));
      const track = document.createElement("span");
      track.className = "track";
      wrap.append(input, track);
      return wrap;
    }

    // template_list / file 由插件自己的面板维护，这里只读展示，避免手改坏结构
    if (READONLY_TYPES.has(type)) {
      const box = document.createElement("pre");
      box.className = "cfg-code";
      if (type === "file") {
        const items = Array.isArray(value) ? value : [];
        box.textContent = items.length
          ? items.join("\n")
          : "（空）—— 需要在 AstrBot 插件设置页上传，此处只读";
      } else {
        box.textContent =
          JSON.stringify(Array.isArray(value) ? value : value || [], null, 1) ||
          "（空）";
      }
      return box;
    }

    if (Array.isArray(field && field.options) && field.options.length) {
      const select = document.createElement("select");
      select.className = "cfg-select";
      select.setAttribute("aria-label", labelOf(key, field));
      const labels = Array.isArray(field.labels) ? field.labels : [];
      field.options.forEach((option, index) => {
        const node = document.createElement("option");
        node.value = String(option);
        node.textContent =
          labels[index] !== undefined && labels[index] !== null
            ? String(labels[index])
            : String(option);
        if (looseEqual(value, option)) node.selected = true;
        select.appendChild(node);
      });
      select.addEventListener("change", () => setDraft(key, select.value));
      return select;
    }

    if (NUMERIC_TYPES.has(type)) {
      const input = document.createElement("input");
      input.type = "number";
      input.className = "cfg-input is-number";
      input.step = type === "float" ? "0.01" : "1";
      if (field.min !== undefined) input.min = String(field.min);
      if (field.max !== undefined) input.max = String(field.max);
      input.value = value === null || value === undefined ? "" : String(value);
      input.addEventListener("input", () => {
        if (input.value === "" || input.value === "-" || input.value === ".") return;
        const parsed =
          type === "float"
            ? Number.parseFloat(input.value)
            : Number.parseInt(input.value, 10);
        if (!Number.isNaN(parsed)) setDraft(key, parsed);
      });
      return input;
    }

    if (type === "list") {
      const items = Array.isArray(value)
        ? value
        : Array.isArray(field && field.default)
          ? field.default
          : [];
      const numeric = items.length > 0 && items.every((item) => typeof item === "number");
      const area = document.createElement("textarea");
      area.className = "cfg-area";
      area.rows = Math.max(3, Math.min(8, items.length + 1));
      area.placeholder = "每行一项";
      area.value = items
        .map((item) => (typeof item === "object" ? JSON.stringify(item) : String(item)))
        .join("\n");
      area.addEventListener("input", () => {
        const lines = area.value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        setDraft(
          key,
          numeric
            ? lines.map((line) => Number(line)).filter((num) => !Number.isNaN(num))
            : lines,
        );
      });
      return area;
    }

    const text = value === null || value === undefined ? "" : String(value);
    if (type === "text" || text.includes("\n") || text.length > 96) {
      const area = document.createElement("textarea");
      area.className = "cfg-area";
      area.rows = type === "text" ? 5 : 3;
      area.value = text;
      area.addEventListener("input", () => setDraft(key, area.value));
      return area;
    }

    const input = document.createElement("input");
    // 密钥类字段：后端只回掩码（已配置/空），输入框用 password 且不参与自动填充。
    // 留空即「不修改」，要清空该键请显式填一个占位后清掉（后端见掩码会跳过）。
    const secret = isSecretKey(key);
    input.type = secret ? "password" : "text";
    if (secret) {
      input.autocomplete = "new-password";
      input.placeholder = "已配置：留空表示不修改";
    }
    input.className = "cfg-input";
    if (field && field._special === "select_provider") {
      input.placeholder = "留空使用默认 provider";
    }
    input.value = secret && text === "已配置" ? "" : text;
    input.addEventListener("input", () => setDraft(key, input.value));
    return input;
  }

  /** 与后端 `_is_secret_config_key` 保持同一套形状判定。 */
  function isSecretKey(key) {
    const name = String(key || "").trim().toLowerCase();
    if (!name) return false;
    return (
      name.endsWith("_key") ||
      name.endsWith("_token") ||
      name.endsWith("_secret") ||
      name.endsWith("_password") ||
      name.includes("api_key") ||
      name.includes("token") ||
      name.includes("secret") ||
      name.includes("password")
    );
  }

  function createRow(key, field) {
    const row = document.createElement("div");
    row.className = "cfg-row";
    row.dataset.key = key;
    const type = typeOf(field);
    if (READONLY_TYPES.has(type)) row.classList.add("is-readonly");

    const head = document.createElement("div");
    head.className = "cfg-row-head";

    const label = document.createElement("span");
    label.className = "cfg-label";
    label.textContent = labelOf(key, field);

    const code = document.createElement("code");
    code.className = "cfg-key";
    code.textContent = key;

    const mark = document.createElement("span");
    mark.className = "cfg-mark";
    mark.title = "未保存";
    mark.setAttribute("aria-hidden", "true");

    head.append(label, code, mark);

    const control = document.createElement("div");
    control.className = "cfg-control";
    control.append(createControl(key, field));

    row.append(head, control);

    if (field && field.hint) {
      const hint = document.createElement("p");
      hint.className = "cfg-hint";
      hint.textContent = String(field.hint);
      row.append(hint);
    }

    cfgState.rows.push({ key, field, row, mark });
    return row;
  }

  function buildConfigList() {
    if (!cfgEl.list) return;
    cfgEl.list.textContent = "";
    cfgState.rows = [];
    cfgState.groups = [];

    const buckets = new Map();
    for (const group of CONFIG_GROUPS) buckets.set(group.name, []);
    for (const [key, field] of Object.entries(cfgState.schema)) {
      if (!field || field.invisible) continue;
      const name = assignGroupOf(key, field);
      if (!buckets.has(name)) buckets.set(name, []);
      buckets.get(name).push(key);
    }

    let index = 0;
    for (const [name, keys] of buckets) {
      if (!keys.length) continue;
      const groupMeta = CONFIG_GROUPS.find((group) => group.name === name);
      const section = document.createElement("details");
      section.className = "cfg-group";
      section.dataset.group = name;
      section.open = true;
      section.style.animationDelay = `${Math.min(index, 8) * 24}ms`;
      index += 1;

      const summary = document.createElement("summary");
      summary.className = "cfg-group-head";
      const groupName = document.createElement("span");
      groupName.className = "cfg-group-name";
      groupName.textContent = groupMeta && groupMeta.hint ? `${name} · ${groupMeta.hint}` : name;
      const count = document.createElement("span");
      count.className = "cfg-group-count";
      summary.append(groupName, count);
      section.append(summary);

      const body = document.createElement("div");
      body.className = "cfg-rows";
      for (const key of keys) body.append(createRow(key, cfgState.schema[key]));
      section.append(body);

      cfgEl.list.append(section);
      cfgState.groups.push({ name, section, count, keys });
    }

    if (!cfgState.groups.length) {
      const empty = document.createElement("p");
      empty.className = "cfg-empty";
      empty.textContent = "这个插件没有可编辑的配置项。";
      cfgEl.list.append(empty);
    }
  }

  function refreshConfigVisibility() {
    const shownByKey = new Map();
    for (const entry of cfgState.rows) {
      const ok = isVisible(entry.key, entry.field) && matchesQuery(entry.key, entry.field);
      shownByKey.set(entry.key, ok);
      entry.row.hidden = !ok;
      entry.mark.classList.toggle("is-on", cfgState.dirty.has(entry.key));
    }
    for (const group of cfgState.groups) {
      let shown = 0;
      for (const key of group.keys) if (shownByKey.get(key)) shown += 1;
      group.section.hidden = shown === 0;
      group.count.textContent = String(shown);
      if (cfgState.query && shown > 0) group.section.open = true;
    }
  }

  function refreshConfigMeta() {
    if (!cfgEl.meta) return;
    const total = Object.keys(cfgState.schema).length;
    const parts = [`${total} 项`, `${cfgState.groups.length} 组`];
    if (cfgState.query) {
      const matched = cfgState.rows.filter((entry) => !entry.row.hidden).length;
      parts.push(`匹配 ${matched} 项`);
    }
    cfgEl.meta.textContent = parts.join(" · ");
  }

  function refreshConfig() {
    refreshConfigVisibility();
    const count = cfgState.dirty.size;
    if (cfgEl.save) {
      cfgEl.save.disabled = count === 0 || cfgState.status !== "ready";
      cfgEl.save.textContent = count ? `保存 (${count})` : "保存";
    }
    if (cfgEl.dirty) {
      cfgEl.dirty.hidden = count === 0;
      if (count) cfgEl.dirty.textContent = `${count} 处未保存`;
    }
    if (cfgEl.revert) cfgEl.revert.hidden = count === 0;
    refreshConfigMeta();
  }

  function setDraft(key, value) {
    const same = looseEqual(cfgState.values[key], value);
    cfgState.draft[key] = value;
    if (same) cfgState.dirty.delete(key);
    else cfgState.dirty.add(key);
    refreshConfig();
  }

  async function saveConfig() {
    if (!cfgState.dirty.size || cfgState.status !== "ready") return;
    const patch = {};
    for (const key of cfgState.dirty) patch[key] = cfgState.draft[key];
    if (cfgEl.save) {
      cfgEl.save.disabled = true;
      cfgEl.save.textContent = "保存中…";
    }
    try {
      const result = await apiPost("config", patch);
      Object.assign(cfgState.values, patch);
      cfgState.dirty.clear();
      cfgState.draft = {};
      const saved =
        result && Array.isArray(result.saved)
          ? result.saved.length
          : Object.keys(patch).length;
      // 写盘 ≠ 生效：运行期配置在插件初始化时读一次，必须明确告诉用户要重载。
      const needsReload = Boolean(result && result.requires_reload);
      toast(
        needsReload
          ? `已保存 ${saved} 项 · 需重载插件才生效（插件管理 → 重载）`
          : `已保存 ${saved} 项`
      );
    } catch (error) {
      toast(`保存失败：${(error && error.message) || error}`, true);
    } finally {
      refreshConfig();
    }
  }

  function revertConfig() {
    cfgState.dirty.clear();
    cfgState.draft = {};
    // 值回退了，控件状态也要跟着回退：重建一次列表
    const groups = Array.from(cfgEl.list.querySelectorAll("details"));
    const openState = new Map(groups.map((group) => [group.dataset.group, group.open]));
    buildConfigList();
    for (const group of cfgEl.list.querySelectorAll("details")) {
      if (openState.has(group.dataset.group)) group.open = openState.get(group.dataset.group);
    }
    toast("已撤销改动");
  }

  function renderConfigFail(message) {
    if (!cfgEl.list) return;
    cfgEl.list.textContent = "";
    const box = document.createElement("div");
    box.className = "cfg-fail";
    const strong = document.createElement("strong");
    strong.textContent = "配置读取失败";
    const span = document.createElement("span");
    span.textContent = message;
    box.append(strong, span);
    cfgEl.list.append(box);
    if (cfgEl.meta) cfgEl.meta.textContent = "读取失败";
  }

  async function loadConfigPage() {
    if (cfgState.status === "loading" || cfgState.status === "ready") return;
    cfgState.status = "loading";
    if (cfgEl.list) {
      cfgEl.list.textContent = "";
      for (let index = 0; index < 3; index += 1) {
        const skeleton = document.createElement("div");
        skeleton.className = "cfg-skeleton";
        cfgEl.list.append(skeleton);
      }
    }
    try {
      const [schema, values] = await Promise.all([
        apiGet("config/schema"),
        apiGet("config"),
      ]);
      if (!schema || typeof schema !== "object") {
        throw new Error("配置 schema 为空");
      }
      cfgState.schema = schema;
      cfgState.values = values && typeof values === "object" ? values : {};
      cfgState.status = "ready";
      buildConfigList();
      refreshConfig();
    } catch (error) {
      cfgState.status = "failed";
      renderConfigFail((error && error.message) || String(error));
      refreshConfig();
    }
  }

  if (cfgEl.search) {
    cfgEl.search.addEventListener("input", () => {
      cfgState.query = cfgEl.search.value.trim().toLowerCase();
      refreshConfigVisibility();
      refreshConfigMeta();
    });
  }
  if (cfgEl.save) cfgEl.save.addEventListener("click", saveConfig);
  if (cfgEl.revert) cfgEl.revert.addEventListener("click", revertConfig);
  if (cfgEl.expand) {
    cfgEl.expand.addEventListener("click", () => {
      for (const group of cfgState.groups) if (!group.section.hidden) group.section.open = true;
    });
  }
  if (cfgEl.collapse) {
    cfgEl.collapse.addEventListener("click", () => {
      for (const group of cfgState.groups) group.section.open = false;
    });
  }
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    if (shellEl.dataset.view !== "config") return;
    event.preventDefault();
    saveConfig();
  });

  /* ── 启动 ─────────────────────────────────────────────────────── */

  function bindSdk() {
    const sdk = getSdk();
    if (!sdk) {
      setStatus("error", "Bridge 缺失");
      return;
    }
    if (typeof sdk.onContext === "function") {
      sdk.onContext((nextContext) => {
        context = nextContext || context;
      });
    }
    try {
      const pending = sdk.ready();
      if (pending && typeof pending.then === "function") {
        pending.then(
          (nextContext) => {
            context = nextContext || context;
            setStatus(canBridge() ? "ready" : "idle", canBridge() ? "已连接" : "独立打开");
          },
          () => setStatus("error", "Bridge 异常"),
        );
      }
    } catch (error) {
      setStatus("error", "Bridge 异常");
    }
    setStatus(canBridge() ? "ready" : "idle", canBridge() ? "已连接" : "独立打开");
  }

  function start() {
    bindSdk();
    // 先读上次视图再写：原来的顺序是「先 showView('studio') → 触发一次 POST，
    // 再去 GET 上次视图」，POST 先落地时读回来的就是刚写进去的 studio，
    // 表现为「上次停在相册」随机失效。
    readStoredView()
      .then((saved) => {
        /* 只恢复「生图台/相册」两种工作视图。配置是低频设置页，
           若上次停在配置，重新进入仍回到生图台，否则每次打开控制台都落在设置里。 */
        showView(saved === "album" ? "album" : "studio");
      })
      .catch(() => showView("studio"));
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
