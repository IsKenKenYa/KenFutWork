/**
 * 本机智能体与群聊管理面板（经典脚本，无构建、无外部依赖）。
 * 通过同源 Cookie 访问宿主 API：
 * - GET /api/instance/harness-providers
 * - GET / PATCH /api/instance/settings
 * - GET /api/provider-instances
 * - GET /api/conversations/agents
 * - POST /api/group-chats
 * - POST /api/group-chats/:id/stop
 * - DELETE /api/group-chats/:id
 */

(function () {
  var GLYPHS = {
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

  var state = {
    tab: "agents",
    onlyDetected: false,
    busy: false,
    expandedDriverId: null,
    providers: [],
    preferences: {},
    providerInstances: [],
    conversations: [],
    draftTitle: "",
    draftMembers: [],
    draftAdmin: "",
  };

  var els = {
    tabAgents: document.getElementById("tab-agents"),
    tabGroups: document.getElementById("tab-groups"),
    summary: document.getElementById("summary"),
    btnFilter: document.getElementById("btn-filter"),
    btnRefresh: document.getElementById("btn-refresh"),
    content: document.getElementById("content"),
    note: document.getElementById("note"),
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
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

  function notifyHostGroupChanged() {
    try {
      if (window.parent && window.parent !== window) {
        var targetOrigin = window.location.origin;
        if (document.referrer) {
          var parsed = new URL(document.referrer);
          if (
            parsed.hostname === "localhost" ||
            parsed.hostname === "127.0.0.1" ||
            parsed.hostname === "[::1]"
          ) {
            targetOrigin = parsed.origin;
          }
        }
        window.parent.postMessage(
          { type: "kenfutwork:group-chats-changed" },
          targetOrigin,
        );
      }
    } catch (_) {
      /* 跨域父窗口静默忽略 */
    }
  }

  async function apiJson(url, options) {
    var init = Object.assign({ credentials: "include" }, options || {});
    if (init.body && typeof init.body !== "string") {
      init.headers = Object.assign(
        { "content-type": "application/json" },
        init.headers || {},
      );
      init.body = JSON.stringify(init.body);
    }
    var res = await fetch(url, init);
    var data = await res.json().catch(function () {
      return null;
    });
    if (!res.ok) {
      var msg =
        (data && data.error && data.error.message) ||
        (data && data.message) ||
        "请求失败（HTTP " + res.status + "）";
      throw new Error(msg);
    }
    return data;
  }

  function driverRank(p) {
    if (p.id === "first-party") return 0;
    if (p.available === true) return 1;
    if (p.binaryPath) return 2;
    return 3;
  }

  async function loadAll() {
    state.busy = true;
    els.btnRefresh.disabled = true;
    setNote("");
    try {
      var results = await Promise.all([
        apiJson("/api/instance/harness-providers"),
        apiJson("/api/instance/settings").catch(function () {
          return { settings: {} };
        }),
        apiJson("/api/provider-instances").catch(function () {
          return { instances: [] };
        }),
        apiJson("/api/conversations/agents").catch(function () {
          return { conversations: [] };
        }),
      ]);
      state.providers = Array.isArray(results[0] && results[0].providers)
        ? results[0].providers.slice().sort(function (a, b) {
            return driverRank(a) - driverRank(b);
          })
        : [];
      state.preferences =
        (results[1] &&
          results[1].settings &&
          results[1].settings.cliDriverPreferences) ||
        {};
      state.providerInstances = Array.isArray(
        results[2] && results[2].instances,
      )
        ? results[2].instances
        : [];
      state.conversations = Array.isArray(
        results[3] && results[3].conversations,
      )
        ? results[3].conversations
        : [];
      render();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err), true);
    } finally {
      state.busy = false;
      els.btnRefresh.disabled = false;
    }
  }

  async function saveDriverPreference(driverKey, nextPref) {
    setNote("正在保存配置…", false);
    var merged = Object.assign({}, state.preferences);
    merged[driverKey] = nextPref;
    try {
      await apiJson("/api/instance/settings", {
        method: "PATCH",
        body: { cliDriverPreferences: merged },
      });
      setNote("配置已保存并刷新探测。", false);
      await loadAll();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err), true);
    }
  }

  function renderAgents() {
    var readyCount = state.providers.filter(function (p) {
      return p.available !== false;
    }).length;
    var detectedCount = state.providers.filter(function (p) {
      return p.id === "first-party" || Boolean(p.binaryPath) || p.available;
    }).length;
    els.summary.textContent =
      "可用 " +
      readyCount +
      " · 已检测 " +
      detectedCount +
      " · 共 " +
      state.providers.length;
    els.btnFilter.hidden = false;
    els.btnFilter.textContent = state.onlyDetected ? "显示全部" : "仅看已检测";

    var items = state.onlyDetected
      ? state.providers.filter(function (p) {
          return p.id === "first-party" || Boolean(p.binaryPath) || p.available;
        })
      : state.providers;

    if (items.length === 0) {
      els.content.appendChild(el("div", "card summary", "暂未检测到本机 CLI 智能体。"));
      return;
    }

    items.forEach(function (provider) {
      var card = el("div", "card");
      var top = el("div", "row");
      var glyph = GLYPHS[provider.iconKind || "generic"] || "AI";
      top.appendChild(el("span", "badge-icon", glyph));

      var meta = el("div", "meta");
      var titleLine = el("div", "title-line");
      titleLine.appendChild(el("span", "title", provider.displayName));
      if (provider.version) {
        titleLine.appendChild(el("span", "ver", "v" + provider.version));
      }
      var pill =
        provider.available !== false
          ? el("span", "pill ok", "可用")
          : provider.binaryPath
            ? el("span", "pill warn", "未登录")
            : el("span", "pill off", "未安装");
      titleLine.appendChild(pill);
      if (provider.authMode) {
        titleLine.appendChild(
          el(
            "span",
            "pill off",
            provider.authMode === "host-provider" ? "宿主供应商" : "原生登录",
          ),
        );
      }
      meta.appendChild(titleLine);

      if (provider.binaryPath) {
        meta.appendChild(el("div", "sub", provider.binaryPath));
      }
      if (provider.available === false && provider.unavailableReason) {
        meta.appendChild(el("div", "sub", provider.unavailableReason));
      }
      top.appendChild(meta);

      var driverKey = provider.providerId || provider.id;
      var configurable =
        provider.id !== "first-party" &&
        Array.isArray(provider.authModes) &&
        provider.authModes.length > 0;
      if (configurable) {
        var toggleBtn = el(
          "button",
          "btn",
          state.expandedDriverId === driverKey ? "收起" : "配置",
        );
        toggleBtn.type = "button";
        toggleBtn.addEventListener("click", function () {
          state.expandedDriverId =
            state.expandedDriverId === driverKey ? null : driverKey;
          render();
        });
        top.appendChild(toggleBtn);
      }
      card.appendChild(top);

      if (configurable && state.expandedDriverId === driverKey) {
        var pref = state.preferences[driverKey] || {};
        var cfg = el("div", "cfg");

        var authRow = el("div", "field");
        authRow.appendChild(el("label", "", "认证模式"));
        var authSel = document.createElement("select");
        provider.authModes.forEach(function (mode) {
          var opt = document.createElement("option");
          opt.value = mode;
          opt.textContent =
            mode === "host-provider" ? "宿主供应商注入" : "原生登录";
          authSel.appendChild(opt);
        });
        authSel.value = pref.authMode || provider.authMode || "native";
        authRow.appendChild(authSel);
        cfg.appendChild(authRow);

        var provRow = el("div", "field");
        provRow.appendChild(el("label", "", "供应商实例"));
        var provSel = document.createElement("select");
        var emptyOpt = document.createElement("option");
        emptyOpt.value = "";
        emptyOpt.textContent = "未指定";
        provSel.appendChild(emptyOpt);
        state.providerInstances.forEach(function (inst) {
          var opt = document.createElement("option");
          opt.value = inst.id;
          opt.textContent = inst.name || inst.id;
          provSel.appendChild(opt);
        });
        provSel.value = pref.providerInstanceId || "";
        provRow.appendChild(provSel);
        provRow.style.display = authSel.value === "host-provider" ? "" : "none";
        authSel.addEventListener("change", function () {
          provRow.style.display =
            authSel.value === "host-provider" ? "" : "none";
        });
        cfg.appendChild(provRow);

        var pathRow = el("div", "field");
        pathRow.appendChild(el("label", "", "自定义路径"));
        var pathInput = document.createElement("input");
        pathInput.type = "text";
        pathInput.placeholder = "留空自动探测";
        pathInput.value = pref.cliPath || "";
        pathRow.appendChild(pathInput);
        cfg.appendChild(pathRow);

        var modelRow = el("div", "field");
        modelRow.appendChild(el("label", "", "覆盖模型"));
        var modelInput = document.createElement("input");
        modelInput.type = "text";
        modelInput.placeholder = "留空沿用默认模型";
        modelInput.value = pref.model || "";
        modelRow.appendChild(modelInput);
        cfg.appendChild(modelRow);

        var btnRow = el("div", "actions");
        var saveBtn = el("button", "btn primary", "保存配置");
        saveBtn.type = "button";
        saveBtn.addEventListener("click", function () {
          var next = { authMode: authSel.value };
          if (authSel.value === "host-provider" && provSel.value.trim()) {
            next.providerInstanceId = provSel.value.trim();
          }
          if (pathInput.value.trim()) {
            next.cliPath = pathInput.value.trim();
          }
          if (modelInput.value.trim()) {
            next.model = modelInput.value.trim();
          }
          void saveDriverPreference(driverKey, next);
        });
        btnRow.appendChild(saveBtn);
        cfg.appendChild(btnRow);
        card.appendChild(cfg);
      }

      els.content.appendChild(card);
    });
  }

  function renderGroups() {
    var groups = state.conversations.filter(function (c) {
      return c.conversationKind === "group";
    });
    var selectable = state.providers.filter(function (p) {
      return p.available !== false;
    });
    els.summary.textContent =
      "群聊 " + groups.length + " · 可选智能体 " + selectable.length;
    els.btnFilter.hidden = true;

    // 1) 新建群聊卡片
    var formCard = el("div", "card");
    formCard.appendChild(el("div", "title", "新建群聊"));
    var form = el("div", "cfg");
    form.style.borderTop = "0";
    form.style.paddingTop = "0";

    var titleRow = el("div", "field");
    titleRow.appendChild(el("label", "", "群聊名称"));
    var titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.placeholder = "输入群聊名称";
    titleInput.value = state.draftTitle;
    titleInput.addEventListener("input", function () {
      state.draftTitle = titleInput.value;
    });
    titleRow.appendChild(titleInput);
    form.appendChild(titleRow);

    var pickBox = el("div", "member-pick");
    selectable.forEach(function (agent) {
      var ref = agent.agentRef || agent.id;
      var checked = state.draftMembers.indexOf(ref) >= 0;
      var row = el("div", "member-row");
      var label = document.createElement("label");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = checked;
      cb.addEventListener("change", function () {
        if (cb.checked) {
          if (state.draftMembers.indexOf(ref) < 0) state.draftMembers.push(ref);
        } else {
          state.draftMembers = state.draftMembers.filter(function (x) {
            return x !== ref;
          });
        }
        if (state.draftMembers.indexOf(state.draftAdmin) < 0) {
          state.draftAdmin = state.draftMembers[0] || "";
        }
        render();
      });
      label.appendChild(cb);
      label.appendChild(el("span", "", agent.displayName));
      row.appendChild(label);
      if (checked) {
        var adminBtn = el(
          "button",
          state.draftAdmin === ref ? "btn primary" : "btn",
          state.draftAdmin === ref ? "管理员" : "设为管理员",
        );
        adminBtn.type = "button";
        adminBtn.addEventListener("click", function () {
          state.draftAdmin = ref;
          render();
        });
        row.appendChild(adminBtn);
      }
      pickBox.appendChild(row);
    });
    form.appendChild(pickBox);

    var createBtn = el("button", "btn primary", "创建群聊");
    createBtn.type = "button";
    createBtn.disabled = selectable.length < 2;
    createBtn.addEventListener("click", async function () {
      var name = state.draftTitle.trim();
      if (!name) {
        setNote("请输入群聊名称。", true);
        return;
      }
      if (state.draftMembers.length < 2) {
        setNote("至少选择两位智能体成员。", true);
        return;
      }
      var adminRef =
        state.draftMembers.indexOf(state.draftAdmin) >= 0
          ? state.draftAdmin
          : state.draftMembers[0];
      var members = state.draftMembers.map(function (ref) {
        var info = selectable.find(function (a) {
          return (a.agentRef || a.id) === ref;
        });
        return {
          agentRef: ref,
          displayName: (info && info.displayName) || ref,
          iconKind: (info && info.iconKind) || "generic",
          role: ref === adminRef ? "admin" : "member",
        };
      });
      try {
        await apiJson("/api/group-chats", {
          method: "POST",
          body: {
            title: name,
            members: members,
            adminAgentRef: adminRef,
          },
        });
        state.draftTitle = "";
        state.draftMembers = [];
        state.draftAdmin = "";
        setNote("群聊已创建，可在左侧「群聊」分组直接打开。", false);
        notifyHostGroupChanged();
        await loadAll();
      } catch (err) {
        setNote(err instanceof Error ? err.message : String(err), true);
      }
    });
    var submitBar = el("div", "actions");
    submitBar.appendChild(createBtn);
    form.appendChild(submitBar);
    formCard.appendChild(form);
    els.content.appendChild(formCard);

    // 2) 已有群聊列表
    if (groups.length === 0) {
      els.content.appendChild(el("div", "card summary", "暂无群聊。"));
      return;
    }

    groups.forEach(function (group) {
      var card = el("div", "card");
      var row = el("div", "row");
      var meta = el("div", "meta");
      meta.appendChild(el("div", "title", group.title));
      var chips = el("div", "chips");
      (group.groupMembers || []).forEach(function (m) {
        chips.appendChild(
          el(
            "span",
            "chip",
            m.displayName + (m.role === "admin" ? " · 管理员" : ""),
          ),
        );
      });
      meta.appendChild(chips);
      row.appendChild(meta);

      var stopBtn = el("button", "btn", "停止运行");
      stopBtn.type = "button";
      stopBtn.addEventListener("click", async function () {
        try {
          await apiJson(
            "/api/group-chats/" + encodeURIComponent(group.id) + "/stop",
            { method: "POST" },
          );
          setNote("已停止群聊在途运行。", false);
        } catch (err) {
          setNote(err instanceof Error ? err.message : String(err), true);
        }
      });
      row.appendChild(stopBtn);

      var delBtn = el("button", "btn danger", "删除");
      delBtn.type = "button";
      delBtn.addEventListener("click", async function () {
        try {
          await apiJson(
            "/api/group-chats/" + encodeURIComponent(group.id),
            { method: "DELETE" },
          );
          setNote("已删除群聊。", false);
          notifyHostGroupChanged();
          await loadAll();
        } catch (err) {
          setNote(err instanceof Error ? err.message : String(err), true);
        }
      });
      row.appendChild(delBtn);
      card.appendChild(row);
      els.content.appendChild(card);
    });
  }

  function render() {
    els.tabAgents.classList.toggle("active", state.tab === "agents");
    els.tabGroups.classList.toggle("active", state.tab === "groups");
    clear(els.content);
    if (state.tab === "agents") {
      renderAgents();
    } else {
      renderGroups();
    }
  }

  els.tabAgents.addEventListener("click", function () {
    state.tab = "agents";
    setNote("");
    render();
  });
  els.tabGroups.addEventListener("click", function () {
    state.tab = "groups";
    setNote("");
    render();
  });
  els.btnFilter.addEventListener("click", function () {
    state.onlyDetected = !state.onlyDetected;
    render();
  });
  els.btnRefresh.addEventListener("click", function () {
    void loadAll();
  });

  void loadAll();
})();
