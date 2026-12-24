/**
 * 本机智能体侧边栏管理面板（经典脚本，无构建、无外部依赖）。
 * 聚焦三项职责：
 * 1) 检测本机已安装与已登录的 CLI 智能体（支持强制重新检测）；
 * 2) 添加自定义 ACP 智能体或为未入 PATH 的本机 CLI 指定可执行路径；
 * 3) 按智能体切换模型来源：使用「Agent 自有配置」或「KenFutWork 模型」（供应商 + 模型选择）。
 */

(() => {
  const GLYPHS = {
    "first-party": "KF",
    "claude-code": "CC",
    codex: "CX",
    opencode: "OC",
    deepseek: "DS",
    "command-code": "CM",
    antigravity: "AG",
    pi: "π",
    grok: "GK",
    gemini: "GM",
    qwen: "QW",
    kimi: "KM",
    kiro: "KR",
    qoder: "QD",
    cline: "CL",
    copilot: "CP",
    devin: "DV",
    droid: "DR",
    hermes: "HM",
    "minimax-code": "MM",
    "mistral-vibe": "MV",
    "muse-code": "MS",
    omp: "OM",
    acp: "AC",
    generic: "AI",
  };

  const state = {
    onlyDetected: true,
    busy: false,
    showAddForm: false,
    expandedPathDriverId: null,
    /** 每个驱动在页面内的临时模型来源草稿，便于切换供应商后挑完模型再应用。 */
    drafts: {},
    providers: [],
    preferences: {},
    providerInstances: [],
    addDraft: {
      driverKey: "custom-acp",
      cliPath: "",
      argsText: "",
      authMode: "native",
      providerInstanceId: "",
      model: "",
    },
  };

  const els = {
    summary: document.getElementById("summary"),
    btnAdd: document.getElementById("btn-add"),
    btnFilter: document.getElementById("btn-filter"),
    btnRefresh: document.getElementById("btn-refresh"),
    addPanel: document.getElementById("add-panel"),
    content: document.getElementById("content"),
    note: document.getElementById("note"),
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

  function setNote(text, isError) {
    els.note.textContent = text || "";
    els.note.className = isError ? "note err" : "note";
    els.note.hidden = !text;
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
        `请求失败（HTTP ${res.status}）`;
      throw new Error(msg);
    }
    return data;
  }

  function driverKeyOf(provider) {
    return provider.providerId || provider.id;
  }

  function isDetectedOrConfigured(provider) {
    const key = driverKeyOf(provider);
    return (
      provider.id === "first-party" ||
      provider.available === true ||
      Boolean(provider.binaryPath) ||
      Boolean(state.preferences[key])
    );
  }

  function driverRank(p) {
    if (p.id === "first-party") return 0;
    if (p.available === true) return 1;
    if (p.binaryPath) return 2;
    if (state.preferences[driverKeyOf(p)]) return 3;
    return 4;
  }

  function chatModelsOf(instance) {
    if (!instance || !Array.isArray(instance.models)) return [];
    return instance.models.filter(
      (m) => m && m.capability === "chat" && m.enabled !== false,
    );
  }

  function activeHostInstances() {
    return state.providerInstances.filter(
      (inst) => inst && inst.enabled !== false,
    );
  }

  function firstHostSelection() {
    const instances = activeHostInstances();
    if (instances.length === 0) return { providerInstanceId: "", model: "" };
    const preferred =
      instances.find(
        (inst) => inst.hasCredential && chatModelsOf(inst).length > 0,
      ) ||
      instances.find((inst) => chatModelsOf(inst).length > 0) ||
      instances[0];
    const models = chatModelsOf(preferred);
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

  async function loadAll(forceRefresh) {
    state.busy = true;
    els.btnRefresh.disabled = true;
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
        ? results[0].providers
            .slice()
            .sort((a, b) => driverRank(a) - driverRank(b))
        : [];
      state.drafts = {};
      if (forceRefresh) {
        notifyHostAgentsChanged();
      }
      render();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err), true);
    } finally {
      state.busy = false;
      els.btnRefresh.disabled = false;
    }
  }

  async function saveDriverPreference(driverKey, nextPref, successText) {
    setNote("正在保存并重新检测…", false);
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
      setNote(successText || "已保存配置并完成检测。", false);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err), true);
    }
  }

  function buildHostSelectors(providerInstanceId, modelId, onChange) {
    const instances = activeHostInstances();
    if (instances.length === 0) {
      return el(
        "div",
        "sub",
        "尚未配置 KenFutWork 供应商，请先在「设置 → 供应商」中添加。",
      );
    }
    const box = el("div", "host-picker");
    const provSel = document.createElement("select");
    provSel.setAttribute("aria-label", "选择 KenFutWork 供应商");
    instances.forEach((inst) => {
      const opt = document.createElement("option");
      opt.value = inst.id;
      opt.textContent =
        (inst.name || inst.id) + (inst.hasCredential ? "" : "（未配密钥）");
      provSel.appendChild(opt);
    });
    const chosenInst =
      instances.find((inst) => inst.id === providerInstanceId) || instances[0];
    provSel.value = chosenInst.id;

    const modelSel = document.createElement("select");
    modelSel.setAttribute("aria-label", "选择 KenFutWork 模型");
    const models = chatModelsOf(chosenInst);
    if (models.length === 0) {
      const fallbackOpt = document.createElement("option");
      fallbackOpt.value = "";
      fallbackOpt.textContent = "该供应商暂无聊天模型";
      modelSel.appendChild(fallbackOpt);
      modelSel.value = "";
    } else {
      models.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.id;
        opt.textContent = m.name || m.id;
        modelSel.appendChild(opt);
      });
      const hasModel = models.some((m) => m.id === modelId);
      modelSel.value = hasModel ? modelId : models[0].id;
    }

    provSel.addEventListener("change", () => {
      const nextInst = instances.find((inst) => inst.id === provSel.value);
      const nextModels = chatModelsOf(nextInst);
      onChange(provSel.value, nextModels[0] ? nextModels[0].id : "");
    });
    modelSel.addEventListener("change", () => {
      onChange(provSel.value, modelSel.value);
    });

    box.appendChild(provSel);
    box.appendChild(modelSel);
    return {
      element: box,
      providerInstanceId: provSel.value,
      model: modelSel.value,
    };
  }

  function renderAddForm() {
    els.addPanel.hidden = !state.showAddForm;
    clear(els.addPanel);
    if (!state.showAddForm) return;

    const titleRow = el("div", "title-line");
    titleRow.appendChild(el("span", "title", "添加本机智能体"));
    titleRow.appendChild(
      el("span", "summary", "支持自定义 ACP 命令，或为本机 CLI 指定可执行路径"),
    );
    els.addPanel.appendChild(titleRow);

    const form = el("div", "cfg");
    form.style.borderTop = "0";
    form.style.paddingTop = "4px";

    // 1) 智能体类型
    const typeRow = el("div", "field");
    typeRow.appendChild(el("label", "", "智能体类型"));
    const typeSel = document.createElement("select");
    const configurableDrivers = state.providers.filter(
      (p) => p.id !== "first-party" && p.id !== "pi-rpc",
    );
    const orderedDrivers = configurableDrivers.slice().sort((a, b) => {
      if (driverKeyOf(a) === "custom-acp") return -1;
      if (driverKeyOf(b) === "custom-acp") return 1;
      return a.displayName.localeCompare(b.displayName);
    });
    orderedDrivers.forEach((p) => {
      const key = driverKeyOf(p);
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent =
        key === "custom-acp"
          ? "自定义 ACP 智能体（custom-acp）"
          : p.displayName + (p.binaryPath ? "（已检测到）" : "");
      typeSel.appendChild(opt);
    });
    if (
      !orderedDrivers.some(
        (p) => driverKeyOf(p) === state.addDraft.driverKey,
      ) &&
      orderedDrivers[0]
    ) {
      state.addDraft.driverKey = driverKeyOf(orderedDrivers[0]);
    }
    typeSel.value = state.addDraft.driverKey;
    typeSel.addEventListener("change", () => {
      const nextKey = typeSel.value;
      const existing = state.preferences[nextKey] || {};
      const fallbackHost = firstHostSelection();
      state.addDraft = {
        driverKey: nextKey,
        cliPath: existing.cliPath || "",
        argsText: Array.isArray(existing.args) ? existing.args.join(" ") : "",
        authMode: existing.authMode || "native",
        providerInstanceId:
          existing.providerInstanceId || fallbackHost.providerInstanceId,
        model: existing.model || fallbackHost.model,
      };
      renderAddForm();
    });
    typeRow.appendChild(typeSel);
    form.appendChild(typeRow);

    const selectedProvider = orderedDrivers.find(
      (p) => driverKeyOf(p) === state.addDraft.driverKey,
    );
    const supportsHost = Boolean(
      selectedProvider &&
        Array.isArray(selectedProvider.authModes) &&
        selectedProvider.authModes.indexOf("host-provider") >= 0,
    );
    if (!supportsHost && state.addDraft.authMode === "host-provider") {
      state.addDraft.authMode = "native";
    }

    // 2) 可执行文件路径
    const pathRow = el("div", "field");
    pathRow.appendChild(el("label", "", "命令或路径"));
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.placeholder =
      state.addDraft.driverKey === "custom-acp"
        ? "例如 C:\\tools\\my-agent.exe 或 PATH 命令名"
        : "留空自动探测，或填写自定义可执行文件路径";
    pathInput.value = state.addDraft.cliPath;
    pathInput.addEventListener("input", () => {
      state.addDraft.cliPath = pathInput.value;
    });
    pathRow.appendChild(pathInput);
    form.appendChild(pathRow);

    // 3) 自定义 ACP 启动参数
    if (state.addDraft.driverKey === "custom-acp") {
      const argsRow = el("div", "field");
      argsRow.appendChild(el("label", "", "启动参数"));
      const argsInput = document.createElement("input");
      argsInput.type = "text";
      argsInput.placeholder = "空格分隔，例如 --acp";
      argsInput.value = state.addDraft.argsText;
      argsInput.addEventListener("input", () => {
        state.addDraft.argsText = argsInput.value;
      });
      argsRow.appendChild(argsInput);
      form.appendChild(argsRow);
    }

    // 4) 模型来源选择
    const sourceRow = el("div", "field");
    sourceRow.appendChild(el("label", "", "模型来源"));
    const seg = el("div", "segmented");
    const nativeBtn = el(
      "button",
      `seg-btn${state.addDraft.authMode === "native" ? " active" : ""}`,
      "Agent 自有配置",
    );
    nativeBtn.type = "button";
    nativeBtn.addEventListener("click", () => {
      state.addDraft.authMode = "native";
      renderAddForm();
    });
    const hostBtn = el(
      "button",
      `seg-btn${state.addDraft.authMode === "host-provider" ? " active" : ""}`,
      "KenFutWork 模型",
    );
    hostBtn.type = "button";
    hostBtn.disabled = !supportsHost;
    hostBtn.addEventListener("click", () => {
      state.addDraft.authMode = "host-provider";
      if (!state.addDraft.providerInstanceId) {
        const def = firstHostSelection();
        state.addDraft.providerInstanceId = def.providerInstanceId;
        state.addDraft.model = def.model;
      }
      renderAddForm();
    });
    seg.appendChild(nativeBtn);
    seg.appendChild(hostBtn);
    sourceRow.appendChild(seg);
    form.appendChild(sourceRow);

    if (state.addDraft.authMode === "host-provider") {
      const hostSelector = buildHostSelectors(
        state.addDraft.providerInstanceId,
        state.addDraft.model,
        (nextProvId, nextModelId) => {
          state.addDraft.providerInstanceId = nextProvId;
          state.addDraft.model = nextModelId;
          renderAddForm();
        },
      );
      if (hostSelector?.element) {
        state.addDraft.providerInstanceId = hostSelector.providerInstanceId;
        state.addDraft.model = hostSelector.model;
        form.appendChild(hostSelector.element);
      } else if (hostSelector) {
        form.appendChild(hostSelector);
      }
    }

    const actionRow = el("div", "actions");
    const saveBtn = el("button", "btn primary", "保存并检测");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => {
      const cliPath = state.addDraft.cliPath.trim();
      if (state.addDraft.driverKey === "custom-acp" && !cliPath) {
        setNote("自定义 ACP 智能体需要填写可执行文件路径或命令名。", true);
        return;
      }
      const nextPref = { authMode: state.addDraft.authMode };
      if (cliPath) nextPref.cliPath = cliPath;
      if (state.addDraft.driverKey === "custom-acp") {
        const parsedArgs = parseArgsText(state.addDraft.argsText);
        if (parsedArgs.length > 0) nextPref.args = parsedArgs;
      }
      if (state.addDraft.authMode === "host-provider") {
        if (!state.addDraft.providerInstanceId) {
          setNote("请先选择 KenFutWork 供应商实例。", true);
          return;
        }
        nextPref.providerInstanceId = state.addDraft.providerInstanceId;
        if (state.addDraft.model) {
          nextPref.model = state.addDraft.model;
        }
      }
      state.showAddForm = false;
      void saveDriverPreference(
        state.addDraft.driverKey,
        nextPref,
        "已添加并刷新智能体检测状态。",
      );
    });
    const cancelBtn = el("button", "btn", "取消");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      state.showAddForm = false;
      renderAddForm();
    });
    actionRow.appendChild(saveBtn);
    actionRow.appendChild(cancelBtn);
    form.appendChild(actionRow);
    els.addPanel.appendChild(form);
  }

  function getCardDraft(driverKey, provider) {
    if (state.drafts[driverKey]) return state.drafts[driverKey];
    const pref = state.preferences[driverKey] || {};
    const def = firstHostSelection();
    return {
      authMode: pref.authMode || provider.authMode || "native",
      providerInstanceId: pref.providerInstanceId || def.providerInstanceId,
      model: pref.model || "",
    };
  }

  function renderAgentCard(provider) {
    const card = el("div", "card");
    const driverKey = driverKeyOf(provider);
    const pref = state.preferences[driverKey] || {};
    const top = el("div", "row");
    const glyph = GLYPHS[provider.iconKind || "generic"] || "AI";
    top.appendChild(el("span", "badge-icon", glyph));

    const meta = el("div", "meta");
    const titleLine = el("div", "title-line");
    titleLine.appendChild(el("span", "title", provider.displayName));
    if (provider.version) {
      titleLine.appendChild(el("span", "ver", `v${provider.version}`));
    }
    const pill =
      provider.available !== false
        ? el("span", "pill ok", "可用")
        : provider.binaryPath
          ? el("span", "pill warn", "待配置")
          : el("span", "pill off", "未安装");
    titleLine.appendChild(pill);
    meta.appendChild(titleLine);

    if (provider.id === "first-party") {
      meta.appendChild(
        el("div", "sub", "默认内置引擎，直接使用 KenFutWork 聊天模型。"),
      );
      top.appendChild(meta);
      card.appendChild(top);
      return card;
    }

    if (provider.binaryPath) {
      meta.appendChild(el("div", "sub", provider.binaryPath));
    }
    if (provider.available === false && provider.unavailableReason) {
      meta.appendChild(el("div", "sub", provider.unavailableReason));
    }
    top.appendChild(meta);

    const configurable =
      provider.id !== "pi-rpc" &&
      Array.isArray(provider.authModes) &&
      provider.authModes.length > 0;
    if (configurable) {
      const pathBtn = el(
        "button",
        "btn",
        state.expandedPathDriverId === driverKey ? "收起路径" : "路径与参数",
      );
      pathBtn.type = "button";
      pathBtn.addEventListener("click", () => {
        state.expandedPathDriverId =
          state.expandedPathDriverId === driverKey ? null : driverKey;
        render();
      });
      top.appendChild(pathBtn);
    }
    card.appendChild(top);

    // 模型来源切换区：直接控制使用「Agent 自有配置」还是「KenFutWork 模型」
    const showModelSwitch =
      configurable &&
      (provider.available === true ||
        Boolean(provider.binaryPath) ||
        Boolean(state.preferences[driverKey]) ||
        state.expandedPathDriverId === driverKey);
    if (showModelSwitch) {
      const draft = getCardDraft(driverKey, provider);
      const supportsHost = provider.authModes.indexOf("host-provider") >= 0;
      const modelBox = el("div", "model-box");
      const header = el("div", "model-header");
      header.appendChild(el("span", "model-label", "模型来源"));

      const seg = el("div", "segmented");
      const btnNative = el(
        "button",
        `seg-btn${draft.authMode === "native" ? " active" : ""}`,
        "Agent 自有配置",
      );
      btnNative.type = "button";
      btnNative.addEventListener("click", () => {
        if (
          (pref.authMode || provider.authMode || "native") === "native" &&
          !state.drafts[driverKey]
        ) {
          return;
        }
        const nextPref = { authMode: "native" };
        if (pref.cliPath) nextPref.cliPath = pref.cliPath;
        if (Array.isArray(pref.args) && pref.args.length > 0) {
          nextPref.args = pref.args;
        }
        delete state.drafts[driverKey];
        void saveDriverPreference(
          driverKey,
          nextPref,
          `${provider.displayName} 已切换为使用 Agent 自有配置。`,
        );
      });

      const btnHost = el(
        "button",
        `seg-btn${draft.authMode === "host-provider" ? " active" : ""}`,
        "KenFutWork 模型",
      );
      btnHost.type = "button";
      btnHost.disabled = !supportsHost;
      if (!supportsHost) {
        btnHost.title = "该智能体仅支持使用自身配置";
      }
      btnHost.addEventListener("click", () => {
        const def = firstHostSelection();
        state.drafts[driverKey] = {
          authMode: "host-provider",
          providerInstanceId: pref.providerInstanceId || def.providerInstanceId,
          model: pref.model || def.model,
        };
        render();
      });

      seg.appendChild(btnNative);
      seg.appendChild(btnHost);
      header.appendChild(seg);
      modelBox.appendChild(header);

      if (draft.authMode === "native") {
        const nativeSummary = pref.model
          ? `使用本机登录态，覆盖模型：${pref.model}`
          : "使用 Agent 自身的本机登录态与默认模型配置。";
        modelBox.appendChild(el("div", "sub", nativeSummary));
      } else {
        const hostSelector = buildHostSelectors(
          draft.providerInstanceId,
          draft.model,
          (nextProvId, nextModelId) => {
            state.drafts[driverKey] = {
              authMode: "host-provider",
              providerInstanceId: nextProvId,
              model: nextModelId,
            };
            render();
          },
        );
        if (hostSelector?.element) {
          const applyBtn = el("button", "btn primary", "应用");
          applyBtn.type = "button";
          applyBtn.addEventListener("click", () => {
            if (!hostSelector.providerInstanceId) {
              setNote("请先选择 KenFutWork 供应商实例。", true);
              return;
            }
            const nextPref = {
              authMode: "host-provider",
              providerInstanceId: hostSelector.providerInstanceId,
            };
            if (hostSelector.model) nextPref.model = hostSelector.model;
            if (pref.cliPath) nextPref.cliPath = pref.cliPath;
            if (Array.isArray(pref.args) && pref.args.length > 0) {
              nextPref.args = pref.args;
            }
            delete state.drafts[driverKey];
            void saveDriverPreference(
              driverKey,
              nextPref,
              `${provider.displayName} 已切换为使用 KenFutWork 模型。`,
            );
          });
          hostSelector.element.appendChild(applyBtn);
          modelBox.appendChild(hostSelector.element);
        } else if (hostSelector) {
          modelBox.appendChild(hostSelector);
        }
      }
      card.appendChild(modelBox);
    }

    // 可折叠的路径与高级参数区
    if (configurable && state.expandedPathDriverId === driverKey) {
      const cfg = el("div", "cfg");

      const pathRow = el("div", "field");
      pathRow.appendChild(el("label", "", "自定义路径"));
      const pathInput = document.createElement("input");
      pathInput.type = "text";
      pathInput.placeholder = "留空自动探测，或填写可执行文件路径";
      pathInput.value = pref.cliPath || "";
      pathRow.appendChild(pathInput);
      cfg.appendChild(pathRow);

      let argsInput = null;
      if (driverKey === "custom-acp") {
        const argsRow = el("div", "field");
        argsRow.appendChild(el("label", "", "启动参数"));
        argsInput = document.createElement("input");
        argsInput.type = "text";
        argsInput.placeholder = "空格分隔，例如 --acp";
        argsInput.value = Array.isArray(pref.args) ? pref.args.join(" ") : "";
        argsRow.appendChild(argsInput);
        cfg.appendChild(argsRow);
      }

      let nativeModelInput = null;
      if ((pref.authMode || provider.authMode || "native") === "native") {
        const modelRow = el("div", "field");
        modelRow.appendChild(el("label", "", "自有覆盖模型"));
        nativeModelInput = document.createElement("input");
        nativeModelInput.type = "text";
        nativeModelInput.placeholder = "留空使用 Agent 默认模型";
        nativeModelInput.value = pref.model || "";
        modelRow.appendChild(nativeModelInput);
        cfg.appendChild(modelRow);
      }

      const btnRow = el("div", "actions");
      const savePathBtn = el("button", "btn primary", "保存路径");
      savePathBtn.type = "button";
      savePathBtn.addEventListener("click", () => {
        const nextPref = {
          authMode: pref.authMode || provider.authMode || "native",
        };
        if (nextPref.authMode === "host-provider" && pref.providerInstanceId) {
          nextPref.providerInstanceId = pref.providerInstanceId;
          if (pref.model) nextPref.model = pref.model;
        }
        if (pathInput.value.trim()) {
          nextPref.cliPath = pathInput.value.trim();
        }
        if (argsInput) {
          const parsedArgs = parseArgsText(argsInput.value);
          if (parsedArgs.length > 0) nextPref.args = parsedArgs;
        }
        if (nativeModelInput?.value.trim()) {
          nextPref.model = nativeModelInput.value.trim();
        }
        void saveDriverPreference(
          driverKey,
          nextPref,
          `${provider.displayName} 路径配置已保存并重新检测。`,
        );
      });
      btnRow.appendChild(savePathBtn);

      if (state.preferences[driverKey]) {
        const resetBtn = el("button", "btn danger", "恢复默认");
        resetBtn.type = "button";
        resetBtn.addEventListener("click", () => {
          delete state.drafts[driverKey];
          void saveDriverPreference(
            driverKey,
            null,
            `${provider.displayName} 已恢复默认配置。`,
          );
        });
        btnRow.appendChild(resetBtn);
      }

      cfg.appendChild(btnRow);
      card.appendChild(cfg);
    }

    return card;
  }

  function render() {
    renderAddForm();
    clear(els.content);

    const readyCount = state.providers.filter(
      (p) => p.available !== false,
    ).length;
    const detectedList = state.providers.filter(isDetectedOrConfigured);
    const undetectedList = state.providers.filter(
      (p) => !isDetectedOrConfigured(p),
    );

    els.summary.textContent = `可用 ${readyCount} · 已检测 ${detectedList.length} / 共 ${state.providers.length}`;
    els.btnFilter.textContent = state.onlyDetected
      ? `显示全部（+${undetectedList.length}）`
      : "仅看已检测";

    if (detectedList.length === 0) {
      els.content.appendChild(
        el(
          "div",
          "card summary",
          "暂未检测到本机 CLI 智能体，可点击右上角「+ 添加智能体」手动指定路径。",
        ),
      );
    } else {
      detectedList.forEach((provider) => {
        els.content.appendChild(renderAgentCard(provider));
      });
    }

    if (!state.onlyDetected && undetectedList.length > 0) {
      els.content.appendChild(
        el(
          "div",
          "section-label",
          `未检测到（${undetectedList.length}，可展开指定自定义路径）`,
        ),
      );
      undetectedList.forEach((provider) => {
        els.content.appendChild(renderAgentCard(provider));
      });
    }
  }

  els.btnAdd.addEventListener("click", () => {
    state.showAddForm = !state.showAddForm;
    setNote("");
    renderAddForm();
  });
  els.btnFilter.addEventListener("click", () => {
    state.onlyDetected = !state.onlyDetected;
    render();
  });
  els.btnRefresh.addEventListener("click", () => {
    setNote("正在重新检测本机智能体…", false);
    void loadAll(true).then(() => {
      setNote("检测完成。", false);
    });
  });

  void loadAll(false);
})();
