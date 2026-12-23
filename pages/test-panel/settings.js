window.bindPanelSettings = function (getBridge, unwrap, onSaved) {
  const byId = id => document.getElementById(id);
  const dialog = byId("settingsDialog");
  const nav = byId("settingsNav");
  const category = byId("settingsCategory");
  const fields = byId("settingsFields");
  const status = byId("settingsStatus");
  const save = byId("settingsSave");
  const undo = byId("settingsUndo");
  const resume = byId("settingsContinue");
  const discard = byId("settingsDiscard");
  const ranges = { steps: 1, scale: 0.5, cfg: 0.05, openai_vibe_strength: 0.01,
    openai_director_strength: 0.01, openai_director_secondary_strength: 0.01 };
  const notes = {
    call_mode: "LLM 生图工具、聊天指令和陪伴联动共用。按第三方站点支持的协议选择。",
    model: "全局默认值，不覆盖生图面板的临时参数",
    enable_direct_failover: "备用站点列表在 AstrBot 插件配置中管理",
    image_history_limit: "0 表示不限数量。超出上限时会清理较早的图片。",
    enable_upstream_billing_sync: "需要启用用量统计并配置 sta1n Token",
    openai_seed: "-1 表示随机",
    negative: "留空使用内置负面提示词",
    translate_provider: "AstrBot 供应商 ID",
    interrogate_provider: "AstrBot 供应商 ID",
  };
  let snapshot, index = 0, loading = 0, saving = false;
  let cleanupTimer = null, cleanupListener = null;
  const controls = new Map();

  function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  function changes() {
    const patch = {};
    for (const [key, { spec, input, clear }] of controls) {
      if (spec.type === "password") {
        if (clear?.checked) patch[key] = "";
        else if (input.value.trim()) patch[key] = input.value.trim();
        continue;
      }
      const value = input.type === "checkbox" ? input.checked :
        input.type === "number" ? input.valueAsNumber : input.value;
      if (value !== spec.value) patch[key] = value;
    }
    return patch;
  }

  function update(message = "", error = false) {
    const patch = changes();
    const count = Object.keys(patch).length;
    status.textContent = message || (count ? `${count} 项未保存` : "与插件配置同步");
    status.classList.toggle("settings-error", error);
    save.disabled = undo.disabled = saving || !count;
    fields.disabled = saving;
    for (const [key, { row }] of controls) row.classList.toggle("modified", key in patch);
  }

  function selectGroup(next) {
    index = next;
    category.selectedIndex = index;
    Array.from(nav.children).forEach((button, i) => {
      button.setAttribute("aria-current", String(i === index));
      fields.children[i].hidden = i !== index;
    });
    fields.scrollTop = 0;
  }

  function makeField(spec, group) {
    const key = spec.key;
    const row = element("div", "setting-row");
    const label = element("label", "setting-label", spec.description);
    label.htmlFor = `setting-${key}`;
    if (notes[key]) label.append(element("small", "", notes[key]));
    const box = element("div", "setting-control");
    let input, clear;
    if (spec.options) {
      input = element("select", "select acrylic-input");
      spec.options.forEach((value, i) => input.add(new Option(spec.labels?.[i] || value, value)));
      if (!spec.options.includes(spec.value)) input.add(new Option(spec.value, spec.value));
      input.value = spec.value;
    } else if (spec.type === "bool") {
      input = element("input", "setting-switch");
      input.type = "checkbox";
      input.setAttribute("role", "switch");
      input.checked = spec.value;
    } else if (spec.type === "password") {
      input = element("input", "input acrylic-input");
      input.type = "password";
      input.autocomplete = "new-password";
      input.placeholder = spec.configured ? "已配置 · 留空保留原密钥" : "未配置";
      if (spec.configured) {
        const remove = element("label", "setting-clear", "清除密钥");
        clear = element("input", "");
        clear.type = "checkbox";
        clear.oninput = () => { input.disabled = clear.checked; };
        remove.prepend(clear);
        box.append(remove);
      }
    } else if (["int", "float"].includes(spec.type)) {
      input = element("input", "input acrylic-input");
      input.type = "number";
      input.required = true;
      input.min = spec.min;
      if (spec.max != null) input.max = spec.max;
      input.step = spec.type === "int" ? 1 : "any";
      input.value = spec.value;
      if (ranges[key]) {
        box.classList.add("parameter-range");
        const slider = element("input", "");
        slider.type = "range";
        slider.setAttribute("aria-label", spec.description);
        slider.min = spec.min;
        slider.max = spec.max;
        slider.step = ranges[key];
        slider.value = input.value;
        slider.oninput = () => { input.value = slider.value; };
        input.oninput = () => { slider.value = input.value; };
        box.append(slider);
      }
    } else {
      const long = ["negative", "character_preset", "default_outfit"].includes(key);
      input = element(long ? "textarea" : "input", "input acrylic-input");
      if (long) input.rows = 3;
      if (key.endsWith("base_url")) {
        input.type = "url";
        input.placeholder = "https://";
        input.required = key === "base_url";
      }
      input.value = spec.value;
    }
    input.id = label.htmlFor;
    if (clear) box.prepend(input);
    else box.append(input);
    row.append(label, box);
    controls.set(key, { input, clear, row, spec, group });
    return row;
  }

  function render(data, message) {
    if (!data?.groups?.length || !data.revision) throw new Error("设置数据不可用，请重载插件");
    snapshot = data;
    controls.clear();
    fields.replaceChildren();
    nav.replaceChildren();
    category.replaceChildren();
    data.groups.forEach(({ title, fields: specs }, i) => {
      const button = element("button", "", title);
      button.type = "button";
      button.prepend(element("span", "", String(i + 1).padStart(2, "0")));
      button.onclick = () => selectGroup(i);
      nav.append(button);
      category.add(new Option(title));
      const section = element("section", "");
      section.append(element("h3", "", title));
      specs.forEach(spec => section.append(makeField(spec, i)));
      fields.append(section);
    });
    selectGroup(index);
    update(message);
  }

  category.onchange = () => selectGroup(category.selectedIndex);
  fields.oninput = () => update();
  undo.onclick = () => render(snapshot, "已撤销修改");
  byId("settingsBtn").onclick = async () => {
    const request = ++loading;
    cancelPendingCleanup();
    clearDom();
    dialog.showModal();
    update("读取设置中…");
    try {
      const bridge = await getBridge();
      const data = unwrap(await bridge.apiGet("test_panel/settings"));
      if (loading === request) render(data);
    } catch {
      if (loading === request) update("读取失败，请重载插件后重试", true);
    }
  };

  save.onclick = async () => {
    const patch = changes();
    for (const [key, { input, group }] of controls) {
      if (key in patch && !input.checkValidity()) {
        selectGroup(group);
        input.reportValidity();
        return;
      }
    }
    saving = true;
    update("正在保存…");
    try {
      const bridge = await getBridge();
      const response = await bridge.apiPost("test_panel/settings_save", {
        revision: snapshot.revision, changes: patch,
      });
      saving = false;
      if (response?.status === "error") throw new Error(response.message);
      render(unwrap(response), "已保存 · 全局设置已生效");
      onSaved();
    } catch (err) {
      saving = false;
      update(err?.message || "保存失败，请重试", true);
    }
  };

  function confirmDiscard(active) {
    for (const button of [save, undo]) button.classList.toggle("hidden", active);
    for (const button of [resume, discard]) button.classList.toggle("hidden", !active);
    fields.disabled = active;
    if (active) {
      status.textContent = "放弃未保存的设置？";
      resume.focus();
    } else {
      update();
    }
  }

  function cancelPendingCleanup() {
    if (cleanupTimer !== null) {
      clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    if (cleanupListener) {
      dialog.removeEventListener("transitionend", cleanupListener);
      cleanupListener = null;
    }
  }

  function clearDom() {
    fields.replaceChildren();
    nav.replaceChildren();
    category.replaceChildren();
    confirmDiscard(false);
  }

  function scheduleDomCleanup() {
    cancelPendingCleanup();
    const reducedMotion = Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    if (reducedMotion) {
      if (!dialog.open) clearDom();
      return;
    }
    const finish = () => {
      cancelPendingCleanup();
      if (!dialog.open) clearDom();
    };
    cleanupListener = event => {
      if (event.target === dialog && event.propertyName === "opacity") finish();
    };
    dialog.addEventListener("transitionend", cleanupListener);
    cleanupTimer = setTimeout(finish, 220);
  }

  function close() {
    loading++;
    snapshot = null;
    controls.clear();
    dialog.close();
    scheduleDomCleanup();
  }
  function requestClose() {
    if (saving) return;
    if (!discard.classList.contains("hidden")) confirmDiscard(false);
    else if (Object.keys(changes()).length) confirmDiscard(true);
    else close();
  }
  resume.onclick = () => confirmDiscard(false);
  discard.onclick = close;
  byId("settingsClose").onclick = requestClose;
  dialog.oncancel = event => { event.preventDefault(); requestClose(); };
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (
      event.clientX < bounds.left ||
      event.clientX > bounds.right ||
      event.clientY < bounds.top ||
      event.clientY > bounds.bottom
    ) {
      requestClose();
    }
  });
};
