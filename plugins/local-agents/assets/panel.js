/**
 * 智能体团队配置面板（经典脚本，无构建、无外部依赖）。
 * 1) 顶部仅保留搜索与「重新检测」，移除底栏与冗余云端分区；
 * 2) 主体以双列卡片网格按「可用」「待登录」「未安装」三组展示内置智能体、全部本机智能体与「通用」入口；
 * 3) 所有品牌图标取自官方 SVG（brand-icons.js）与 KenFutWork 品牌标（kenfutwork-logo.svg）；
 * 4) 点击任意外部智能体卡片（含 Pi）统一弹出居中配置弹窗，支持切换「自带配置」/「KenFutWork 模型」与设置程序路径/参数。
 */

(() => {
  const BRAND_ICONS = window.__KFW_BRAND_ICONS__ || {};
  let iconUidSeq = 0;

  const state = {
    query: "",
    busy: false,
    saving: false,
    pickingPath: false,
    providers: [],
    preferences: {},
    providerInstances: [],
    modalKey: null,
    modalDraft: null,
    toastTimer: null,
  };

  const els = {
    searchInput: document.getElementById("search-input"),
    btnRefresh: document.getElementById("btn-refresh"),
    content: document.getElementById("content"),
    modalBackdrop: document.getElementById("modal-backdrop"),
    modalDialog: document.getElementById("modal-dialog"),
    toast: document.getElementById("toast"),
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function showToast(text, isError) {
    if (state.toastTimer) {
      window.clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    if (!text) {
      els.toast.hidden = true;
      return;
    }
    els.toast.textContent = text;
    els.toast.className = isError ? "toast err" : "toast";
    els.toast.hidden = false;
    state.toastTimer = window.setTimeout(
      () => {
        els.toast.hidden = true;
        state.toastTimer = null;
      },
      isError ? 4200 : 2400,
    );
  }

  function createIconTile(iconKind) {
    const tile = el("span", "icon-tile");
    tile.setAttribute("aria-hidden", "true");
    if (iconKind === "first-party") {
      const img = document.createElement("img");
      img.src = "./kenfutwork-logo.svg";
      img.alt = "";
      img.className = "kfw-logo";
      img.draggable = false;
      tile.appendChild(img);
      return tile;
    }
    const rawSvg = BRAND_ICONS[iconKind] || BRAND_ICONS.generic || "";
    if (rawSvg) {
      iconUidSeq += 1;
      const uid = `p${iconUidSeq}`;
      const scopedSvg = rawSvg
        .replaceAll("kfw-gem", `kfw-gem-${uid}`)
        .replaceAll("kfw-mm", `kfw-mm-${uid}`)
        .replaceAll("kfw-qwen-grad", `kfw-qwen-grad-${uid}`)
        .replaceAll("kfw-ag-", `kfw-ag-${uid}-`);
      const doc = new DOMParser().parseFromString(scopedSvg, "image/svg+xml");
      const svg = doc.documentElement;
      if (svg && svg.nodeName.toLowerCase() === "svg") {
        tile.appendChild(document.importNode(svg, true));
      }
    }
    return tile;
  }

  function createCloseIcon() {
    const doc = new DOMParser().parseFromString(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
      "image/svg+xml",
    );
    return document.importNode(doc.documentElement, true);
  }

  function notifyHostAgentsChanged() {
    try {
      if (window.parent && window.parent !== window) {
        let targetOrigin = window.location.origin;
        if (document.referrer) {
          const parsed = new URL(document.referrer);
          if (
            parsed.hostname === "localhost" ||
            parsed.hostname === "127.0.0.1" ||
            parsed.hostname === "[::1]"
          ) {
            targetOrigin = parsed.origin;
          }
        }
        window.parent.postMessage(
          { type: "kenfutwork:agents-changed" },
          targetOrigin,
        );
      }
    } catch {
      /* 跨域父窗口静默忽略 */
    }
  }

  async function apiJson(url, options) {
    const init = Object.assign({ credentials: "include" }, options || {});
    if (init.body && typeof init.body !== "string") {
      init.headers = Object.assign(
        { "content-type": "application/json" },
        init.headers || {},
      );
      init.body = JSON.stringify(init.body);
    }
    const res = await fetch(url, init);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg =
        data?.error?.message ||
        data?.message ||
        `操作失败（HTTP ${res.status}）`;
      throw new Error(msg);
    }
    return data;
  }

  function driverKeyOf(provider) {
    return provider.providerId || provider.id;
  }

  function supportsHostProvider(provider) {
    return Boolean(
      Array.isArray(provider?.authModes) &&
        provider.authModes.indexOf("host-provider") >= 0,
    );
  }

  function allowedChatApisForDriver(driverKey, hasCustomHeaders) {
    switch (driverKey) {
      case "deepseek":
      case "pi-rpc":
        return ["completions", "responses", "anthropic"];
      case "opencode":
      case "kimi":
        return ["completions", "anthropic"];
      case "copilot":
        return hasCustomHeaders ? [] : ["completions", "anthropic"];
      case "qwen":
      case "minimax-code":
        return hasCustomHeaders ? [] : ["completions"];
      case "codex":
        return hasCustomHeaders ? [] : ["responses"];
      case "claude-code":
        return hasCustomHeaders ? [] : ["anthropic"];
      case "custom-acp":
        return hasCustomHeaders
          ? []
          : ["completions", "responses", "anthropic"];
      default:
        return [];
    }
  }

  function modelChatApi(instance, model) {
    if (model?.chatApi) {
      const switchesProtocol =
        (model.chatApi === "anthropic" && instance?.protocol !== "anthropic") ||
        ((model.chatApi === "completions" || model.chatApi === "responses") &&
          instance?.protocol !== "openai-compatible");
      if (switchesProtocol && !instance?.compat?.endpoints?.[model.chatApi]) {
        return null;
      }
      return model.chatApi;
    }
    const protocol = instance?.protocol;
    if (protocol === "anthropic") return "anthropic";
    if (protocol === "openai-compatible") {
      return instance?.compat?.chatApi === "responses"
        ? "responses"
        : "completions";
    }
    return null;
  }

  function chatModelsOf(instance, driverKey) {
    if (!instance || !Array.isArray(instance.models)) return [];
    const hasHeaders = Boolean(
      (Array.isArray(instance.headerKeys) && instance.headerKeys.length > 0) ||
        (instance.headers && Object.keys(instance.headers).length > 0),
    );
    const allowed = driverKey
      ? allowedChatApisForDriver(driverKey, hasHeaders)
      : null;
    return instance.models.filter((m) => {
      if (m?.capability !== "chat" || m.enabled === false) return false;
      if (!allowed) return true;
      const api = modelChatApi(instance, m);
      return Boolean(api && allowed.indexOf(api) >= 0);
    });
  }

  function activeHostInstances(driverKey) {
    return state.providerInstances.filter((inst) => {
      if (!inst || inst.enabled === false) return false;
      if (!driverKey) return true;
      return chatModelsOf(inst, driverKey).length > 0;
    });
  }

  function firstHostSelection(driverKey) {
    const instances = activeHostInstances(driverKey);
    if (instances.length === 0) return { providerInstanceId: "", model: "" };
    const preferred =
      instances.find(
        (inst) =>
          inst.hasCredential && chatModelsOf(inst, driverKey).length > 0,
      ) ||
      instances.find((inst) => chatModelsOf(inst, driverKey).length > 0) ||
      instances[0];
    const models = chatModelsOf(preferred, driverKey);
    return {
      providerInstanceId: preferred.id,
      model: models[0] ? models[0].id : "",
    };
  }

  function parseArgsText(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed) return [];
    return trimmed.split(/\s+/u).filter(Boolean).slice(0, 32);
  }

  function providerStatus(provider) {
    if (provider.available !== false) return "ok";
    const key = driverKeyOf(provider);
    if (provider.binaryPath || state.preferences[key]) return "warn";
    return "idle";
  }

  function cardSubtitle(provider) {
    const key = driverKeyOf(provider);
    if (provider.id === "first-party") return "跟随对话模型";
    if (provider.available !== false) {
      if (provider.authMode === "host-provider") return "KenFutWork 模型";
      return provider.version ? `v${provider.version}` : "自带配置";
    }
    if (provider.binaryPath) {
      if (provider.authMode === "host-provider") return "待选模型";
      return supportsHostProvider(provider)
        ? "待登录 · 可切 KenFutWork 模型"
        : "待登录";
    }
    if (key === "custom-acp") {
      return state.preferences[key] ? "待检查配置" : "接入其他本地智能体";
    }
    if (state.preferences[key]) return "待检查配置";
    return "未安装";
  }

  function statusBadgeText(provider) {
    const status = providerStatus(provider);
    if (status === "ok") return "可用";
    if (status === "warn") {
      if (provider.binaryPath) {
        return provider.authMode === "host-provider" ? "待配置" : "待登录";
      }
      return "待配置";
    }
    return driverKeyOf(provider) === "custom-acp" ? "未配置" : "未安装";
  }

  function findProviderByKey(key) {
    return state.providers.find((p) => driverKeyOf(p) === key) || null;
  }

  function openModal(provider) {
    const key = driverKeyOf(provider);
    const pref = state.preferences[key] || {};
    const def = firstHostSelection(key);
    state.modalKey = key;
    state.modalDraft = {
      authMode: pref.authMode || provider.authMode || "native",
      providerInstanceId: pref.providerInstanceId || def.providerInstanceId,
      model: pref.model || def.model,
      cliPath: pref.cliPath || "",
      argsText: Array.isArray(pref.args) ? pref.args.join(" ") : "",
    };
    renderModal();
  }

  function closeModal() {
    if (state.saving) return;
    state.modalKey = null;
    state.modalDraft = null;
    state.pickingPath = false;
    els.modalBackdrop.hidden = true;
    clear(els.modalDialog);
  }

  async function pickCliFolder(targetKey) {
    if (state.saving || state.pickingPath) return;
    state.pickingPath = true;
    renderModal();
    try {
      const status = await apiJson("/api/system/directory-picker");
      if (status?.available !== true) {
        showToast(
          status?.reason || "当前形态不支持系统文件夹选择器，请手动填写路径。",
          true,
        );
        return;
      }
      const result = await apiJson("/api/system/pick-directory", {
        method: "POST",
        body: {},
      });
      if (state.modalKey !== targetKey || !state.modalDraft) return;
      if (result?.status === "picked" && result.path) {
        state.modalDraft.cliPath = result.path;
        return;
      }
      if (result?.status === "unavailable" || result?.status === "failed") {
        showToast(result.reason || "打开文件夹选择器失败", true);
      }
    } catch (err) {
      if (state.modalKey === targetKey) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    } finally {
      state.pickingPath = false;
      if (state.modalKey === targetKey && state.modalDraft) {
        renderModal();
      }
    }
  }

  async function loadAll(forceRefresh) {
    state.busy = true;
    els.btnRefresh.disabled = true;
    els.btnRefresh.classList.add("loading");
    try {
      const providersUrl = forceRefresh
        ? "/api/instance/harness-providers?refresh=1"
        : "/api/instance/harness-providers";
      const results = await Promise.all([
        apiJson(providersUrl),
        apiJson("/api/instance/settings").catch(() => ({ settings: {} })),
        apiJson("/api/provider-instances").catch(() => ({ instances: [] })),
      ]);
      state.preferences = results[1]?.settings?.cliDriverPreferences || {};
      state.providerInstances = Array.isArray(results[2]?.instances)
        ? results[2].instances
        : [];
      state.providers = Array.isArray(results[0]?.providers)
        ? results[0].providers.slice()
        : [];
      if (forceRefresh) {
        notifyHostAgentsChanged();
      }
      render();
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
      return false;
    } finally {
      state.busy = false;
      els.btnRefresh.disabled = false;
      els.btnRefresh.classList.remove("loading");
    }
  }

  async function saveDriverPreference(driverKey, nextPref, successText) {
    state.saving = true;
    renderModal();
    const merged = Object.assign({}, state.preferences);
    if (nextPref === null) {
      delete merged[driverKey];
    } else {
      merged[driverKey] = nextPref;
    }
    try {
      await apiJson("/api/instance/settings", {
        method: "PATCH",
        body: { cliDriverPreferences: merged },
      });
      await loadAll(true);
      state.saving = false;
      closeModal();
      showToast(successText || "已保存", false);
    } catch (err) {
      state.saving = false;
      renderModal();
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  }

  function renderCard(provider) {
    const status = providerStatus(provider);
    const key = driverKeyOf(provider);
    const isDimmed = status === "idle" && key !== "custom-acp";
    const card = el("button", isDimmed ? "agent-card dimmed" : "agent-card");
    card.type = "button";
    card.appendChild(createIconTile(provider.iconKind || "generic"));

    const text = el("div", "card-text");
    text.appendChild(el("span", "card-name", provider.displayName));
    const sub = el(
      "span",
      status === "warn" ? "card-sub warn" : "card-sub",
      cardSubtitle(provider),
    );
    text.appendChild(sub);
    card.appendChild(text);

    const dot = el("span", `status-dot ${status}`);
    dot.title = statusBadgeText(provider);
    card.appendChild(dot);

    card.addEventListener("click", () => openModal(provider));
    return card;
  }

  function renderSection(title, items) {
    const sec = el("section", "section");
    const head = el("div", "section-head");
    head.appendChild(el("span", "section-title", title));
    head.appendChild(el("span", "section-count", String(items.length)));
    sec.appendChild(head);

    const grid = el("div", "card-grid");
    items.forEach((provider) => {
      grid.appendChild(renderCard(provider));
    });
    sec.appendChild(grid);
    return sec;
  }

  function render() {
    clear(els.content);
    const q = state.query.trim().toLowerCase();
    const matched = state.providers.filter((provider) => {
      if (!q) return true;
      return (
        provider.displayName.toLowerCase().includes(q) ||
        driverKeyOf(provider).toLowerCase().includes(q)
      );
    });

    if (matched.length === 0) {
      els.content.appendChild(el("div", "empty", "没有找到匹配的智能体"));
      return;
    }

    const ready = matched
      .filter((p) => providerStatus(p) === "ok")
      .sort((a, b) => {
        if (a.id === "first-party") return -1;
        if (b.id === "first-party") return 1;
        return a.displayName.localeCompare(b.displayName);
      });

    const needsLogin = matched
      .filter((p) => providerStatus(p) === "warn")
      .sort((a, b) => {
        const hostA = supportsHostProvider(a) ? 0 : 1;
        const hostB = supportsHostProvider(b) ? 0 : 1;
        if (hostA !== hostB) return hostA - hostB;
        return a.displayName.localeCompare(b.displayName);
      });

    const notInstalled = matched
      .filter((p) => providerStatus(p) === "idle")
      .sort((a, b) => {
        const keyA = driverKeyOf(a);
        const keyB = driverKeyOf(b);
        if (keyA === "custom-acp") return 1;
        if (keyB === "custom-acp") return -1;
        return a.displayName.localeCompare(b.displayName);
      });

    if (ready.length > 0) {
      els.content.appendChild(renderSection("可用", ready));
    }
    if (needsLogin.length > 0) {
      els.content.appendChild(renderSection("待登录", needsLogin));
    }
    if (notInstalled.length > 0) {
      els.content.appendChild(renderSection("未安装", notInstalled));
    }
  }

  function renderModal() {
    if (!state.modalKey || !state.modalDraft) {
      els.modalBackdrop.hidden = true;
      clear(els.modalDialog);
      return;
    }
    const provider = findProviderByKey(state.modalKey);
    if (!provider) {
      closeModal();
      return;
    }

    const key = driverKeyOf(provider);
    const draft = state.modalDraft;
    const status = providerStatus(provider);
    const isBuiltIn = provider.id === "first-party";
    const isCustom = key === "custom-acp";
    const hasSavedPref = Boolean(state.preferences[key]);
    const supportsHost = supportsHostProvider(provider);
    if (!supportsHost && draft.authMode === "host-provider") {
      draft.authMode = "native";
    }

    clear(els.modalDialog);
    els.modalBackdrop.hidden = false;

    // 弹窗顶栏
    const header = el("div", "modal-header");
    header.appendChild(createIconTile(provider.iconKind || "generic"));
    const titleWrap = el("div", "modal-title-wrap");
    const titleEl = el("h2", "modal-title", provider.displayName);
    titleEl.id = "modal-title";
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(
      el(
        "span",
        status === "ok" ? "pill ok" : status === "warn" ? "pill warn" : "pill",
        statusBadgeText(provider),
      ),
    );
    header.appendChild(titleWrap);

    const closeBtn = el("button", "icon-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.appendChild(createCloseIcon());
    closeBtn.addEventListener("click", closeModal);
    header.appendChild(closeBtn);
    els.modalDialog.appendChild(header);

    // 弹窗内容
    const body = el("div", "modal-body");

    if (isBuiltIn) {
      body.appendChild(
        el(
          "div",
          "callout",
          "KenFutWork 内置智能体，直接使用当前对话所选的模型与全部能力。",
        ),
      );
      els.modalDialog.appendChild(body);

      const footer = el("div", "modal-footer");
      const right = el("div", "footer-right");
      const okBtn = el("button", "btn primary", "知道了");
      okBtn.type = "button";
      okBtn.addEventListener("click", closeModal);
      right.appendChild(okBtn);
      footer.appendChild(right);
      els.modalDialog.appendChild(footer);
      return;
    }

    if (provider.available === false && provider.unavailableReason) {
      const hint = el(
        "div",
        status === "warn" ? "callout warn" : "callout",
        provider.unavailableReason,
      );
      if (provider.binaryPath) {
        hint.appendChild(el("div", "callout-path", provider.binaryPath));
      }
      body.appendChild(hint);
    } else if (provider.binaryPath) {
      const info = el("div", "callout", "已检测到本地程序");
      info.appendChild(el("div", "callout-path", provider.binaryPath));
      body.appendChild(info);
    }

    // 模型来源
    const modeField = el("div", "field");
    modeField.appendChild(el("span", "field-label", "模型来源"));
    const seg = el("div", "segmented");
    const nativeBtn = el(
      "button",
      `seg-btn${draft.authMode === "native" ? " active" : ""}`,
      "自带配置",
    );
    nativeBtn.type = "button";
    nativeBtn.disabled = state.saving;
    nativeBtn.addEventListener("click", () => {
      draft.authMode = "native";
      renderModal();
    });
    const hostBtn = el(
      "button",
      `seg-btn${draft.authMode === "host-provider" ? " active" : ""}`,
      "KenFutWork 模型",
    );
    hostBtn.type = "button";
    hostBtn.disabled = state.saving || !supportsHost;
    if (!supportsHost) hostBtn.title = "当前智能体仅支持自带配置";
    hostBtn.addEventListener("click", () => {
      draft.authMode = "host-provider";
      if (
        !draft.providerInstanceId ||
        !activeHostInstances(key).some((i) => i.id === draft.providerInstanceId)
      ) {
        const def = firstHostSelection(key);
        draft.providerInstanceId = def.providerInstanceId;
        draft.model = def.model;
      }
      renderModal();
    });
    seg.appendChild(nativeBtn);
    seg.appendChild(hostBtn);
    modeField.appendChild(seg);
    if (!supportsHost) {
      modeField.appendChild(
        el(
          "span",
          "field-hint",
          "该智能体上游协议暂不支持跳过登录由 KenFutWork 接管模型，请先按上方提示完成自带配置登录。",
        ),
      );
    }
    body.appendChild(modeField);

    // 选用 KenFutWork 模型时展示与当前驱动协议兼容的供应商与模型选择
    if (draft.authMode === "host-provider") {
      const instances = activeHostInstances(key);
      if (instances.length === 0) {
        const hasAnyInstance = activeHostInstances(null).length > 0;
        body.appendChild(
          el(
            "div",
            "callout warn",
            hasAnyInstance
              ? "当前已配置的供应商接口协议与该智能体不兼容，请在「设置 → 模型设置」中添加兼容的供应商。"
              : "还没有可用的模型供应商，请先在「设置 → 模型设置」中添加。",
          ),
        );
      } else {
        const chosenInst =
          instances.find((inst) => inst.id === draft.providerInstanceId) ||
          instances[0];
        draft.providerInstanceId = chosenInst.id;

        const provField = el("div", "field");
        provField.appendChild(el("label", "field-label", "供应商"));
        const provSel = document.createElement("select");
        provSel.disabled = state.saving;
        instances.forEach((inst) => {
          const opt = document.createElement("option");
          opt.value = inst.id;
          opt.textContent =
            (inst.name || inst.id) + (inst.hasCredential ? "" : "（未配密钥）");
          provSel.appendChild(opt);
        });
        provSel.value = chosenInst.id;
        provSel.addEventListener("change", () => {
          const nextInst = instances.find((i) => i.id === provSel.value);
          const nextModels = chatModelsOf(nextInst, key);
          draft.providerInstanceId = provSel.value;
          draft.model = nextModels[0] ? nextModels[0].id : "";
          renderModal();
        });
        provField.appendChild(provSel);
        body.appendChild(provField);

        const models = chatModelsOf(chosenInst, key);
        const modelField = el("div", "field");
        modelField.appendChild(el("label", "field-label", "模型"));
        const modelSel = document.createElement("select");
        modelSel.disabled = state.saving || models.length === 0;
        if (models.length === 0) {
          const emptyOpt = document.createElement("option");
          emptyOpt.value = "";
          emptyOpt.textContent = "该供应商暂无可用模型";
          modelSel.appendChild(emptyOpt);
          draft.model = "";
        } else {
          models.forEach((m) => {
            const opt = document.createElement("option");
            opt.value = m.id;
            opt.textContent = m.name || m.id;
            modelSel.appendChild(opt);
          });
          const hasCurrent = models.some((m) => m.id === draft.model);
          draft.model = hasCurrent ? draft.model : models[0].id;
          modelSel.value = draft.model;
          modelSel.addEventListener("change", () => {
            draft.model = modelSel.value;
          });
        }
        modelField.appendChild(modelSel);
        body.appendChild(modelField);
      }
    }

    // 程序路径（支持手动填写路径，也支持打开系统文件夹选择器）
    const pathField = el("div", "field");
    pathField.appendChild(el("label", "field-label", "程序路径"));
    const pathRow = el("div", "input-row");
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.disabled = state.saving || state.pickingPath;
    pathInput.placeholder = isCustom
      ? "填写可执行文件路径或命令名"
      : "留空自动检测（支持填路径或选文件夹）";
    pathInput.value = draft.cliPath;
    pathInput.addEventListener("input", () => {
      draft.cliPath = pathInput.value;
    });
    const pickBtn = el("button", "btn", state.pickingPath ? "选择中…" : "选择");
    pickBtn.id = "btn-pick-cli-path";
    pickBtn.type = "button";
    pickBtn.title = "打开文件夹选择器";
    pickBtn.setAttribute("aria-label", "选择文件夹");
    pickBtn.disabled = state.saving || state.pickingPath;
    pickBtn.addEventListener("click", () => {
      void pickCliFolder(key);
    });
    pathRow.appendChild(pathInput);
    pathRow.appendChild(pickBtn);
    pathField.appendChild(pathRow);
    body.appendChild(pathField);

    // 通用智能体支持填写启动参数
    if (isCustom) {
      const argsField = el("div", "field");
      argsField.appendChild(el("label", "field-label", "启动参数"));
      const argsInput = document.createElement("input");
      argsInput.type = "text";
      argsInput.disabled = state.saving;
      argsInput.placeholder = "可选，多个参数用空格隔开";
      argsInput.value = draft.argsText;
      argsInput.addEventListener("input", () => {
        draft.argsText = argsInput.value;
      });
      argsField.appendChild(argsInput);
      body.appendChild(argsField);
    }

    els.modalDialog.appendChild(body);

    // 弹窗底栏
    const footer = el("div", "modal-footer");
    if (hasSavedPref) {
      const resetBtn = el("button", "btn ghost-danger", "恢复默认");
      resetBtn.type = "button";
      resetBtn.disabled = state.saving;
      resetBtn.addEventListener("click", () => {
        void saveDriverPreference(key, null, "已恢复默认");
      });
      footer.appendChild(resetBtn);
    }

    const right = el("div", "footer-right");
    const cancelBtn = el("button", "btn", "取消");
    cancelBtn.type = "button";
    cancelBtn.disabled = state.saving;
    cancelBtn.addEventListener("click", closeModal);
    right.appendChild(cancelBtn);

    const saveBtn = el(
      "button",
      "btn primary",
      state.saving ? "保存中…" : "保存",
    );
    saveBtn.type = "button";
    saveBtn.disabled = state.saving || state.pickingPath;
    saveBtn.addEventListener("click", () => {
      const cliPath = draft.cliPath.trim();
      if (isCustom && !cliPath) {
        showToast("请填写程序路径或命令名", true);
        pathInput.focus();
        return;
      }
      if (draft.authMode === "host-provider" && !draft.providerInstanceId) {
        showToast("请先在「设置 → 供应商」中添加供应商", true);
        return;
      }
      const nextPref = { authMode: draft.authMode };
      if (cliPath) nextPref.cliPath = cliPath;
      if (isCustom) {
        const parsedArgs = parseArgsText(draft.argsText);
        if (parsedArgs.length > 0) nextPref.args = parsedArgs;
      }
      if (draft.authMode === "host-provider") {
        nextPref.providerInstanceId = draft.providerInstanceId;
        if (draft.model) nextPref.model = draft.model;
      }
      void saveDriverPreference(key, nextPref, "已保存");
    });
    right.appendChild(saveBtn);
    footer.appendChild(right);
    els.modalDialog.appendChild(footer);
  }

  // 事件绑定
  els.searchInput.addEventListener("input", () => {
    state.query = els.searchInput.value;
    render();
  });

  els.btnRefresh.addEventListener("click", () => {
    void loadAll(true).then((ok) => {
      if (ok) showToast("已完成重新检测", false);
    });
  });

  els.modalBackdrop.addEventListener("click", (event) => {
    if (event.target === els.modalBackdrop) closeModal();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.modalKey) {
      closeModal();
    }
  });

  void loadAll(false);
})();
