/**
 * 智能体团队侧边栏配置面板（经典脚本，无构建、无外部依赖）。
 * 聚焦智能体与模型供应商配置（群聊入口独立放在左侧「群聊」分区）：
 * 1) 完整展示全部本机 CLI 智能体与云端 API 供应商，采用紧凑手风琴列表与真实品牌 SVG 图标；
 * 2) 支持按智能体直接切换「Agent 自有配置」或「KenFutWork 模型」（供应商实例 + 聊天模型）；
 * 3) 支持添加自定义 ACP 智能体、配置可执行文件路径/参数，以及直接添加/更新云端 API 供应商；
 * 4) 底部支持一键强制重新检测（?refresh=1），并实时同步工作台输入框第三列与群聊候选。
 */

(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";

  /** 全部智能体与云端 API 供应商的品牌矢量路径表（viewBox="0 0 24 24"）。 */
  const BRAND_SVGS = {
    "first-party":
      '<path d="M12 2.5L14.7 9.3L21.5 12L14.7 14.7L12 21.5L9.3 14.7L2.5 12L9.3 9.3L12 2.5Z" fill="currentColor"/>',
    "claude-code":
      '<g stroke="#D97757" stroke-width="2.1" stroke-linecap="round"><path d="M12 3V8.2"/><path d="M12 15.8V21"/><path d="M3 12H8.2"/><path d="M15.8 12H21"/><path d="M5.6 5.6L9.3 9.3"/><path d="M14.7 14.7L18.4 18.4"/><path d="M18.4 5.6L14.7 9.3"/><path d="M9.3 14.7L5.6 18.4"/></g>',
    codex:
      '<g stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" fill="none"><path d="M12 3.2a3.8 3.8 0 0 1 3.3 1.9l2.4 4.2a3.8 3.8 0 0 1 0 3.8l-2.4 4.2a3.8 3.8 0 0 1-6.6 0l-2.4-4.2a3.8 3.8 0 0 1 0-3.8l2.4-4.2A3.8 3.8 0 0 1 12 3.2Z"/><path d="M12 3.2v6.1l5.3 3.1"/><path d="M18.3 8.8l-5.3 3.1v6.2"/><path d="M12 20.8v-6.1l-5.3-3.1"/><path d="M5.7 15.2l5.3-3.1V5.9"/></g>',
    opencode:
      '<path d="M4.5 2.5H19.5V21.5H4.5V2.5ZM8.3 6.3V17.7H15.7V6.3H8.3Z" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd"/><rect x="8.3" y="10.2" width="7.4" height="7.5" fill="currentColor" opacity="0.32"/>',
    deepseek:
      '<path d="M4.2 13.8C4.2 8.9 7.8 5.4 12.6 5.4C15.9 5.4 18.6 7.1 19.8 9.8C20.5 9.4 21.4 9.5 21.8 10.1C21.1 11.4 20.3 12.2 19.6 12.6C19.2 16.4 16 19.1 11.7 19.1C7.4 19.1 4.2 16.9 4.2 13.8Z" fill="#4D6BFE"/><path d="M6.4 9.2C5.2 8.2 4.1 8.3 3.2 9.1C4.3 9.7 5.1 10.6 5.6 11.7" stroke="#4D6BFE" stroke-width="1.8" stroke-linecap="round" fill="none"/><circle cx="15.2" cy="11.4" r="1.25" fill="#FFFFFF"/>',
    "command-code":
      '<rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#18181B"/><path d="M9.6 9.6V8a1.6 1.6 0 1 0-1.6 1.6h8a1.6 1.6 0 1 0-1.6-1.6v8a1.6 1.6 0 1 0 1.6-1.6H8A1.6 1.6 0 1 0 9.6 16V9.6Z" stroke="#FFFFFF" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
    antigravity:
      '<path d="M5.2 19.2C7.4 13.8 9.5 6.4 12 4.2C14.5 6.4 16.6 13.8 18.8 19.2C16.9 18.6 14.9 15.1 12 15.1C9.1 15.1 7.1 18.6 5.2 19.2Z" fill="currentColor"/>',
    gemini:
      '<path d="M12 2.5C12.9 7.8 16.2 11.1 21.5 12C16.2 12.9 12.9 16.2 12 21.5C11.1 16.2 7.8 12.9 2.5 12C7.8 11.1 11.1 7.8 12 2.5Z" fill="#4F7DF3"/>',
    grok: '<circle cx="11.6" cy="12.4" r="6.8" stroke="currentColor" stroke-width="2" fill="none"/><path d="M5.4 18.8L18.8 4.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>',
    kimi: '<path d="M6.5 5.5V18.5M6.5 12.4L14.2 5.5M10.4 9.1L15.6 18.5" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="17.8" cy="6.2" r="2.2" fill="#007AFF"/>',
    kiro: '<path d="M12 3.5C7.9 3.5 5 6.6 5 10.7V19.2C5 20 5.9 20.4 6.5 19.9L8.9 18L11.4 19.9C11.8 20.2 12.2 20.2 12.6 19.9L15.1 18L17.5 19.9C18.1 20.4 19 20 19 19.2V10.7C19 6.6 16.1 3.5 12 3.5Z" fill="#8B5CF6"/><ellipse cx="9.6" cy="11.2" rx="1.15" ry="1.65" fill="#FFFFFF"/><ellipse cx="14.4" cy="11.2" rx="1.15" ry="1.65" fill="#FFFFFF"/>',
    copilot:
      '<path d="M4.2 12.6C4.2 8.2 7.4 5.5 12 5.5C16.6 5.5 19.8 8.2 19.8 12.6V14.4C19.8 16.9 17.8 18.5 15.2 18.5H8.8C6.2 18.5 4.2 16.9 4.2 14.4V12.6Z" stroke="currentColor" stroke-width="1.8" fill="none"/><path d="M7.8 12.5H10.5M13.5 12.5H16.2" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/><path d="M2.5 12.5H4.2M19.8 12.5H21.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    devin:
      '<circle cx="8.2" cy="7.5" r="3" fill="currentColor"/><circle cx="15.8" cy="12" r="3" fill="currentColor"/><circle cx="8.2" cy="16.5" r="3" fill="currentColor"/><path d="M10.4 9L13.5 10.8M13.5 13.2L10.4 15" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
    droid:
      '<circle cx="12" cy="12" r="2.2" fill="currentColor"/><g stroke="currentColor" stroke-width="1.85" stroke-linecap="round"><path d="M12 4.2V7.4"/><path d="M12 16.6V19.8"/><path d="M5.2 8.1L8 9.7"/><path d="M16 14.3L18.8 15.9"/><path d="M18.8 8.1L16 9.7"/><path d="M8 14.3L5.2 15.9"/></g>',
    "mistral-vibe":
      '<rect x="3" y="4.5" width="3.6" height="3.6" fill="#F97316"/><rect x="17.4" y="4.5" width="3.6" height="3.6" fill="#F97316"/><rect x="3" y="8.1" width="7.2" height="3.6" fill="#FB923C"/><rect x="13.8" y="8.1" width="7.2" height="3.6" fill="#FB923C"/><rect x="3" y="11.7" width="18" height="3.6" fill="#EA580C"/><rect x="3" y="15.3" width="3.6" height="4.2" fill="#C2410C"/><rect x="10.2" y="15.3" width="3.6" height="4.2" fill="#C2410C"/><rect x="17.4" y="15.3" width="3.6" height="4.2" fill="#C2410C"/>',
    "muse-code":
      '<path d="M4.2 14.8C4.2 10.6 6.2 7.5 8.6 7.5C10.5 7.5 11.4 9.5 12 11.2C12.6 9.5 13.5 7.5 15.4 7.5C17.8 7.5 19.8 10.6 19.8 14.8C19.8 16.7 18.6 17.8 17.1 17.8C15.1 17.8 13.8 15.2 12 12.2C10.2 15.2 8.9 17.8 6.9 17.8C5.4 17.8 4.2 16.7 4.2 14.8Z" stroke="#0081FB" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
    qwen: '<path d="M12 3.2L19.4 7.5V16.1L12 20.4L4.6 16.1V7.5L12 3.2Z" stroke="#6366F1" stroke-width="2" stroke-linejoin="round" fill="none"/><path d="M12 7.2L16.2 9.6V14.4L12 16.8L7.8 14.4V9.6L12 7.2Z" fill="#818CF8"/>',
    "minimax-code":
      '<path d="M4.5 17.5V7.5L9.5 13.5L14.5 7.5V17.5" stroke="#E11D48" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M16.8 11.2C18.5 11.2 19.8 12.5 19.8 14.2C19.8 16 18.5 17.3 16.8 17.3" stroke="#FB7185" stroke-width="2" stroke-linecap="round" fill="none"/>',
    qoder:
      '<circle cx="11.5" cy="11.5" r="6.2" stroke="currentColor" stroke-width="2.1" fill="none"/><path d="M14.8 14.8L19.2 19.2" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>',
    hermes:
      '<path d="M7 13.5C7 9.5 9.2 6.8 12.6 6.8C15.8 6.8 18 9.2 18 12.8V16.8C18 17.6 17.3 18.2 16.5 18.2H8.5C7.7 18.2 7 17.6 7 16.8V13.5Z" fill="currentColor"/><path d="M4 9.5L8.2 8.2M4.5 12.2L7.5 11.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="14.5" cy="12" r="1.15" fill="#FFFFFF"/>',
    cline:
      '<path d="M16.8 8.2A6.5 6.5 0 1 0 16.8 15.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" fill="none"/><circle cx="16.8" cy="12" r="1.4" fill="currentColor"/>',
    pi: '<path d="M4.5 6.5H19.5M8.8 6.5V17.5M15.2 6.5V15.5C15.2 16.9 16.1 17.5 17.4 17.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
    omp: '<circle cx="12" cy="12" r="6.6" stroke="currentColor" stroke-width="2.1" fill="none"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/>',
    acp: '<path d="M9 6V10M15 6V10M7.5 10H16.5V12.5C16.5 15 14.5 17 12 17C9.5 17 7.5 15 7.5 12.5V10ZM12 17V20" stroke="#0284C7" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
    openrouter:
      '<path d="M15.6 5.5A3.9 3.9 0 0 1 15.6 13.3L19.4 17.2C19.9 17.7 19.5 18.5 18.8 18.5H8.8A6.5 6.5 0 1 1 8.8 5.5H15.6ZM8.8 8.1A3.9 3.9 0 1 0 8.8 15.9A3.9 3.9 0 1 0 8.8 8.1Z" fill="#7624F4"/>',
    greenference:
      '<circle cx="12" cy="5.8" r="2.4" fill="#0D9488"/><circle cx="6.2" cy="17.2" r="2.4" fill="#0D9488"/><circle cx="17.8" cy="17.2" r="2.4" fill="#0D9488"/><path d="M12 8.2L7.5 15.2M12 8.2L16.5 15.2M8.6 17.2H15.4" stroke="#0D9488" stroke-width="1.7"/>',
    cerebras:
      '<path d="M17.2 7.8A6.8 6.8 0 1 0 17.2 16.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" fill="none"/><path d="M14.8 10A3.6 3.6 0 1 0 14.8 14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/>',
    groq: '<path d="M17.5 9.2A6.5 6.5 0 1 0 18.4 13.2H12.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none"/>',
    "openai-compat":
      '<circle cx="12" cy="12" r="6.8" stroke="currentColor" stroke-width="1.9" fill="none"/><path d="M8.5 12H15.5M12 8.5V15.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
    generic:
      '<rect x="4.5" y="6" width="15" height="12" rx="3.5" stroke="currentColor" stroke-width="1.8" fill="none"/><circle cx="9.5" cy="12" r="1.2" fill="currentColor"/><circle cx="14.5" cy="12" r="1.2" fill="currentColor"/>',
  };

  /** 云端 API 供应商预设（对应 KenFutWork BYOK /api/provider-instances，保存后可直接作为任意智能体的 KenFutWork 模型来源）。 */
  const CLOUD_API_PRESETS = [
    {
      id: "api-openai",
      name: "OpenAI",
      iconKind: "codex",
      protocol: "openai-compatible",
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4.1",
      matchHosts: ["api.openai.com"],
    },
    {
      id: "api-claude",
      name: "Claude（API 密钥）",
      iconKind: "claude-code",
      protocol: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      defaultModel: "claude-sonnet-4-5",
      matchHosts: ["api.anthropic.com"],
    },
    {
      id: "api-openrouter",
      name: "OpenRouter",
      iconKind: "openrouter",
      protocol: "openai-compatible",
      baseUrl: "https://openrouter.ai/api/v1",
      defaultModel: "anthropic/claude-sonnet-4",
      matchHosts: ["openrouter.ai"],
    },
    {
      id: "api-deepseek",
      name: "DeepSeek (API)",
      iconKind: "deepseek",
      protocol: "openai-compatible",
      baseUrl: "https://api.deepseek.com/v1",
      defaultModel: "deepseek-chat",
      matchHosts: ["api.deepseek.com"],
    },
    {
      id: "api-mistral",
      name: "Mistral (API)",
      iconKind: "mistral-vibe",
      protocol: "openai-compatible",
      baseUrl: "https://api.mistral.ai/v1",
      defaultModel: "mistral-large-latest",
      matchHosts: ["api.mistral.ai"],
    },
    {
      id: "api-minimax",
      name: "MiniMax (API)",
      iconKind: "minimax-code",
      protocol: "openai-compatible",
      baseUrl: "https://api.minimax.chat/v1",
      defaultModel: "MiniMax-M1",
      matchHosts: ["api.minimax.chat", "api.minimaxi.com"],
    },
    {
      id: "api-groq",
      name: "Groq (API)",
      iconKind: "groq",
      protocol: "openai-compatible",
      baseUrl: "https://api.groq.com/openai/v1",
      defaultModel: "llama-3.3-70b-versatile",
      matchHosts: ["api.groq.com"],
    },
    {
      id: "api-cerebras",
      name: "Cerebras (API)",
      iconKind: "cerebras",
      protocol: "openai-compatible",
      baseUrl: "https://api.cerebras.ai/v1",
      defaultModel: "llama-3.3-70b",
      matchHosts: ["api.cerebras.ai"],
    },
    {
      id: "api-greenference",
      name: "Greenference (API)",
      iconKind: "greenference",
      protocol: "openai-compatible",
      baseUrl: "https://api.greenference.ai/v1",
      defaultModel: "gpt-4o",
      matchHosts: ["greenference"],
    },
    {
      id: "api-meta-muse",
      name: "Meta Muse (API)",
      iconKind: "muse-code",
      protocol: "openai-compatible",
      baseUrl: "https://api.llama.com/compat/v1",
      defaultModel: "Llama-4-Maverick-17B-128E-Instruct-FP8",
      matchHosts: ["api.llama.com"],
    },
    {
      id: "api-openai-compat",
      name: "其他（OpenAI 兼容）",
      iconKind: "openai-compat",
      protocol: "openai-compatible",
      baseUrl: "",
      defaultModel: "",
      matchHosts: [],
    },
  ];

  const state = {
    query: "",
    busy: false,
    showAddForm: false,
    expandedKey: null,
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
    searchInput: document.getElementById("search-input"),
    btnAdd: document.getElementById("btn-add"),
    btnRefresh: document.getElementById("btn-refresh"),
    addPanel: document.getElementById("add-panel"),
    content: document.getElementById("content"),
    summary: document.getElementById("summary"),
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

  function createBrandIcon(iconKind) {
    const slot = el("span", "brand-slot");
    slot.setAttribute("aria-hidden", "true");
    const inner = BRAND_SVGS[iconKind] || BRAND_SVGS.generic;
    const parser = new DOMParser();
    const doc = parser.parseFromString(
      `<svg xmlns="${SVG_NS}" viewBox="0 0 24 24">${inner}</svg>`,
      "image/svg+xml",
    );
    const svg = doc.documentElement;
    if (svg && svg.nodeName.toLowerCase() === "svg") {
      slot.appendChild(document.importNode(svg, true));
    }
    return slot;
  }

  function createChevronIcon() {
    const parser = new DOMParser();
    const doc = parser.parseFromString(
      `<svg xmlns="${SVG_NS}" class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
      "image/svg+xml",
    );
    return document.importNode(doc.documentElement, true);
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

  function findMatchingInstanceForPreset(preset) {
    const instances = state.providerInstances;
    const byName = instances.find(
      (inst) =>
        inst.name &&
        inst.name.trim().toLowerCase() === preset.name.trim().toLowerCase(),
    );
    if (byName) return byName;
    if (preset.matchHosts.length === 0) return null;
    return (
      instances.find((inst) => {
        const url = String(inst.baseUrl || "").toLowerCase();
        return preset.matchHosts.some((host) => url.includes(host));
      }) || null
    );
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
        ? results[0].providers.slice()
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
    setNote("正在保存并刷新检测…", false);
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
      setNote(successText || "配置已保存并完成检测。", false);
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function saveCloudApiProvider(preset, existing, formValues) {
    const name = formValues.name.trim() || preset.name;
    const baseUrl = formValues.baseUrl.trim();
    const apiKey = formValues.apiKey.trim();
    const modelId = formValues.modelId.trim();
    if (!modelId) {
      setNote("请填写至少一个聊天模型 ID。", true);
      return;
    }
    if (!existing && !apiKey) {
      setNote("首次添加供应商需要填写 API 密钥。", true);
      return;
    }
    setNote(`正在保存 ${name}…`, false);
    try {
      if (existing) {
        const existingModels = Array.isArray(existing.models)
          ? existing.models.slice()
          : [];
        const hasModel = existingModels.some((m) => m.id === modelId);
        if (!hasModel) {
          existingModels.unshift({
            id: modelId,
            name: modelId,
            capability: "chat",
            enabled: true,
          });
        }
        const patchBody = {
          name,
          models: existingModels,
          enabled: true,
        };
        if (baseUrl) patchBody.baseUrl = baseUrl;
        if (apiKey) patchBody.apiKey = apiKey;
        await apiJson(
          `/api/provider-instances/${encodeURIComponent(existing.id)}`,
          {
            method: "PATCH",
            body: patchBody,
          },
        );
      } else {
        const createBody = {
          name,
          protocol: preset.protocol,
          apiKey,
          models: [
            {
              id: modelId,
              name: modelId,
              capability: "chat",
              enabled: true,
            },
          ],
          enabled: true,
        };
        if (baseUrl) createBody.baseUrl = baseUrl;
        await apiJson("/api/provider-instances", {
          method: "POST",
          body: createBody,
        });
      }
      await loadAll(true);
      setNote(
        `${name} 已保存，可在上方智能体切换「KenFutWork 模型」时直接选用。`,
        false,
      );
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err), true);
    }
  }

  function buildHostSelectors(providerInstanceId, modelId, onChange) {
    const instances = activeHostInstances();
    if (instances.length === 0) {
      return el(
        "div",
        "meta-line",
        "尚未配置 KenFutWork 供应商，可在下方「云端 API 供应商」直接添加。",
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

  function renderAddDrawer() {
    els.addPanel.hidden = !state.showAddForm;
    clear(els.addPanel);
    if (!state.showAddForm) return;

    const head = el("div", "drawer-head");
    head.appendChild(
      el("span", "drawer-title", "添加自定义智能体 / 指定 CLI 路径"),
    );
    const closeBtn = el("button", "btn ghost", "收起");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      state.showAddForm = false;
      renderAddDrawer();
    });
    head.appendChild(closeBtn);
    els.addPanel.appendChild(head);

    const grid = el("div");
    grid.style.display = "grid";
    grid.style.gap = "8px";

    const configurableDrivers = state.providers
      .filter((p) => p.id !== "first-party" && p.id !== "pi-rpc")
      .slice()
      .sort((a, b) => {
        if (driverKeyOf(a) === "custom-acp") return -1;
        if (driverKeyOf(b) === "custom-acp") return 1;
        return a.displayName.localeCompare(b.displayName);
      });

    const typeRow = el("div", "field");
    typeRow.appendChild(el("label", "", "智能体类型"));
    const typeSel = document.createElement("select");
    configurableDrivers.forEach((p) => {
      const key = driverKeyOf(p);
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent =
        key === "custom-acp"
          ? "自定义 ACP（custom-acp）"
          : p.displayName + (p.binaryPath ? "（已检测到）" : "");
      typeSel.appendChild(opt);
    });
    if (
      !configurableDrivers.some(
        (p) => driverKeyOf(p) === state.addDraft.driverKey,
      ) &&
      configurableDrivers[0]
    ) {
      state.addDraft.driverKey = driverKeyOf(configurableDrivers[0]);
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
      renderAddDrawer();
    });
    typeRow.appendChild(typeSel);
    grid.appendChild(typeRow);

    const selectedProvider = configurableDrivers.find(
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

    const pathRow = el("div", "field");
    pathRow.appendChild(el("label", "", "命令或路径"));
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.placeholder =
      state.addDraft.driverKey === "custom-acp"
        ? "例如 C:\\tools\\agent.exe 或 PATH 命令名"
        : "留空自动探测，或填写可执行文件路径";
    pathInput.value = state.addDraft.cliPath;
    pathInput.addEventListener("input", () => {
      state.addDraft.cliPath = pathInput.value;
    });
    pathRow.appendChild(pathInput);
    grid.appendChild(pathRow);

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
      grid.appendChild(argsRow);
    }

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
      renderAddDrawer();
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
      renderAddDrawer();
    });
    seg.appendChild(nativeBtn);
    seg.appendChild(hostBtn);
    sourceRow.appendChild(seg);
    grid.appendChild(sourceRow);

    if (state.addDraft.authMode === "host-provider") {
      const hostSelector = buildHostSelectors(
        state.addDraft.providerInstanceId,
        state.addDraft.model,
        (nextProvId, nextModelId) => {
          state.addDraft.providerInstanceId = nextProvId;
          state.addDraft.model = nextModelId;
          renderAddDrawer();
        },
      );
      if (hostSelector?.element) {
        state.addDraft.providerInstanceId = hostSelector.providerInstanceId;
        state.addDraft.model = hostSelector.model;
        grid.appendChild(hostSelector.element);
      } else if (hostSelector) {
        grid.appendChild(hostSelector);
      }
    }

    const actions = el("div", "actions");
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
        if (state.addDraft.model) nextPref.model = state.addDraft.model;
      }
      state.showAddForm = false;
      void saveDriverPreference(
        state.addDraft.driverKey,
        nextPref,
        "已添加智能体并完成检测。",
      );
    });
    actions.appendChild(saveBtn);
    grid.appendChild(actions);
    els.addPanel.appendChild(grid);
  }

  function getDriverDraft(driverKey, provider) {
    if (state.drafts[driverKey]) return state.drafts[driverKey];
    const pref = state.preferences[driverKey] || {};
    const def = firstHostSelection();
    return {
      authMode: pref.authMode || provider.authMode || "native",
      providerInstanceId: pref.providerInstanceId || def.providerInstanceId,
      model: pref.model || "",
    };
  }

  function renderCliAccordionItem(provider) {
    const driverKey = driverKeyOf(provider);
    const itemKey = `cli:${driverKey}`;
    const isOpen = state.expandedKey === itemKey;
    const pref = state.preferences[driverKey] || {};
    const item = el("div", isOpen ? "item open" : "item");

    const row = el("button", "item-row");
    row.type = "button";
    row.setAttribute("aria-expanded", String(isOpen));
    row.appendChild(createBrandIcon(provider.iconKind || "generic"));

    const main = el("div", "item-main");
    main.appendChild(el("span", "item-name", provider.displayName));
    if (provider.version) {
      main.appendChild(el("span", "ver", `v${provider.version}`));
    }
    if (
      provider.id !== "first-party" &&
      provider.authMode === "host-provider"
    ) {
      main.appendChild(el("span", "tag", "KenFutWork"));
    }
    row.appendChild(main);

    if (provider.available !== false) {
      const dot = el("span", "dot ok");
      dot.title = "可用";
      row.appendChild(dot);
    } else if (provider.binaryPath || state.preferences[driverKey]) {
      const dot = el("span", "dot warn");
      dot.title = "待配置";
      row.appendChild(dot);
    }
    row.appendChild(createChevronIcon());
    row.addEventListener("click", () => {
      state.expandedKey = isOpen ? null : itemKey;
      render();
    });
    item.appendChild(row);

    if (!isOpen) return item;

    const body = el("div", "item-body");

    if (provider.id === "first-party") {
      body.appendChild(
        el(
          "div",
          "meta-line",
          "KenFutWork 内置智能体引擎，直接使用当前工作台选定的聊天模型与全部工具。",
        ),
      );
      item.appendChild(body);
      return item;
    }

    if (provider.binaryPath) {
      body.appendChild(
        el("div", "meta-line", `已检测到路径：${provider.binaryPath}`),
      );
    }
    if (provider.available === false && provider.unavailableReason) {
      body.appendChild(el("div", "meta-line", provider.unavailableReason));
    }

    const configurable =
      provider.id !== "pi-rpc" &&
      Array.isArray(provider.authModes) &&
      provider.authModes.length > 0;
    if (!configurable) {
      body.appendChild(
        el("div", "meta-line", "该驱动直接复用宿主运行时工具桥与默认配置。"),
      );
      item.appendChild(body);
      return item;
    }

    // 1) 模型来源切换（Agent 自有配置 vs KenFutWork 模型）
    const draft = getDriverDraft(driverKey, provider);
    const supportsHost = provider.authModes.indexOf("host-provider") >= 0;
    const sourceRow = el("div", "field");
    sourceRow.appendChild(el("label", "", "模型来源"));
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
    sourceRow.appendChild(seg);
    body.appendChild(sourceRow);

    if (draft.authMode === "host-provider") {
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
        body.appendChild(hostSelector.element);
      } else if (hostSelector) {
        body.appendChild(hostSelector);
      }
    }

    // 2) 命令路径与可选覆盖参数
    const pathRow = el("div", "field");
    pathRow.appendChild(el("label", "", "自定义路径"));
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.placeholder = "留空自动探测，或填写可执行文件路径";
    pathInput.value = pref.cliPath || "";
    pathRow.appendChild(pathInput);
    body.appendChild(pathRow);

    let argsInput = null;
    if (driverKey === "custom-acp") {
      const argsRow = el("div", "field");
      argsRow.appendChild(el("label", "", "启动参数"));
      argsInput = document.createElement("input");
      argsInput.type = "text";
      argsInput.placeholder = "空格分隔，例如 --acp";
      argsInput.value = Array.isArray(pref.args) ? pref.args.join(" ") : "";
      argsRow.appendChild(argsInput);
      body.appendChild(argsRow);
    }

    let nativeModelInput = null;
    if (draft.authMode === "native") {
      const modelRow = el("div", "field");
      modelRow.appendChild(el("label", "", "覆盖模型"));
      nativeModelInput = document.createElement("input");
      nativeModelInput.type = "text";
      nativeModelInput.placeholder = "留空沿用 Agent 自身默认模型";
      nativeModelInput.value = pref.model || "";
      modelRow.appendChild(nativeModelInput);
      body.appendChild(modelRow);
    }

    const actions = el("div", "actions");
    const saveBtn = el("button", "btn primary", "保存配置");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => {
      const nextPref = { authMode: draft.authMode };
      if (draft.authMode === "host-provider" && draft.providerInstanceId) {
        nextPref.providerInstanceId = draft.providerInstanceId;
        if (draft.model) nextPref.model = draft.model;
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
      delete state.drafts[driverKey];
      void saveDriverPreference(
        driverKey,
        nextPref,
        `${provider.displayName} 配置已保存并完成检测。`,
      );
    });
    actions.appendChild(saveBtn);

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
      actions.appendChild(resetBtn);
    }

    body.appendChild(actions);
    item.appendChild(body);
    return item;
  }

  function renderCloudApiAccordionItem(preset) {
    const itemKey = `api:${preset.id}`;
    const isOpen = state.expandedKey === itemKey;
    const existing = findMatchingInstanceForPreset(preset);
    const configured = Boolean(existing?.hasCredential);
    const item = el("div", isOpen ? "item open" : "item");

    const row = el("button", "item-row");
    row.type = "button";
    row.setAttribute("aria-expanded", String(isOpen));
    row.appendChild(createBrandIcon(preset.iconKind));

    const main = el("div", "item-main");
    main.appendChild(el("span", "item-name", preset.name));
    if (configured) {
      main.appendChild(el("span", "tag ok", "已配置"));
    }
    row.appendChild(main);

    if (configured) {
      const dot = el("span", "dot ok");
      dot.title = "已配置";
      row.appendChild(dot);
    }
    row.appendChild(createChevronIcon());
    row.addEventListener("click", () => {
      state.expandedKey = isOpen ? null : itemKey;
      render();
    });
    item.appendChild(row);

    if (!isOpen) return item;

    const body = el("div", "item-body");
    body.appendChild(
      el(
        "div",
        "meta-line",
        configured
          ? `已关联 KenFutWork 供应商实例「${existing.name}」，可供内置引擎及全部 CLI 智能体选用。`
          : "配置后将写入 KenFutWork 供应商列表，可在上方任意 CLI 智能体切换「KenFutWork 模型」时直接选用。",
      ),
    );

    const nameRow = el("div", "field");
    nameRow.appendChild(el("label", "", "实例名称"));
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = existing?.name || preset.name;
    nameRow.appendChild(nameInput);
    body.appendChild(nameRow);

    const urlRow = el("div", "field");
    urlRow.appendChild(el("label", "", "接口地址"));
    const urlInput = document.createElement("input");
    urlInput.type = "text";
    urlInput.placeholder = "https://api.example.com/v1";
    urlInput.value = existing?.baseUrl || preset.baseUrl;
    urlRow.appendChild(urlInput);
    body.appendChild(urlRow);

    const keyRow = el("div", "field");
    keyRow.appendChild(el("label", "", "API 密钥"));
    const keyInput = document.createElement("input");
    keyInput.type = "password";
    keyInput.placeholder = configured
      ? "已保存密钥，留空保持不变"
      : "填写 API Key";
    keyRow.appendChild(keyInput);
    body.appendChild(keyRow);

    const existingChatModel = chatModelsOf(existing)[0]?.id || "";
    const modelRow = el("div", "field");
    modelRow.appendChild(el("label", "", "聊天模型"));
    const modelInput = document.createElement("input");
    modelInput.type = "text";
    modelInput.placeholder =
      preset.defaultModel || "例如 gpt-4o / deepseek-chat";
    modelInput.value = existingChatModel || preset.defaultModel;
    modelRow.appendChild(modelInput);
    body.appendChild(modelRow);

    const actions = el("div", "actions");
    const saveBtn = el(
      "button",
      "btn primary",
      existing ? "更新供应商" : "保存供应商",
    );
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => {
      void saveCloudApiProvider(preset, existing, {
        name: nameInput.value,
        baseUrl: urlInput.value,
        apiKey: keyInput.value,
        modelId: modelInput.value,
      });
    });
    actions.appendChild(saveBtn);
    body.appendChild(actions);

    item.appendChild(body);
    return item;
  }

  function matchesQuery(text) {
    const q = state.query.trim().toLowerCase();
    if (!q) return true;
    return String(text || "")
      .toLowerCase()
      .includes(q);
  }

  function appendSection(title, nodes) {
    if (nodes.length === 0) return;
    const head = el("div", "group-head");
    head.appendChild(el("span", "", title));
    head.appendChild(el("span", "", `${nodes.length}`));
    els.content.appendChild(head);

    const list = el("div", "accordion-list");
    nodes.forEach((node) => {
      list.appendChild(node);
    });
    els.content.appendChild(list);
  }

  function render() {
    renderAddDrawer();
    clear(els.content);

    const filteredProviders = state.providers.filter((p) =>
      matchesQuery(`${p.displayName} ${p.id} ${p.providerId || ""}`),
    );
    const readyList = filteredProviders.filter((p) => p.available !== false);
    const otherCliList = filteredProviders.filter((p) => p.available === false);
    const filteredCloud = CLOUD_API_PRESETS.filter((preset) =>
      matchesQuery(`${preset.name} ${preset.id} ${preset.baseUrl}`),
    );

    const totalReady = state.providers.filter(
      (p) => p.available !== false,
    ).length;
    const configuredApiCount = activeHostInstances().filter(
      (inst) => inst.hasCredential,
    ).length;
    els.summary.textContent = `可用 ${totalReady} / ${state.providers.length} · API ${configuredApiCount}`;

    appendSection(
      "已就绪",
      readyList.map((p) => renderCliAccordionItem(p)),
    );
    appendSection(
      "本机 CLI 智能体",
      otherCliList.map((p) => renderCliAccordionItem(p)),
    );
    appendSection(
      "云端 API 供应商",
      filteredCloud.map((preset) => renderCloudApiAccordionItem(preset)),
    );

    if (
      readyList.length === 0 &&
      otherCliList.length === 0 &&
      filteredCloud.length === 0
    ) {
      els.content.appendChild(el("div", "empty", "没有匹配的智能体或供应商。"));
    }
  }

  els.searchInput.addEventListener("input", () => {
    state.query = els.searchInput.value;
    render();
  });
  els.btnAdd.addEventListener("click", () => {
    state.showAddForm = !state.showAddForm;
    setNote("");
    renderAddDrawer();
  });
  els.btnRefresh.addEventListener("click", () => {
    setNote("正在重新检测全部本机智能体…", false);
    void loadAll(true).then(() => {
      setNote("检测完成。", false);
    });
  });

  void loadAll(false);
})();
