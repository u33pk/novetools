// ============================================================================
// Novetools GUI Renderer — Matte Dark Cockpit & Muted Minimalism
// Dual-mode transport: Electron IPC (window.novetools) or HTTP/SSE fallback
// ============================================================================

const state = {
  loading: true,
  busyAction: "",
  toastMessage: "",
  activeWorkspace: "studio", // "studio" | "blueprint" | "codex" | "dreaming" | "settings"
  bookDropdownOpen: false,
  newBookModalOpen: false,
  batchChapterCount: 3,

  // Book & Global Snapshot
  activeBook: null,
  books: [],
  snapshot: null,
  configState: null,

  // Studio Workspace State
  selectedChapterNumber: 1,
  chapterSearchQuery: "",
  chapterDetail: null,
  studioCenterTab: "manuscript", // "manuscript" | "memo" | "digest"
  proseXRayEnabled: true,
  proseFontMode: "serif", // "serif" | "sans"
  isEditingManuscript: false,
  editTitleDraft: "",
  editContentDraft: "",
  pipelineDrawerExpanded: false,
  selectedPipelineStageKey: "style", // "planning" | "drafting" | "style" | "auditing" | "extracting" | "committed"

  // Live Streaming Telemetry
  streamBufferByRun: {},
  lastActiveRole: "",

  // Blueprint Workspace State
  selectedBlueprintRunId: null,
  blueprintInputText: "",
  blueprintRole: "author", // "author" | "editor"
  conflictBridgeText: "在后续 1~2 章内通过剧情自然过渡解释该设定变化，避免硬吃书",
  conflictReviseText: "",
  conflictRewindChapter: 1,

  // Codex & Time-Machine State
  codexSubTab: "entities", // "entities" | "foreshadowing" | "timeline" | "scale" | "roadmap" | "wiki"
  timeMachineChapter: null,
  selectedEntityModal: null, // { view, fullHistoryFacts }

  // L3 Human Gate Edit Draft State
  gateManualMode: false,
  gateEditTitle: "",
  gateEditContent: "",
  gateReplanNote: "",
};

let toastTimer = null;
function showMutedToast(msg) {
  state.toastMessage = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toastMessage = "";
    const pill = document.getElementById("l0-toast-pill");
    if (pill) pill.remove();
  }, 3600);
}

// ============================================================================
// Dual-Mode RPC & Event Stream Bridge
// ============================================================================

async function callRpc(method, params = {}) {
  if (window.novetools && typeof window.novetools.invoke === "function") {
    return await window.novetools.invoke(method, params);
  }
  const resp = await fetch("/api/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method, params }),
  });
  const data = await resp.json();
  if (!data.ok) {
    throw new Error(data.error || `RPC 调用失败: ${method}`);
  }
  return data.result;
}

function subscribeEngineEvents(onEvent) {
  if (window.novetools && typeof window.novetools.onEvent === "function") {
    return window.novetools.onEvent(onEvent);
  }
  const es = new EventSource("/api/events");
  window.addEventListener("beforeunload", () => {
    es.close();
  });
  es.onmessage = (ev) => {
    try {
      const parsed = JSON.parse(ev.data);
      onEvent(parsed);
    } catch {
      // Ignore malformed SSE
    }
  };
  return () => es.close();
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatStatusLabel(status) {
  const map = {
    UNINITIALIZED: { text: "待立项初始化", dot: "warn" },
    IDLE: { text: "就绪 (IDLE)", dot: "ok" },
    BLUEPRINT_LOCKED: { text: "设定变轨锁定", dot: "warn" },
    CHAPTER_RUNNING: { text: "单章流水线运行中", dot: "running" },
    DREAMING_RUNNING: { text: "跨卷休眠整理中", dot: "running" },
    PAUSED: { text: "已安全暂停 (Checkpoint)", dot: "warn" },
    NEEDS_HUMAN: { text: "待主创人工裁决", dot: "warn" },
  };
  return map[status] || { text: status || "未知", dot: "" };
}

// ============================================================================
// State Initialization & Single-Pass Refresh (No Double Render Flicker)
// ============================================================================

async function refreshGlobalState(options = {}) {
  const res = await callRpc("books.getState", {
    atChapter: state.timeMachineChapter ?? undefined,
  });
  state.activeBook = res.activeBook;
  state.books = res.books || [];
  state.snapshot = res.snapshot;
  state.configState = res.configState;
  state.loading = false;

  if (state.snapshot) {
    const chList = state.snapshot.chapters || [];
    const activeChRun = state.snapshot.runs?.activeChapterRun;
    if (state.timeMachineChapter === null) {
      state.timeMachineChapter =
        state.snapshot.codex?.latestCommittedChapter ?? 0;
    }

    const availableNums = new Set(chList.map((c) => c.chapterNumber));
    if (activeChRun && activeChRun.stage !== "COMMITTED") {
      availableNums.add(activeChRun.chapterNumber);
    }

    if (
      availableNums.size > 0 &&
      (!state.selectedChapterNumber ||
        !availableNums.has(state.selectedChapterNumber))
    ) {
      state.selectedChapterNumber =
        chList.length > 0
          ? chList[chList.length - 1].chapterNumber
          : activeChRun.chapterNumber;
    }

    if (
      availableNums.size > 0 &&
      (options.reloadChapter || !state.chapterDetail)
    ) {
      await loadChapterDetail(state.selectedChapterNumber, false);
    } else if (availableNums.size === 0) {
      state.chapterDetail = null;
    }

    const bpRuns = state.snapshot.runs?.blueprintRuns || [];
    if (!state.selectedBlueprintRunId && bpRuns.length > 0) {
      state.selectedBlueprintRunId = bpRuns[0].runId;
    }
  } else {
    state.chapterDetail = null;
  }

  renderApp();
}

async function loadChapterDetail(chapterNumber, shouldRender = true) {
  state.selectedChapterNumber = chapterNumber;
  state.isEditingManuscript = false;
  try {
    state.chapterDetail = await callRpc("studio.getChapterDetail", {
      chapterNumber,
    });
  } catch {
    state.chapterDetail = null;
  }
  if (shouldRender) {
    renderApp();
  }
}

// ============================================================================
// Top-Level Render Entry
// ============================================================================

function renderApp() {
  const root = document.getElementById("app");
  if (!root) return;

  if (state.loading) {
    root.innerHTML = `
      <div class="empty-book-stage">
        <div class="pill"><span class="dot running"></span> 正在连接 Novetools SQLite WAL 权威引擎...</div>
      </div>
    `;
    return;
  }

  const sysError = state.snapshot?.globalStatus?.latestSystemError;

  root.innerHTML = `
    ${renderL0TopBar()}
    ${sysError ? renderL3SystemErrorBanner(sysError) : ""}
    <div class="app-body">
      ${renderL1ActivityRail()}
      <main class="l2-workspace">
        ${renderL2MainStage()}
      </main>
    </div>
    ${state.newBookModalOpen ? renderNewBookModal() : ""}
    ${state.selectedEntityModal ? renderEntityDeepDiveModal() : ""}
    ${renderL3HumanGateModal()}
  `;

  bindDOMEvents();
}

// ============================================================================
// L0 Global Pulse Bar (44px)
// ============================================================================

function renderL0TopBar() {
  const activeBook = state.activeBook;
  const snap = state.snapshot;
  const gStatus = snap?.globalStatus;
  const metrics = snap?.metrics;
  const statusInfo = formatStatusLabel(gStatus?.status);
  const sysError = gStatus?.latestSystemError;

  const isRunning =
    gStatus?.status === "CHAPTER_RUNNING" ||
    gStatus?.status === "DREAMING_RUNNING" ||
    Boolean(gStatus?.batchRunning) ||
    Boolean(state.busyAction);

  return `
    <header class="l0-topbar">
      <!-- Left: Native Book Switcher & Progress -->
      <div class="l0-left">
        <div class="book-switcher-wrap" style="display:inline-flex;align-items:center;gap:4px;">
          <span class="dot ${activeBook ? "ok" : ""}" style="margin-right:2px;"></span>
          <select
            id="select-active-book"
            class="select-matte"
            style="min-width:176px;max-width:240px;height:28px;padding:0 8px;font-size:12px;font-weight:500;"
            aria-label="切换当前长篇小说项目"
            ${isRunning ? "disabled" : ""}
          >
            ${
              !activeBook
                ? `<option value="" selected>-- 未打开书籍项目 (${state.books.length}) --</option>`
                : ""
            }
            ${state.books
              .map(
                (b) =>
                  `<option value="${escapeHtml(b.bookId)}" ${
                    activeBook && activeBook.bookId === b.bookId ? "selected" : ""
                  }>${escapeHtml(b.title)} (${escapeHtml(b.genre)})</option>`,
              )
              .join("")}
          </select>
          <button
            class="btn"
            id="btn-l0-new-book"
            style="height:28px;padding:0 8px;font-size:11.5px;"
            title="新建长篇小说项目"
            ${isRunning ? "disabled" : ""}
          >
            + 新建
          </button>
          ${
            activeBook
              ? `
            <button
              class="btn"
              id="btn-l0-close-book"
              style="height:28px;padding:0 7px;font-size:11.5px;color:var(--text-secondary);"
              title="关闭当前书籍，返回无书空状态页"
              ${isRunning ? "disabled" : ""}
            >
              关闭
            </button>
          `
              : ""
          }
        </div>

        ${
          activeBook && metrics
            ? `
          <div class="pill tabular-nums" title="当前卷幕与累计落库字数">
            <span>第 ${metrics.currentVolume} 卷</span>
            <span style="color:var(--text-muted)">·</span>
            <span>已落库 ${metrics.totalChapters} 章</span>
            <span style="color:var(--text-muted)">·</span>
            <span>${metrics.totalWords.toLocaleString()} 字</span>
          </div>
        `
            : ""
        }
      </div>

      <!-- Center: Book Interlock Status & Primary Action Controls -->
      <div class="l0-center">
        ${
          activeBook && gStatus
            ? `
          <div class="pill">
            <span class="dot ${statusInfo.dot}"></span>
            <span>${escapeHtml(statusInfo.text)}</span>
            ${
              gStatus.batchRunning
                ? `<span class="tabular-nums" style="color:var(--text-primary)">· 连续推进中 (剩余 ${gStatus.batchTargetRemaining} 章)</span>`
                : state.busyAction
                  ? `<span style="color:var(--text-muted)">· ${escapeHtml(state.busyAction)}</span>`
                  : ""
            }
          </div>

          <button class="btn btn-primary" id="btn-run-next-chapter" ${
            isRunning || gStatus.status === "BLUEPRINT_LOCKED" ? "disabled" : ""
          } title="执行单章 6 阶隔离流水线（导演 → 撰稿 → 去AI味手术刀 → 审校 → 抽取 → 落库）">
            ▶ 写下一章
          </button>

          <div style="display:inline-flex;align-items:center;">
            <button class="btn" id="btn-run-batch-chapters" style="border-top-right-radius:0;border-bottom-right-radius:0;border-right:none;" ${
              isRunning || gStatus.status === "BLUEPRINT_LOCKED" ? "disabled" : ""
            } title="连续自动推进多章，遇人工裁决或异常自动停在检查点">
              ⏩ 连续推进 ${state.batchChapterCount} 章
            </button>
            <select id="select-batch-count" class="select-matte tabular-nums" style="width:58px;height:28px;padding:0 4px;border-top-left-radius:0;border-bottom-left-radius:0;font-size:11.5px;" aria-label="选择连续推进章数" ${
              isRunning ? "disabled" : ""
            }>
              ${[1, 3, 5, 10, 15, 20, 29, 30, 50]
                .map(
                  (n) =>
                    `<option value="${n}" ${state.batchChapterCount === n ? "selected" : ""}>${n}章</option>`,
                )
                .join("")}
            </select>
          </div>

          <button class="btn" id="btn-pause-run" ${
            !isRunning ? "disabled" : ""
          } title="透传 AbortSignal 安全暂停在最近 Staging 检查点">
            ⏸ 暂停
          </button>

          <button class="btn" id="btn-start-amendment" ${
            isRunning ? "disabled" : ""
          } title="插入中途脑洞或编辑修改要求，强制触发前文冲突雷达重审">
            ⚡ 插入中途脑洞
          </button>
        `
            : `
          <div class="pill">
            <span class="dot"></span>
            <span>无活跃书籍 · 请在左侧下拉菜单切换或新建作品</span>
          </div>
        `
        }
      </div>

      <!-- Right: Toast Feedback, Prose Quality Telemetry, Embedding Sync & System Error Lamp -->
      <div class="l0-right">
        ${
          state.toastMessage
            ? `
          <div class="pill" id="l0-toast-pill" style="border-color:var(--status-ok);color:var(--text-primary);">
            <span class="dot ok"></span>
            <span>${escapeHtml(state.toastMessage)}</span>
          </div>
        `
            : ""
        }
        ${
          sysError
            ? `
          <div class="pill system-error-pill" id="btn-focus-sys-error" title="点击查看系统级异常详情">
            <span class="dot error"></span>
            <span>ERROR: ${escapeHtml(sysError.errorCode)}</span>
          </div>
        `
            : ""
        }
        ${
          activeBook && metrics
            ? `
          <div class="pill tabular-nums" title="近 5 章纯代码扫描平均 AI 味指数（0 为真人名作基线）">
            <span class="dot ${metrics.avgAiToneScore <= 15 ? "ok" : "warn"}"></span>
            <span>AI 味均值: ${metrics.avgAiToneScore}/100</span>
          </div>
          <div class="pill tabular-nums" title="SQLite WAL 与衍生向量索引状态">
            <span>向量: ${metrics.embeddingStats.tierAReady} 就绪</span>
            ${
              metrics.embeddingStats.tierAPending > 0
                ? `<span style="color:var(--text-muted)">(${metrics.embeddingStats.tierAPending} 待算)</span>`
                : ""
            }
          </div>
        `
            : ""
        }
      </div>
    </header>
  `;
}

function renderBookDropdownMenu() {
  const itemsHtml = state.books
    .map((b) => {
      const isCurrent = state.activeBook && state.activeBook.bookId === b.bookId;
      return `
        <button class="book-dropdown-item ${isCurrent ? "active" : ""}" data-switch-book="${escapeHtml(b.bookId)}">
          <div>
            <div style="font-weight:500;">${escapeHtml(b.title)}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(b.genre)}</div>
          </div>
          ${isCurrent ? `<span class="dot ok"></span>` : ""}
        </button>
      `;
    })
    .join("");

  return `
    <div class="book-dropdown-menu" id="book-dropdown-menu">
      <div style="padding:4px 8px;font-size:11px;color:var(--text-muted);">已注册长篇小说项目 (${state.books.length})</div>
      ${
        itemsHtml ||
        `<div style="padding:8px;font-size:12px;color:var(--text-muted);">暂无已注册书籍</div>`
      }
      <div class="book-dropdown-divider"></div>
      <button class="book-dropdown-item" id="btn-menu-new-book">
        <span>+ 新建小说项目...</span>
      </button>
      ${
        state.activeBook
          ? `
        <button class="book-dropdown-item" id="btn-menu-close-book" style="color:var(--text-secondary);">
          <span>关闭当前书（进入无书空页）</span>
        </button>
      `
          : ""
      }
    </div>
  `;
}

// ============================================================================
// L3 High-Saturation System Error Banner (Sole High-Saturation #E5484D Element)
// ============================================================================

function renderL3SystemErrorBanner(sysError) {
  return `
    <div class="l3-system-error-banner" role="alert">
      <div class="l3-system-error-left">
        <span class="error-badge-strong">${escapeHtml(sysError.errorCode)}</span>
        <span><strong>系统级运行故障：</strong>${escapeHtml(sysError.message)}</span>
        ${
          sysError.role
            ? `<span style="opacity:0.8;font-family:var(--font-mono);font-size:11.5px;">[角色: ${escapeHtml(sysError.role)}]</span>`
            : ""
        }
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <button class="btn" id="btn-error-go-settings" style="border-color:rgba(255,255,255,0.25);color:#FFFFFF;background:rgba(0,0,0,0.25);">
          前往引擎与 API 设置
        </button>
        <button class="btn btn-danger-error" id="btn-clear-system-error">
          清除故障告警
        </button>
      </div>
    </div>
  `;
}

// ============================================================================
// L1 Primary Activity Rail (64px)
// ============================================================================

function renderL1ActivityRail() {
  const navItems = [
    { id: "studio", icon: "01", label: "车间" },
    { id: "blueprint", icon: "02", label: "变轨" },
    { id: "codex", icon: "03", label: "记忆" },
    { id: "dreaming", icon: "04", label: "休眠" },
  ];

  return `
    <aside class="l1-rail">
      <div class="l1-nav-group">
        ${navItems
          .map(
            (item) => `
          <button
            class="l1-nav-btn ${state.activeWorkspace === item.id ? "active" : ""}"
            data-workspace="${item.id}"
            title="${item.label}"
          >
            <span class="l1-nav-icon">${item.icon}</span>
            <span class="l1-nav-label">${item.label}</span>
          </button>
        `,
          )
          .join("")}
        <div class="l1-rail-divider"></div>
        <button
          class="l1-nav-btn ${state.activeWorkspace === "settings" ? "active" : ""}"
          data-workspace="settings"
          title="引擎与模型设置"
        >
          <span class="l1-nav-icon">05</span>
          <span class="l1-nav-label">引擎</span>
        </button>
      </div>
    </aside>
  `;
}

// ============================================================================
// L2 Workspace Stage Switcher (Empty State vs 4 Primary Workspaces + Settings)
// ============================================================================

function renderL2MainStage() {
  if (state.activeWorkspace === "settings") {
    return renderSettingsWorkspace();
  }

  if (!state.activeBook || !state.snapshot) {
    return renderEmptyBookStage();
  }

  switch (state.activeWorkspace) {
    case "studio":
      return renderStudioWorkspace();
    case "blueprint":
      return renderBlueprintWorkspace();
    case "codex":
      return renderCodexWorkspace();
    case "dreaming":
      return renderDreamingWorkspace();
    default:
      return renderStudioWorkspace();
  }
}

// ============================================================================
// Empty State View (When No Book Is Active)
// ============================================================================

function renderEmptyBookStage() {
  const existingBooks = state.books || [];
  return `
    <div class="empty-book-stage">
      <div class="empty-book-card">
        <div class="empty-book-title">当前未打开任何小说项目</div>
        <div class="empty-book-desc">
          Novetools 采用单书独立 SQLite WAL 权威事务库与五层时序记忆架构。你可以立即创建一部新长篇小说并进入立项孵化（Genesis），或从顶部下拉菜单打开已有作品。
        </div>

        <div style="display:flex;flex-direction:column;gap:12px;margin-bottom:20px;">
          <div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;">新书暂定名称</div>
            <input id="empty-new-title" class="input-matte" placeholder="例如：《残星纪元》 / 《长安故人归》" value="" />
          </div>
          <div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;">题材与风格基调</div>
            <input id="empty-new-genre" class="input-matte" placeholder="例如：硬核科幻 / 古典仙侠 / 都市职场言情 / 悬疑惊悚" value="" />
          </div>
          <div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;">核心“醋点”灵感（可选，填写后自动启动立项引导）</div>
            <textarea id="empty-new-hook" class="textarea-matte" rows="3" placeholder="描述你最想写出来的那个核心名场面、人物反差或世界观底牌..."></textarea>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
            <button class="btn btn-primary" id="btn-empty-create-book">
              + 创建新书并初始化记忆库
            </button>
          </div>
        </div>

        ${
          existingBooks.length > 0
            ? `
          <div style="border-top:1px solid var(--border-hairline);padding-top:16px;">
            <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:8px;">快速恢复最近打开的作品：</div>
            <div style="display:flex;flex-direction:column;gap:6px;">
              ${existingBooks
                .map(
                  (b) => `
                <button class="book-dropdown-item" data-switch-book="${escapeHtml(b.bookId)}" style="background:var(--bg-canvas);border:1px solid var(--border-hairline);">
                  <span><strong>${escapeHtml(b.title)}</strong> <span style="color:var(--text-muted);margin-left:6px;">${escapeHtml(b.genre)}</span></span>
                  <span style="color:var(--text-secondary);font-size:11px;">打开 →</span>
                </button>
              `,
                )
                .join("")}
            </div>
          </div>
        `
            : ""
        }
      </div>
    </div>
  `;
}

// ============================================================================
// Workspace 1: Studio (Left 240px Tree + 70% Manuscript + 30% Pipeline Drawer)
// ============================================================================

function renderStudioWorkspace() {
  const chapters = state.snapshot?.chapters || [];
  const activeRun = state.snapshot?.runs?.activeChapterRun;
  const hasUncommittedActiveRun =
    activeRun &&
    activeRun.stage !== "COMMITTED" &&
    activeRun.stage !== "ABORTED" &&
    !chapters.some((c) => c.chapterNumber === activeRun.chapterNumber);

  const q = state.chapterSearchQuery.trim().toLowerCase();
  const filteredChapters = q
    ? chapters.filter(
        (c) =>
          String(c.chapterNumber).includes(q) ||
          c.title.toLowerCase().includes(q) ||
          (c.hookSummary || "").toLowerCase().includes(q),
      )
    : chapters;

  return `
    <!-- L2-Left: 1000-Chapter Tree (240px) -->
    <aside class="l2-left-tree">
      <div class="panel-header">
        <span>千章卷章目录 (${chapters.length})</span>
        <span class="tabular-nums" style="color:var(--text-muted);">第 ${state.snapshot?.metrics?.currentVolume || 1} 卷</span>
      </div>
      <div class="tree-search-box">
        <input
          id="input-chapter-search"
          class="input-matte"
          placeholder="检索章节号 / 标题 / 钩子..."
          value="${escapeHtml(state.chapterSearchQuery)}"
        />
      </div>
      <div class="chapter-list-scroll">
        ${
          hasUncommittedActiveRun
            ? `
          <button
            class="chapter-tree-item ${state.selectedChapterNumber === activeRun.chapterNumber ? "active" : ""}"
            data-select-chapter="${activeRun.chapterNumber}"
            style="border-left:2px solid var(--status-warn);"
          >
            <div class="chapter-item-top">
              <span class="chapter-item-num">Ch.${String(activeRun.chapterNumber).padStart(4, "0")} [草稿中]</span>
              <span class="dot ${activeRun.stage === "PAUSED" || activeRun.stage === "NEEDS_HUMAN" ? "warn" : "running"}"></span>
            </div>
            <div class="chapter-item-title">${escapeHtml(activeRun.draft?.title || activeRun.brief?.chapterTarget?.workingTitle || "正在规划撰稿...")}</div>
            <div class="chapter-item-meta tabular-nums">
              <span>${escapeHtml(
                activeRun.stage === "PAUSED" && activeRun.lastActiveStage
                  ? `PAUSED · ${activeRun.lastActiveStage}`
                  : activeRun.stage,
              )}</span>
              <span>${(activeRun.draft?.wordCount || 0).toLocaleString()} 字</span>
            </div>
          </button>
        `
            : ""
        }
        ${
          filteredChapters.length > 0
            ? filteredChapters
                .map((ch) => {
                  const isSelected =
                    ch.chapterNumber === state.selectedChapterNumber;
                  const padded = String(ch.chapterNumber).padStart(4, "0");
                  return `
                    <button
                      class="chapter-tree-item ${isSelected ? "active" : ""}"
                      data-select-chapter="${ch.chapterNumber}"
                    >
                      <div class="chapter-item-top">
                        <span class="chapter-item-num">Ch.${padded}</span>
                        <span class="tabular-nums" style="font-size:10.5px;color:${
                          ch.aiToneScore <= 15
                            ? "var(--status-ok)"
                            : "var(--status-warn)"
                        };">AI味 ${ch.aiToneScore}</span>
                      </div>
                      <div class="chapter-item-title">${escapeHtml(ch.title)}</div>
                      <div class="chapter-item-meta tabular-nums">
                        <span>${ch.wordCount.toLocaleString()} 字</span>
                        <span>${escapeHtml(ch.arcId)}</span>
                      </div>
                    </button>
                  `;
                })
                .join("")
            : `
              <div style="padding:20px 12px;color:var(--text-muted);font-size:12px;text-align:center;">
                ${
                  chapters.length === 0
                    ? "尚未生成已落库章节。可先在【02 变轨】完成立项，或点击顶栏【▶ 写下一章】。"
                    : "无匹配的章节"
                }
              </div>
            `
        }
      </div>
      <div style="padding:8px;border-top:1px solid var(--border-hairline);display:flex;gap:6px;">
        <button class="btn" id="btn-reconcile-workspace" style="width:100%;font-size:11.5px;" title="扫描 .nove/exports 下的本地 Markdown 文件修改并同步回 SQLite 权威库">
          ↻ 扫描并同步外部 .md 修改
        </button>
      </div>
    </aside>

    <!-- Studio Main Split: 70% Manuscript Center + 30% Pipeline Supervisor (Expandable) -->
    <div class="studio-main-split">
      ${renderStudioManuscriptCenter()}
      ${renderStudioPipelineRight()}
    </div>
  `;
}

function renderStudioManuscriptCenter() {
  const detail = state.chapterDetail;
  const ch = detail?.chapter;
  const draftOnly = !ch && detail?.latestRun?.draft ? detail.latestRun.draft : null;
  const report = detail?.styleQualityReport;
  const replacements = detail?.styleReplacements || [];

  return `
    <section class="l2-center-manuscript">
      <!-- Manuscript Sub-Tabs & Controls -->
      <div class="canvas-toolbar">
        <div class="tab-group">
          <button class="tab-btn ${state.studioCenterTab === "manuscript" ? "active" : ""}" data-studio-tab="manuscript">
            正文稿纸 (Manuscript)
          </button>
          <button class="tab-btn ${state.studioCenterTab === "memo" ? "active" : ""}" data-studio-tab="memo">
            作家场景备忘录 (Writer's Memo)
          </button>
          <button class="tab-btn ${state.studioCenterTab === "digest" ? "active" : ""}" data-studio-tab="digest">
            本章提要与时序增量
          </button>
        </div>

        <div style="display:flex;align-items:center;gap:6px;">
          ${
            state.studioCenterTab === "manuscript" && (ch || draftOnly)
              ? `
            <button class="btn" id="btn-rescan-style" title="对该章节立即重新执行一次纯代码去 AI 味扫描与句法指标统计">
              ⚡ 文风重扫
            </button>
            <button class="btn" id="btn-toggle-xray" title="在稿纸中高亮显示去 AI 味手术刀修文痕迹与文风指标">
              <span class="dot ${state.proseXRayEnabled ? "ok" : ""}"></span>
              <span>去AI味 X光: ${state.proseXRayEnabled ? "开启" : "关闭"}</span>
            </button>
            <button class="btn" id="btn-toggle-font" title="切换人文宋体衬线与现代无衬线字体">
              <span>字体: ${state.proseFontMode === "serif" ? "人文衬线" : "屏显无衬"}</span>
            </button>
            ${
              ch && !state.isEditingManuscript
                ? `<button class="btn" id="btn-start-edit-manuscript">手动改稿</button>`
                : ch && state.isEditingManuscript
                  ? `
                  <button class="btn btn-primary" id="btn-save-manuscript">保存入库并同步 .md</button>
                  <button class="btn" id="btn-cancel-edit-manuscript">取消</button>
                `
                  : ""
            }
          `
              : ""
          }
        </div>
      </div>

      <!-- Center Scroll Body -->
      <div class="manuscript-scroll">
        <div class="manuscript-sheet">
          ${renderStudioCenterContent(detail, ch, draftOnly, report, replacements)}
        </div>
      </div>
    </section>
  `;
}

function renderStudioCenterContent(detail, ch, draftOnly, report, replacements) {
  const displayDoc = ch || (draftOnly ? {
    chapterNumber: detail.chapterNumber,
    volumeNumber: detail.latestRun?.volumeNumber || 1,
    arcId: detail.latestRun?.arcId || "staging",
    title: draftOnly.title,
    content: draftOnly.content,
    wordCount: draftOnly.wordCount,
    storyTime: draftOnly.exitAnchor?.storyTime,
    exitAnchor: draftOnly.exitAnchor,
    isStagingDraft: true,
  } : null);

  if (!displayDoc) {
    const activeRun = state.snapshot?.runs?.activeChapterRun;
    const streamText =
      (activeRun && state.streamBufferByRun[activeRun.runId]) || "";
    return `
      <div style="padding:48px 0;color:var(--text-secondary);">
        <div class="manuscript-chapter-kicker">MANUSCRIPT CANVAS</div>
        <div class="manuscript-chapter-title">当前尚无选中章节正文</div>
        <p style="color:var(--text-muted);line-height:1.8;">
          如果本作刚建立，请先前往左侧 <strong>02 变轨 (Blueprint)</strong> 完成创世立项设定，随后点击顶栏 <strong>▶ 写下一章</strong> 启动自动化创作。
        </p>
        ${
          streamText
            ? `
          <div class="matte-card" style="margin-top:20px;">
            <div class="matte-card-title">
              <span>实时流式生成预览 (${escapeHtml(state.lastActiveRole || "Agent")})</span>
              <span class="dot running"></span>
            </div>
            <pre class="pre-memo">${escapeHtml(streamText.slice(-1600))}</pre>
          </div>
        `
            : ""
        }
      </div>
    `;
  }

  if (state.studioCenterTab === "memo") {
    return `
      <div class="manuscript-chapter-kicker">NATURAL LANGUAGE WRITER'S SCENE MEMO · 第 ${displayDoc.chapterNumber} 章</div>
      <div class="manuscript-chapter-title">《${escapeHtml(displayDoc.title)}》作家场景叙事备忘录</div>
      <div style="margin-bottom:14px;font-size:12px;color:var(--text-secondary);">
        以下内容由 <code>ContextCompiler</code> 从时序记忆库编译生成，彻底解耦机械 JSON，注入人物即时动机/盲区/潜台词、2015 前经典真人小说节奏切片及前章末尾 700 字衔接窗口：
      </div>
      <div class="matte-card">
        <pre class="pre-memo">${escapeHtml(detail.writerMemo || "暂无备忘录数据")}</pre>
      </div>
    `;
  }

  if (state.studioCenterTab === "digest") {
    const digest = detail.digest;
    const facts = detail.factsInChapter || [];
    const events = detail.eventsInChapter || [];
    return `
      <div class="manuscript-chapter-kicker">CHAPTER DIGEST & TEMPORAL DELTA · 第 ${displayDoc.chapterNumber} 章</div>
      <div class="manuscript-chapter-title">《${escapeHtml(displayDoc.title)}》不可变梗概与事实增量</div>

      <div class="matte-card" style="margin-bottom:14px;">
        <div class="matte-card-title">多级不可变章节梗概 (Layer 4 Chapter Digest)</div>
        ${
          digest
            ? `
          <div style="margin-bottom:8px;"><strong>一句话钩子：</strong>${escapeHtml(digest.oneLineHook)}</div>
          <div style="margin-bottom:8px;"><strong>已解决核心戏剧问题：</strong>${escapeHtml((digest.resolvedProblems || []).join("；") || "-")}</div>
          <div style="color:var(--text-secondary);line-height:1.7;">
            <strong>分场脉络：</strong>
            ${(digest.sceneBreakdown || []).map((s) => `<div>• ${escapeHtml(s)}</div>`).join("")}
          </div>
        `
            : `<div style="color:var(--text-muted);">暂无章节梗概记录</div>`
        }
      </div>

      <div class="matte-card" style="margin-bottom:14px;">
        <div class="matte-card-title">本章出口镜头锚点 (Exit Continuity Anchor)</div>
        <div style="font-size:12px;color:var(--text-secondary);display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <div><strong>故事时间：</strong>${escapeHtml(displayDoc.storyTime?.label || `Day ${displayDoc.storyTime?.day ?? 1}`)}</div>
          <div><strong>所在场景：</strong>${escapeHtml(displayDoc.exitAnchor?.locationId || "-")}</div>
          <div><strong>正在进行动作：</strong>${escapeHtml(displayDoc.exitAnchor?.ongoingAction || "-")}</div>
          <div><strong>情绪温度：</strong>${escapeHtml(displayDoc.exitAnchor?.emotionalTone || "-")}</div>
          <div style="grid-column:1 / -1;"><strong>未决悬念钩子：</strong>${escapeHtml(displayDoc.exitAnchor?.unresolvedBeatHook || "-")}</div>
        </div>
      </div>

      <div class="matte-card">
        <div class="matte-card-title">本章新增时序事实 (${facts.length}) 与因果事件 (${events.length})</div>
        ${
          facts.length > 0
            ? facts
                .map(
                  (f) => `
              <div style="padding:6px 0;border-bottom:1px solid var(--border-hairline);font-size:12px;">
                <span class="tabular-nums" style="color:var(--text-muted);">[Ch.${f.validFromChapter} ~ ${f.validToChapter ?? "present"}]</span>
                <strong>${escapeHtml(f.subjectId)}</strong> · <code>${escapeHtml(f.predicate)}</code> → <span>${escapeHtml(JSON.stringify(f.value ?? f.objectEntityId ?? ""))}</span>
              </div>
            `,
                )
                .join("")
            : `<div style="color:var(--text-muted);font-size:12px;">本章无新增状态跃迁</div>`
        }
      </div>
    `;
  }

  // Tab 1: Manuscript Reading & Manual Edit Mode
  if (state.isEditingManuscript) {
    return `
      <div class="manuscript-chapter-kicker">EDITING MANUSCRIPT · 第 ${displayDoc.chapterNumber} 章</div>
      <div style="margin-bottom:12px;">
        <input id="input-edit-chapter-title" class="input-matte" style="font-size:18px;font-weight:600;" value="${escapeHtml(state.editTitleDraft)}" />
      </div>
      <textarea
        id="textarea-edit-chapter-content"
        class="textarea-matte"
        style="min-height:560px;font-size:15.5px;line-height:1.85;font-family:${
          state.proseFontMode === "serif"
            ? "var(--font-prose-serif)"
            : "var(--font-prose-sans)"
        };"
      >${escapeHtml(state.editContentDraft)}</textarea>
    `;
  }

  // Render Prose X-Ray Telemetry Bar if enabled
  const xrayHeaderHtml =
    state.proseXRayEnabled && report
      ? `
    <div class="xray-margin-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
        <span style="font-weight:600;color:var(--text-primary);">
          去 AI 味 X 光体检报告 · AI 味指数:
          <span class="tabular-nums" style="color:${report.aiToneScore <= 15 ? "var(--status-ok)" : "var(--status-warn)"};">
            ${detail.initialAiToneScore !== report.aiToneScore ? `${detail.initialAiToneScore} → ` : ""}${report.aiToneScore}/100
          </span>
        </span>
        <span class="tabular-nums" style="color:var(--text-muted);font-size:11px;">
          口癖 ${report.clicheCount} 处 · 病态量化 ${report.pathologicalNumberCount} 处 · 句长SD ${report.sentenceLengthStdDev} · 单句段 ${Math.round(report.singleSentenceParagraphRatio * 100)}% · 对白 ${Math.round(report.dialogueRatio * 100)}%
        </span>
      </div>
      <div style="color:var(--text-secondary);font-size:11.5px;">${escapeHtml(report.summary)}</div>
      ${
        replacements.length > 0
          ? `
        <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border-hairline);">
          <div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">本章已执行 ${replacements.length} 处局部手术刀替换（正文中已用灰绿虚线标出）：</div>
          ${replacements
            .map(
              (rep) => `
            <div style="font-size:11.5px;margin-top:4px;">
              <span style="color:#B88686;text-decoration:line-through;">${escapeHtml(rep.original)}</span>
              <span style="color:var(--text-muted);"> → </span>
              <span style="color:#88AD99;">${escapeHtml(rep.revised)}</span>
            </div>
          `,
            )
            .join("")}
        </div>
      `
          : ""
      }
    </div>
  `
      : "";

  const paragraphs = String(displayDoc.content || "")
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const renderedParagraphs = paragraphs
    .map((para) => {
      let html = escapeHtml(para);
      if (state.proseXRayEnabled) {
        for (const rep of replacements) {
          if (rep.revised) {
            const escapedRev = escapeHtml(rep.revised);
            if (html.includes(escapedRev)) {
              html = html.replaceAll(
                escapedRev,
                `<span class="xray-surgical-fixed" title="原AI病灶：${escapeHtml(rep.original)}&#10;手术刀原因：${escapeHtml(rep.reason || "消除AI腔调")}">${escapedRev}</span>`,
              );
            }
          }
        }
        if (report?.offendingSpans?.length) {
          for (const span of report.offendingSpans) {
            const escapedOrig = escapeHtml(span.originalText);
            if (escapedOrig && html.includes(escapedOrig)) {
              html = html.replaceAll(
                escapedOrig,
                `<span class="xray-offending-span" title="${escapeHtml(span.diagnostic)}">${escapedOrig}</span>`,
              );
            }
          }
        }
      }
      return `<p>${html}</p>`;
    })
    .join("");

  return `
    <div class="manuscript-chapter-kicker tabular-nums">
      VOLUME ${displayDoc.volumeNumber} · ARC ${escapeHtml(displayDoc.arcId)} · CHAPTER ${String(displayDoc.chapterNumber).padStart(4, "0")} · ${displayDoc.wordCount.toLocaleString()} WORDS ${displayDoc.isStagingDraft ? "· [STAGING DRAFT 未提交草稿]" : ""}
    </div>
    <h1 class="manuscript-chapter-title">第${displayDoc.chapterNumber}章 ${escapeHtml(displayDoc.title)}</h1>
    ${xrayHeaderHtml}
    <article class="manuscript-prose ${state.proseFontMode === "serif" ? "font-serif" : "font-sans"}">
      ${renderedParagraphs}
    </article>
  `;
}

// ============================================================================
// L2-Right: 30% 6-Stage Pipeline Supervisor (Click to Expand to 55% Drawer)
// ============================================================================

function renderStudioPipelineRight() {
  const detail = state.chapterDetail;
  const activeRun =
    state.snapshot?.runs?.activeChapterRun?.chapterNumber ===
    state.selectedChapterNumber
      ? state.snapshot?.runs?.activeChapterRun
      : detail?.latestRun || state.snapshot?.runs?.activeChapterRun;

  const canResumeOrAbort =
    activeRun &&
    activeRun.stage !== "COMMITTED" &&
    activeRun.stage !== "ABORTED" &&
    activeRun.stage !== "SUPERSEDED_BY_AMENDMENT";

  const brief = activeRun?.brief;
  const report = detail?.styleQualityReport || activeRun?.styleQualityReport;
  const audit = activeRun?.auditReport;
  const memProp = activeRun?.memoryProposal;
  const replacements =
    detail?.styleReplacements || activeRun?.styleReplacements || [];

  const effectiveStage =
    activeRun?.stage === "PAUSED" && activeRun?.lastActiveStage
      ? activeRun.lastActiveStage
      : activeRun?.stage;
  const isPausedRun = activeRun?.stage === "PAUSED";

  const stages = [
    {
      key: "planning",
      step: "01",
      title: "导演排戏 (PLANNING)",
      dot:
        brief && !["VALIDATING_BRIEF", "SELECTING_BRIEF"].includes(effectiveStage)
          ? "ok"
          : ["PLANNING_BEAT", "VALIDATING_BRIEF", "SELECTING_BRIEF"].includes(effectiveStage)
            ? isPausedRun
              ? "warn"
              : "running"
            : "",
      summary: brief
        ? `已拆解 ${brief.beats?.scenes?.length || 0} 个场景节拍 · 目标 ${brief.chapterTarget?.targetWordRange?.[0] || 2200}~${brief.chapterTarget?.targetWordRange?.[1] || 2800} 字`
        : isPausedRun && ["PLANNING_BEAT", "VALIDATING_BRIEF", "SELECTING_BRIEF"].includes(effectiveStage)
          ? "已暂停在导演排戏/分镜验收/候选择优阶段，点击【▶ 续跑】继续"
          : "等待导演规划本章戏剧矛盾与场景节拍",
      renderDetail: () => {
        if (!brief) return `<div style="color:var(--text-muted);">尚未生成导演场记单</div>`;
        return `
          <div style="margin-bottom:8px;"><strong>本章核心戏剧问题：</strong>${escapeHtml(brief.beats?.coreProblemToSolve)}</div>
          <div style="margin-bottom:8px;"><strong>节奏目标：</strong>${escapeHtml(brief.chapterTarget?.pacingGoal)}</div>
          ${(brief.beats?.scenes || [])
            .map(
              (s, i) => `
            <div style="padding:8px;background:var(--bg-panel);border:1px solid var(--border-hairline);border-radius:4px;margin-bottom:6px;">
              <div style="font-weight:500;">场景 ${i + 1} (${escapeHtml(s.locationId)}) · 权重 ${s.weightRatio}</div>
              <div style="color:var(--text-secondary);font-size:11.5px;margin-top:3px;">目标：${escapeHtml(s.sceneGoal)}</div>
              <div style="color:var(--text-secondary);font-size:11.5px;">张力：${escapeHtml(s.conflictAndTension)}</div>
              ${
                (s.characterMotivations || []).length > 0
                  ? `<div style="margin-top:4px;font-size:11px;color:var(--text-muted);">
                      ${s.characterMotivations
                        .map(
                          (m) =>
                            `<div>• [${escapeHtml(m.characterName || m.characterId || "角色")}] 目标: ${escapeHtml(m.immediateGoal)}${m.misunderstandingOrBlindspot ? ` | 盲区: ${escapeHtml(m.misunderstandingOrBlindspot)}` : ""}${m.unspokenSubtext ? ` | 潜台词: ${escapeHtml(m.unspokenSubtext)}` : ""}</div>`,
                        )
                        .join("")}
                    </div>`
                  : ""
              }
            </div>
          `,
            )
            .join("")}
        `;
      },
    },
    {
      key: "drafting",
      step: "02",
      title: "写手撰稿 (DRAFTING)",
      dot:
        activeRun?.draft || detail?.chapter
          ? "ok"
          : effectiveStage === "DRAFTING" ||
              effectiveStage === "REVISING" ||
              effectiveStage === "COMPILING_CONTEXT"
            ? isPausedRun
              ? "warn"
              : "running"
            : "",
      summary:
        activeRun?.draft || detail?.chapter
          ? `产出正文 ${(activeRun?.draft?.wordCount || detail?.chapter?.wordCount || 0).toLocaleString()} 字 · 仅暴露受控只读检索工具`
          : isPausedRun &&
              (effectiveStage === "DRAFTING" ||
                effectiveStage === "REVISING" ||
                effectiveStage === "COMPILING_CONTEXT")
            ? `已暂停在 ${effectiveStage} 检查点，点击【▶ 续跑】继续`
            : "等待写手基于自然语言备忘录与2015前真人样文撰稿",
      renderDetail: () => {
        const wCount =
          activeRun?.draft?.wordCount || detail?.chapter?.wordCount || 0;
        const streamText =
          (activeRun && state.streamBufferByRun[activeRun.runId]) || "";
        return `
          <div style="margin-bottom:6px;"><strong>当前稿件字数：</strong><span class="tabular-nums">${wCount.toLocaleString()} 字</span></div>
          <div style="margin-bottom:6px;color:var(--text-secondary);font-size:11.5px;">
            上下文策略：前文严格截断至上章末尾 700 字 + 2015 前经典真人名作节奏锚点，阻断 AI 口癖近亲繁殖。
          </div>
          ${
            streamText
              ? `<pre class="pre-memo" style="max-height:220px;overflow-y:auto;background:var(--bg-panel);padding:8px;border-radius:4px;">${escapeHtml(streamText.slice(-1000))}</pre>`
              : ""
          }
        `;
      },
    },
    {
      key: "style",
      step: "03",
      title: "去AI味扫描与手术刀 (STYLE_EDITING)",
      dot:
        effectiveStage === "RENDERING_STYLE" ||
        effectiveStage === "STYLE_SCANNING" ||
        effectiveStage === "STYLE_EDITING"
          ? isPausedRun
            ? "warn"
            : "running"
          : report
            ? report.aiToneScore <= 15
              ? "ok"
              : "warn"
            : "",
      summary:
        isPausedRun &&
        (effectiveStage === "RENDERING_STYLE" ||
          effectiveStage === "STYLE_SCANNING" ||
          effectiveStage === "STYLE_EDITING")
          ? `已暂停在 ${effectiveStage} 检查点，点击【▶ 续跑】继续`
          : report
            ? `AI 味指数: ${detail?.initialAiToneScore ?? report.aiToneScore} → ${report.aiToneScore}/100 · 口癖 ${report.clicheCount} 处 · 手术刀修文 ${replacements.length} 处`
            : "纯代码扫描口癖/病态数字/句式并执行局部手术刀替换",
      renderDetail: () => {
        if (!report) {
          return `<div style="color:var(--text-muted);">尚未运行纯代码文风度量扫描</div>`;
        }
        const spans = report.offendingSpans || [];
        return `
          <div class="tabular-nums" style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:10px;font-size:11.5px;">
            <div style="padding:6px 8px;background:var(--bg-panel);border-radius:4px;">AI 味总分: <strong>${report.aiToneScore}/100</strong></div>
            <div style="padding:6px 8px;background:var(--bg-panel);border-radius:4px;">高频口癖: <strong>${report.clicheCount} 处</strong></div>
            <div style="padding:6px 8px;background:var(--bg-panel);border-radius:4px;">病态精确数字: <strong>${report.pathologicalNumberCount} 处</strong></div>
            <div style="padding:6px 8px;background:var(--bg-panel);border-radius:4px;">句长标准差: <strong>${report.sentenceLengthStdDev}</strong></div>
            <div style="padding:6px 8px;background:var(--bg-panel);border-radius:4px;">单句成段率: <strong>${Math.round(report.singleSentenceParagraphRatio * 100)}%</strong></div>
            <div style="padding:6px 8px;background:var(--bg-panel);border-radius:4px;">对白占比: <strong>${Math.round(report.dialogueRatio * 100)}%</strong></div>
          </div>
          ${
            replacements.length > 0
              ? `
            <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:6px;">StyleEditor 局部手术刀替换明细 (${replacements.length})：</div>
            ${replacements
              .map(
                (r) => `
              <div class="surgical-diff-item">
                <div class="diff-before">- ${escapeHtml(r.original)}</div>
                <div class="diff-after">+ ${escapeHtml(r.revised)}</div>
                <div class="diff-reason">原因：${escapeHtml(r.reason || "消除AI叙事腔")}</div>
              </div>
            `,
              )
              .join("")}
          `
              : `<div style="font-size:11.5px;color:var(--status-ok);margin-bottom:6px;">✓ 原文纯净度达标，无需执行手术刀替换。</div>`
          }
          ${
            spans.length > 0
              ? `
            <div style="font-size:11.5px;color:var(--text-secondary);margin:8px 0 4px;">残余可疑病灶定位 (${spans.length})：</div>
            ${spans
              .map(
                (sp) => `
              <div style="padding:6px 8px;background:var(--bg-panel);border-left:2px solid var(--status-reject);margin-bottom:4px;font-size:11px;">
                <div><strong>[${escapeHtml(sp.category)}]</strong> ${escapeHtml(sp.diagnostic)}</div>
                <div style="color:var(--text-muted);margin-top:2px;">原句：${escapeHtml(sp.originalText)}</div>
              </div>
            `,
              )
              .join("")}
          `
              : ""
          }
        `;
      },
    },
    {
      key: "auditing",
      step: "04",
      title: "连续性审校 (AUDITING)",
      dot:
        effectiveStage === "AUDITING"
          ? isPausedRun
            ? "warn"
            : "running"
          : audit
            ? audit.verdict === "PASS"
              ? "ok"
              : "reject"
            : "",
      summary:
        isPausedRun && effectiveStage === "AUDITING"
          ? "已暂停在连续性审校检查点，点击【▶ 续跑】继续"
          : audit
            ? `审校裁决: ${audit.verdict} · 违规项 ${audit.violations?.length || 0} 处`
            : "核验人物性格一致性、信息差边界、硬铁律与伏笔指令",
      renderDetail: () => {
        if (!audit) return `<div style="color:var(--text-muted);">尚未生成审校报告</div>`;
        return `
          <div style="margin-bottom:6px;"><strong>裁决结论：</strong><code>${escapeHtml(audit.verdict)}</code></div>
          <div style="margin-bottom:8px;color:var(--text-secondary);font-size:11.5px;">${escapeHtml(audit.summary || "")}</div>
          ${(audit.violations || [])
            .map(
              (v) => `
            <div style="padding:6px 8px;background:var(--bg-panel);border-left:2px solid var(--status-reject);margin-bottom:6px;font-size:11.5px;">
              <div><strong>[${escapeHtml(v.severity)}] ${escapeHtml(v.category)}</strong></div>
              <div style="color:var(--text-secondary);">${escapeHtml(v.description)}</div>
              <div style="color:var(--text-muted);font-size:11px;">修复指令：${escapeHtml(v.fixInstruction)}</div>
            </div>
          `,
            )
            .join("")}
        `;
      },
    },
    {
      key: "extracting",
      step: "05",
      title: "时序记忆抽取 (EXTRACTING)",
      dot:
        effectiveStage === "EXTRACTING_DELTA" ||
        effectiveStage === "VERIFYING_DELTA"
          ? isPausedRun
            ? "warn"
            : "running"
          : memProp || (detail?.factsInChapter?.length ?? 0) > 0
            ? "ok"
            : "",
      summary:
        isPausedRun &&
        (effectiveStage === "EXTRACTING_DELTA" ||
          effectiveStage === "VERIFYING_DELTA")
          ? `已暂停在 ${effectiveStage} 检查点，点击【▶ 续跑】继续`
          : memProp
            ? `抽取 ${memProp.factTransitions?.length || 0} 条时序事实变迁 · ${memProp.foreshadowingUpdates?.length || 0} 条伏笔更新`
            : detail?.factsInChapter
              ? `已落库 ${detail.factsInChapter.length} 条本章时序事实与 ${detail.eventsInChapter?.length || 0} 个因果事件`
              : "抽取 [validFrom, validTo] 时序状态变迁与伏笔账本增量",
      renderDetail: () => {
        const facts =
          memProp?.factTransitions || detail?.factsInChapter || [];
        return `
          <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:6px;">
            通过确定性 Verifier 校验单值互斥谓词、防战力膨胀跨度与原文证据引用（Evidence Quote）：
          </div>
          ${
            facts.length > 0
              ? facts
                  .map(
                    (f) => `
                <div style="padding:6px 8px;background:var(--bg-panel);border-radius:4px;margin-bottom:4px;font-size:11.5px;">
                  <strong>${escapeHtml(f.subjectId)}</strong> · <code>${escapeHtml(f.predicate)}</code> → ${escapeHtml(JSON.stringify(f.value ?? f.objectEntityId ?? ""))}
                </div>
              `,
                  )
                  .join("")
              : `<div style="color:var(--text-muted);font-size:11.5px;">无状态跃迁记录</div>`
          }
        `;
      },
    },
    {
      key: "committed",
      step: "06",
      title: "ACID 原子落库与 Outbox (COMMITTED)",
      dot: detail?.chapter || activeRun?.stage === "COMMITTED" ? "ok" : "",
      summary: detail?.chapter
        ? `已原子提交 SQLite WAL · SHA256 ${detail.chapter.contentHash.slice(0, 10)}...`
        : "单写者 ACID 事务落库并向 .nove/exports 投影 Markdown",
      renderDetail: () => {
        if (!detail?.chapter) {
          return `<div style="color:var(--text-muted);">当前章节尚未提交至正式库</div>`;
        }
        return `
          <div class="tabular-nums" style="font-size:11.5px;color:var(--text-secondary);line-height:1.8;">
            <div><strong>章节序号：</strong>第 ${detail.chapter.chapterNumber} 章</div>
            <div><strong>内容哈希：</strong><code>${escapeHtml(detail.chapter.contentHash.slice(0, 24))}...</code></div>
            <div><strong>导出路径：</strong><code>chapters/chapter-${String(detail.chapter.chapterNumber).padStart(4, "0")}.md</code></div>
          </div>
        `;
      },
    },
  ];

  return `
    <aside class="l2-right-pipeline ${state.pipelineDrawerExpanded ? "expanded" : ""}">
      <div class="panel-header">
        <span>单章 6 阶隔离流水线督导 ${activeRun ? `(Ch.${activeRun.chapterNumber})` : ""}</span>
        <div style="display:flex;align-items:center;gap:4px;">
          ${
            canResumeOrAbort
              ? `
            <button class="btn btn-primary" id="btn-resume-chapter-run" data-run-id="${escapeHtml(activeRun.runId)}" style="height:22px;padding:0 6px;font-size:11px;">
              ▶ 续跑
            </button>
            <button class="btn" id="btn-abort-chapter-run" data-run-id="${escapeHtml(activeRun.runId)}" style="height:22px;padding:0 6px;font-size:11px;">
              ✕ 放弃
            </button>
          `
              : ""
          }
          <button class="btn" id="btn-toggle-pipeline-drawer" style="height:22px;padding:0 7px;font-size:11px;">
            ${state.pipelineDrawerExpanded ? "收起窄栏 (30%) →" : "← 展开详情 (55%)"}
          </button>
        </div>
      </div>

      <div class="pipeline-scroll">
        ${stages
          .map((st) => {
            const isSelected = state.selectedPipelineStageKey === st.key;
            const showDetail = state.pipelineDrawerExpanded && isSelected;
            return `
              <div
                class="stage-card ${isSelected ? "active-stage" : ""}"
                role="button"
                tabindex="0"
                data-pipeline-stage="${st.key}"
              >
                <div class="stage-card-header">
                  <div class="stage-card-title">
                    <span class="dot ${st.dot}"></span>
                    <span>${escapeHtml(st.title)}</span>
                  </div>
                  <span class="stage-card-step">STAGE ${st.step}</span>
                </div>
                <div class="stage-card-summary">${escapeHtml(st.summary)}</div>
                ${
                  showDetail
                    ? `<div class="stage-card-detail">${st.renderDetail()}</div>`
                    : ""
                }
              </div>
            `;
          })
          .join("")}
      </div>
    </aside>
  `;
}

// ============================================================================
// Workspace 2: Blueprint (Genesis & Mid-Book Amendment + Conflict Radar)
// ============================================================================

function renderBlueprintWorkspace() {
  const runs = state.snapshot?.runs?.blueprintRuns || [];
  const currentRun =
    runs.find((r) => r.runId === state.selectedBlueprintRunId) ||
    state.snapshot?.runs?.activeBlueprintRun ||
    runs[0];

  const intentDelta = currentRun?.intentDelta;
  const draft = currentRun?.crystallizedDraft;
  const conflictReport = currentRun?.conflictReport;
  const isRunOpen =
    currentRun &&
    currentRun.stage !== "COMMITTED" &&
    currentRun.stage !== "ABORTED";

  return `
    <!-- L2-Left: Blueprint & Amendment History -->
    <aside class="l2-left-tree">
      <div class="panel-header">
        <span>立项与变轨时间线 (${runs.length})</span>
        <div style="display:flex;gap:4px;">
          <button class="btn" id="btn-new-blueprint-run" style="height:22px;padding:0 6px;font-size:11px;" title="开启创世立项或中途改纲">+ 发起变轨</button>
        </div>
      </div>
      <div class="chapter-list-scroll">
        ${
          runs.length > 0
            ? runs
                .map((r) => {
                  const isSel = currentRun && r.runId === currentRun.runId;
                  return `
                    <button class="chapter-tree-item ${isSel ? "active" : ""}" data-select-blueprint="${escapeHtml(r.runId)}">
                      <div class="chapter-item-top">
                        <span class="chapter-item-num">${r.mode === "genesis" ? "GENESIS 创世" : `AMEND 变轨 @Ch.${r.baseChapter}`}</span>
                        <span class="dot ${r.stage === "COMMITTED" ? "ok" : r.stage === "ABORTED" ? "reject" : "warn"}"></span>
                      </div>
                      <div class="chapter-item-title">${escapeHtml(r.stage)}</div>
                      <div class="chapter-item-meta">
                        <span>${r.dialogueHistory?.length || 0} 轮对话</span>
                        <span>${escapeHtml(r.triggerSource)}</span>
                      </div>
                    </button>
                  `;
                })
                .join("")
            : `<div style="padding:16px;color:var(--text-muted);font-size:12px;">尚无立项或中途改纲记录，点击右上角【+ 发起变轨】开启苏格拉底引导。</div>`
        }
      </div>
    </aside>

    <!-- L2-Center: Socratic Ideation Dialogue, Intent Delta & Crystallized Blueprint -->
    <section class="l2-center-manuscript" style="padding:18px;overflow-y:auto;">
      ${
        currentRun
          ? `
        <div style="max-width:780px;margin:0 auto;display:flex;flex-direction:column;gap:14px;">
          <div class="matte-card">
            <div class="matte-card-title">
              <span>${currentRun.mode === "genesis" ? "创世立项引导 (Genesis Ideation)" : `中途改纲与设定变轨 (Amendment @ 第 ${currentRun.baseChapter} 章)`}</span>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="pill"><span class="dot ${currentRun.stage === "COMMITTED" ? "ok" : "warn"}"></span> ${escapeHtml(currentRun.stage)}</span>
                ${
                  isRunOpen
                    ? `<button class="btn" id="btn-abort-blueprint" style="height:24px;font-size:11px;">✕ 中止并解锁</button>`
                    : ""
                }
              </div>
            </div>
            <div style="font-size:12px;color:var(--text-secondary);">
              发掘“为了这盘醋包的饺子”，将模糊脑洞或编辑修改意见转化为结构化设定增量（AuthorIntentDelta），并强制对照前文检验冲突。
            </div>
          </div>

          <!-- Proposal-First Pitches (v2) -->
          ${
            currentRun.pitchOptions && currentRun.pitchOptions.length > 0
              ? `
            <div class="matte-card">
              <div class="matte-card-title">
                <span>全提案制候选方案 (Proposal-First Pitches · 选定后自动展开并过三道硬门禁)</span>
                ${currentRun.selectedPitchId ? `<span class="pill"><span class="dot ok"></span>已选: ${escapeHtml(currentRun.selectedPitchId)}</span>` : ""}
              </div>
              <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;">
                ${currentRun.pitchOptions
                  .map(
                    (p) => `
                  <div style="padding:10px;background:var(--bg-canvas);border:1px solid ${currentRun.selectedPitchId === p.pitchId ? "var(--status-ok)" : "var(--border-hairline)"};border-radius:4px;display:flex;flex-direction:column;gap:6px;font-size:12px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                      <strong>${escapeHtml(p.title)}</strong>
                      ${p.recommended ? `<span class="pill">推荐</span>` : ""}
                    </div>
                    <div style="color:var(--text-primary);">${escapeHtml(p.logline)}</div>
                    <div style="color:var(--text-secondary);font-size:11.5px;">情绪承诺：${escapeHtml(p.coreEmotionalPayoff)}</div>
                    <div style="color:var(--text-muted);font-size:11px;">人物化学反应：${escapeHtml(p.leadDynamic)}</div>
                    <div style="color:var(--text-muted);font-size:11px;">AI自由发挥亮点：${escapeHtml((p.embellishmentHighlights || []).join("；") || "-")}</div>
                    ${
                      isRunOpen
                        ? `<button class="btn ${p.recommended ? "btn-primary" : ""}" data-select-pitch="${escapeHtml(p.pitchId)}" style="margin-top:auto;">选定此方案并展开预演</button>`
                        : ""
                    }
                  </div>
                `,
                  )
                  .join("")}
              </div>
            </div>
          `
              : ""
          }

          <!-- GenesisSlotGate & Dry-Run Outline Gate Cards -->
          ${
            currentRun.slotGateReport || currentRun.dryRunReport
              ? `
            <div class="matte-card">
              <div class="matte-card-title">
                <span>v2 确定性门禁体检单 (SlotGate & Outline Dry-Run)</span>
              </div>
              ${
                currentRun.slotGateReport
                  ? `
                <div style="font-size:11.5px;margin-bottom:8px;">
                  <strong>槽位硬门禁 (${currentRun.slotGateReport.passed ? "通过" : "未通过"})：</strong>
                  ${currentRun.slotGateReport.checks
                    .map(
                      (c) => `<div style="color:${c.passed ? "var(--text-secondary)" : "var(--status-reject)"};">${c.passed ? "✓" : "✕"} ${escapeHtml(c.label)}：${escapeHtml(c.detail)}</div>`,
                    )
                    .join("")}
                </div>
              `
                  : ""
              }
              ${
                currentRun.dryRunReport
                  ? `
                <div style="font-size:11.5px;padding-top:8px;border-top:1px solid var(--border-hairline);">
                  <strong>大纲预演 (${currentRun.dryRunReport.passed ? "通过" : "未通过"} · 轮次 ${currentRun.dryRunReport.attempts})：</strong>
                  <div>检查章数：${currentRun.dryRunReport.totalChaptersChecked} 章 | 独立舞台数：${currentRun.dryRunReport.distinctStagesCount} | 不可逆变化率：${Math.round(currentRun.dryRunReport.irreversibleDeltaRatio * 100)}% | 双主角互动占比：${Math.round(currentRun.dryRunReport.leadInteractionRatio * 100)}%</div>
                </div>
              `
                  : ""
              }
            </div>
          `
              : ""
          }

          <!-- Sample Prose Gate Card -->
          ${
            currentRun.sampleProse
              ? `
            <div class="matte-card">
              <div class="matte-card-title">
                <span>试笔高光样章校准 (${escapeHtml(currentRun.sampleProse.sceneTitle)} · ${currentRun.sampleProse.wordCount}字 · AI味 ${currentRun.sampleProse.aiToneScore}/100)</span>
              </div>
              <pre class="pre-memo" style="max-height:220px;overflow-y:auto;font-size:12.5px;margin-bottom:8px;">${escapeHtml(currentRun.sampleProse.content)}</pre>
              ${
                isRunOpen
                  ? `
                <div style="display:flex;gap:6px;">
                  <input id="input-sample-feedback" class="input-matte" placeholder="样章手感不满意？输入调整要求（如：女主别太冷，多点嘴硬心软）..." />
                  <button class="btn" id="btn-revise-sample-prose">按意见重写样章</button>
                </div>
              `
                  : ""
              }
            </div>
          `
              : ""
          }

          <!-- Dialogue Turns -->
          <div class="matte-card">
            <div class="matte-card-title">启发式引导对话记录 (${currentRun.dialogueHistory?.length || 0} 轮)</div>
            <div style="display:flex;flex-direction:column;gap:10px;max-height:280px;overflow-y:auto;margin-bottom:12px;">
              ${(currentRun.dialogueHistory || [])
                .map(
                  (turn) => `
                <div style="padding:9px 12px;background:var(--bg-canvas);border:1px solid var(--border-hairline);border-radius:4px;">
                  <div style="font-size:11px;color:var(--text-muted);margin-bottom:4px;">
                    ${turn.role === "agent" ? "IdeationAgent (主创引导)" : turn.role === "editor" ? "编辑整改指令" : "作者脑洞输入"}
                  </div>
                  <div style="font-size:12.5px;line-height:1.65;white-space:pre-wrap;">${escapeHtml(turn.content)}</div>
                </div>
              `,
                )
                .join("")}
            </div>

            ${
              isRunOpen
                ? `
              <div style="display:flex;gap:8px;align-items:center;">
                <select id="select-blueprint-role" class="select-matte" style="width:110px;" aria-label="发言角色">
                  <option value="author" ${state.blueprintRole === "author" ? "selected" : ""}>作者脑洞</option>
                  <option value="editor" ${state.blueprintRole === "editor" ? "selected" : ""}>编辑改纲</option>
                </select>
                <input id="input-blueprint-turn" class="input-matte" placeholder="补充你的脑洞、核心名场面“醋点”或编辑修改要求..." value="${escapeHtml(state.blueprintInputText)}" />
                <button class="btn" id="btn-submit-blueprint-turn">发送对话</button>
                <button class="btn btn-primary" id="btn-crystallize-blueprint">凝结设定并重审冲突</button>
              </div>
            `
                : ""
            }
          </div>

          <!-- Real-Time AuthorIntentDelta Card -->
          ${
            intentDelta
              ? `
            <div class="matte-card">
              <div class="matte-card-title">
                <span>实时捕捉的创作意图增量 (AuthorIntentDelta)</span>
                <span class="pill"><span class="dot ${intentDelta.readyToCrystallize ? "ok" : "warn"}"></span>${intentDelta.readyToCrystallize ? "信息充足可结晶" : "建议继续补充"}</span>
              </div>
              <div style="font-size:12px;color:var(--text-secondary);line-height:1.75;">
                <div><strong>已捕捉醋点 (Core Hooks)：</strong>${escapeHtml((intentDelta.coreHooks || []).join("；") || "-")}</div>
                <div><strong>承重墙规则 (Load-Bearing Rules)：</strong>${escapeHtml((intentDelta.loadBearingRules || []).join("；") || "-")}</div>
                <div><strong>创作禁区 (Taboos)：</strong>${escapeHtml((intentDelta.taboos || []).join("；") || "-")}</div>
                ${
                  (intentDelta.openQuestionsForAuthor || []).length > 0
                    ? `
                  <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border-hairline);">
                    <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:4px;">引导追问（点击问题可快捷带入输入框）：</div>
                    ${intentDelta.openQuestionsForAuthor
                      .map(
                        (q) =>
                          `<button class="btn" data-fill-question="${escapeHtml(q)}" style="margin:2px 4px 2px 0;height:auto;padding:4px 8px;text-align:left;white-space:normal;">• ${escapeHtml(q)}</button>`,
                      )
                      .join("")}
                  </div>
                `
                    : ""
                }
              </div>
            </div>
          `
              : ""
          }

          <!-- Crystallized Blueprint Draft -->
          ${
            draft
              ? `
            <div class="matte-card">
              <div class="matte-card-title">已结晶设定与大纲草案 (Crystallized Blueprint Draft · 生效自第 ${draft.effectiveFromChapter} 章)</div>
              <div style="font-size:12px;color:var(--text-secondary);line-height:1.75;">
                <div><strong>核心母题：</strong>${escapeHtml(draft.bookRoadmap?.coreTheme)}</div>
                <div><strong>终局愿景：</strong>${escapeHtml(draft.bookRoadmap?.endgameVision)}</div>
                <div><strong>核心醋点：</strong>${escapeHtml((draft.authorProfile?.coreHooks || []).join("；"))}</div>
                <div><strong>世界底层法则：</strong>${escapeHtml((draft.constitution?.worldLaws || []).join("；"))}</div>
                <div><strong>防膨胀尺度标尺：</strong>${escapeHtml((draft.constitution?.scaleAnchors || []).join("；"))}</div>
                <div><strong>种子实体 (${draft.seedEntities?.length || 0})：</strong>${escapeHtml((draft.seedEntities || []).map((e) => e.canonicalName).join("、"))}</div>
                <div><strong>种子伏笔 (${draft.seedForeshadowing?.length || 0})：</strong>${escapeHtml((draft.seedForeshadowing || []).map((f) => f.title).join("；"))}</div>
              </div>
            </div>
          `
              : ""
          }
        </div>
      `
          : `
            <div class="matte-card" style="max-width:680px;margin:20px auto;">
              <div class="matte-card-title">全提案制立项入口 (Proposal-First Genesis)</div>
              <div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;line-height:1.6;">
                输入一句话脑洞、核心人物设定或题材关键词（也可留空直接由主创引擎提案）。系统将采用言情默认节拍包 <code>romance_v1</code> 生成 3 组差异化方案，并强制通过槽位门禁、样章试笔与大纲预演。
              </div>
              <textarea id="input-genesis-seed" class="textarea-matte" rows="4" placeholder="例如：破产重组女法务被迫与当年甩掉她的冷峻投行男主共事，从会议室针锋相对到雨夜故障电梯心防松动……">${escapeHtml(state.blueprintInputText)}</textarea>
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
                <button class="btn" id="btn-start-autopilot-genesis">全自动压测一键立项 (autopilot_test)</button>
                <button class="btn btn-primary" id="btn-start-proposal-genesis">生成 3 组提案方案 (proposal_first)</button>
              </div>
            </div>
          `
      }
    </section>

    <!-- L2-Right: Canon Conflict Radar (CanonReAuditor) with All 3 Resolution Choices -->
    <aside class="l2-right-pipeline" style="max-width:390px;">
      <div class="panel-header">
        <span>前文铁律冲突雷达 (CanonReAuditor)</span>
      </div>
      <div class="pipeline-scroll">
        ${
          conflictReport
            ? `
          <div class="matte-card">
            <div class="matte-card-title">
              <span>前文冲突扫描报告</span>
              <span class="dot ${!conflictReport.compatible ? "reject" : "ok"}"></span>
            </div>
            <div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px;">
              ${conflictReport.compatible ? "当前设定草案与已落库正典完全兼容。" : `检测到 ${(conflictReport.items || []).length} 项前文冲突，推荐策略: ${escapeHtml(conflictReport.recommendedResolution || "diegetic_bridge")}`}
            </div>
            ${
              (conflictReport.items || []).length > 0
                ? conflictReport.items
                    .map(
                      (c) => `
                  <div style="padding:8px;background:var(--bg-canvas);border:1px solid var(--border-hairline);border-left:2px solid var(--status-reject);border-radius:4px;margin-bottom:8px;font-size:11.5px;">
                    <div><strong>[${escapeHtml(c.severity)}] Ch.${c.conflictingChapter} · ${escapeHtml(c.category)}</strong></div>
                    <div style="color:var(--text-secondary);margin:4px 0;">${escapeHtml(c.description)}</div>
                    <div style="color:var(--text-muted);font-size:11px;">原文证据：${escapeHtml(c.evidenceQuote)}</div>
                  </div>
                `,
                    )
                    .join("")
                : `<div style="font-size:12px;color:var(--status-ok);">✓ 未检测到与已落库章节的硬事实冲突。</div>`
            }

            ${
              isRunOpen
                ? `
              <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-hairline);display:flex;flex-direction:column;gap:10px;">
                <div style="font-size:11.5px;font-weight:600;color:var(--text-primary);">三种法定冲突排雷裁决出口：</div>

                <!-- Choice A: Revise Proposal -->
                <div style="padding:8px;background:var(--bg-canvas);border:1px solid var(--border-hairline);border-radius:4px;">
                  <div style="font-size:11.5px;margin-bottom:4px;">方案 A：微调本次脑洞提案 (revise_proposal)</div>
                  <div style="display:flex;gap:4px;">
                    <input id="input-conflict-revise" class="input-matte" placeholder="输入对新提案的修正说明..." value="${escapeHtml(state.conflictReviseText)}" />
                    <button class="btn" id="btn-resolve-revise-proposal">应用A</button>
                  </div>
                </div>

                <!-- Choice B: Diegetic Bridge -->
                <div style="padding:8px;background:var(--bg-canvas);border:1px solid var(--border-hairline);border-radius:4px;">
                  <div style="font-size:11.5px;margin-bottom:4px;">方案 B：安排后续剧情圆场桥段 (diegetic_bridge)</div>
                  <div style="display:flex;gap:4px;">
                    <input id="input-conflict-bridge" class="input-matte" value="${escapeHtml(state.conflictBridgeText)}" />
                    <button class="btn" id="btn-resolve-diegetic-bridge">应用B</button>
                  </div>
                </div>

                <!-- Choice C: Controlled Rewind -->
                <div style="padding:8px;background:var(--bg-canvas);border:1px solid var(--border-hairline);border-radius:4px;">
                  <div style="font-size:11.5px;margin-bottom:4px;">方案 C：带快照归档受控回滚至第 X 章</div>
                  <div style="display:flex;gap:4px;align-items:center;">
                    <span style="font-size:11px;color:var(--text-muted);">回滚至Ch.</span>
                    <input id="input-conflict-rewind-ch" type="number" min="0" class="input-matte tabular-nums" style="width:65px;" value="${state.conflictRewindChapter}" />
                    <button class="btn" id="btn-resolve-controlled-rewind">执行回滚C</button>
                  </div>
                </div>

                <button class="btn btn-primary" id="btn-approve-blueprint" ${
                  !conflictReport.compatible &&
                  currentRun.stage === "RESOLVING_CONFLICT"
                    ? "disabled"
                    : ""
                }>
                  ✓ 主创签字确认并 ACID 落库生效
                </button>
              </div>
            `
                : ""
            }
          </div>
        `
            : `<div class="matte-card" style="color:var(--text-muted);font-size:12px;">点击中间栏【凝结设定并重审冲突】后，此处将展示与已落库 1..N 章的冲突扫描结果与 A/B/C 三种排雷出口。</div>`
        }
      </div>
    </aside>
  `;
}

// ============================================================================
// Workspace 3: Codex & Chapter Time-Machine Scrubber (6 Full Sub-Tabs)
// ============================================================================

function renderCodexWorkspace() {
  const codex = state.snapshot?.codex;
  const maxCh = Math.max(0, codex?.latestCommittedChapter ?? 0);
  const currentAtCh =
    state.timeMachineChapter !== null
      ? state.timeMachineChapter
      : codex?.asOfChapter ?? maxCh;

  return `
    <div class="codex-layout">
      <!-- Top Bar: Chapter Time-Machine Scrubber -->
      <div class="time-machine-bar">
        <div style="display:flex;align-items:center;gap:10px;">
          <span style="font-weight:600;color:var(--text-primary);">章节时光机切面 (Time-Machine)</span>
          <span class="pill tabular-nums">
            <span class="dot ok"></span>
            <span>${currentAtCh === 0 ? "第 0 章 (创世立项初态)" : `截至第 ${currentAtCh} 章结束时的世界状态`}</span>
          </span>
        </div>

        <div class="time-slider-wrap">
          <span class="tabular-nums" style="font-size:11px;color:var(--text-muted);">Ch.0 (初态)</span>
          <input
            type="range"
            id="slider-time-machine"
            class="time-slider"
            min="0"
            max="${maxCh}"
            value="${Math.min(maxCh, Math.max(0, currentAtCh))}"
          />
          <span class="tabular-nums" style="font-size:11px;color:var(--text-muted);">Ch.${maxCh} (最新)</span>
        </div>

        <div class="tab-group">
          <button class="tab-btn ${state.codexSubTab === "entities" ? "active" : ""}" data-codex-tab="entities">
            实体与时序关系 (${codex?.entities?.length || 0})
          </button>
          <button class="tab-btn ${state.codexSubTab === "foreshadowing" ? "active" : ""}" data-codex-tab="foreshadowing">
            伏笔账本 (${codex?.foreshadowing?.length || 0})
          </button>
          <button class="tab-btn ${state.codexSubTab === "timeline" ? "active" : ""}" data-codex-tab="timeline">
            因果事件时间线 (${codex?.timelineEvents?.length || 0})
          </button>
          <button class="tab-btn ${state.codexSubTab === "scale" ? "active" : ""}" data-codex-tab="scale">
            尺度与防膨胀
          </button>
          <button class="tab-btn ${state.codexSubTab === "roadmap" ? "active" : ""}" data-codex-tab="roadmap">
            大纲与卷幕蓝图
          </button>
          <button class="tab-btn ${state.codexSubTab === "wiki" ? "active" : ""}" data-codex-tab="wiki">
            常驻索引与 Wiki
          </button>
        </div>
      </div>

      <!-- Codex Sub-Tab Body -->
      <div class="codex-grid">
        ${renderCodexSubTabBody(codex, currentAtCh)}
      </div>
    </div>
  `;
}

function renderCodexSubTabBody(codex, currentAtCh) {
  if (!codex) return "";

  if (state.codexSubTab === "entities") {
    const entities = codex.entities || [];
    const activeFacts = codex.temporalFacts || [];
    const allFacts = codex.allTemporalFacts || [];

    return entities
      .map((ent) => {
        const entActiveFacts = activeFacts.filter((f) => f.subjectId === ent.id);
        const entHistoryFacts = allFacts.filter((f) => f.subjectId === ent.id);
        const closedCount = Math.max(0, entHistoryFacts.length - entActiveFacts.length);
        return `
          <div class="matte-card">
            <div class="matte-card-title">
              <span>${escapeHtml(ent.canonicalName)} <span style="font-size:11px;color:var(--text-muted);font-weight:400;">(${escapeHtml(ent.type)} · ${escapeHtml(ent.tier)})</span></span>
              <span class="pill"><span class="dot ${ent.lifecycle === "active" ? "ok" : ""}"></span>${escapeHtml(ent.lifecycle)}</span>
            </div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:8px;">
              首次出场: 第 ${ent.firstSeenChapter} 章 · 最近活跃: 第 ${ent.lastSeenChapter} 章
              ${ent.briefCard ? `<div style="margin-top:3px;color:var(--text-muted);">${escapeHtml(ent.briefCard)}</div>` : ""}
            </div>
            <div style="font-size:11.5px;font-weight:500;color:var(--text-primary);margin-bottom:4px;">
              截至第 ${currentAtCh} 章生效中的状态 (${entActiveFacts.length})：
            </div>
            ${
              entActiveFacts.length > 0
                ? entActiveFacts
                    .map(
                      (f) => `
                  <div style="padding:5px 7px;background:var(--bg-canvas);border-radius:4px;margin-bottom:4px;font-size:11.5px;">
                    <code>${escapeHtml(f.predicate)}</code>: <strong>${escapeHtml(JSON.stringify(f.value ?? f.objectEntityId ?? ""))}</strong>
                    <span class="tabular-nums" style="color:var(--text-muted);font-size:10.5px;float:right;">[Ch.${f.validFromChapter}~${f.validToChapter ?? "今"}]</span>
                  </div>
                `,
                    )
                    .join("")
                : `<div style="color:var(--text-muted);font-size:11.5px;">该时间切面下无活跃状态事实</div>`
            }
            <div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--border-hairline);display:flex;align-items:center;justify-content:space-between;">
              <span style="font-size:11px;color:var(--text-muted);">
                ${closedCount > 0 ? `含 ${closedCount} 条已关闭旧窗口事实` : `共 ${entHistoryFacts.length} 条时序记录`}
              </span>
              <button class="btn" data-inspect-entity="${escapeHtml(ent.id)}" style="height:22px;padding:0 8px;font-size:11px;">
                查看全书变迁史与证据 →
              </button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  if (state.codexSubTab === "foreshadowing") {
    const list = codex.foreshadowing || [];
    const alerts = codex.dormantAlerts || [];
    return `
      ${
        alerts.length > 0
          ? `
        <div class="matte-card" style="grid-column:1 / -1;border-left:2px solid var(--status-warn);">
          <div class="matte-card-title">超期沉睡伏笔告警 (${alerts.length})</div>
          ${alerts
            .map(
              (a) => `
            <div style="font-size:12px;color:var(--text-secondary);margin-bottom:4px;">
              • <strong>${escapeHtml(a.title)}</strong> (埋于第 ${a.plantedChapter} 章，已连续 ${a.chaptersSinceLastUpdate} 章未触及) — ${escapeHtml(a.recommendation)}
            </div>
          `,
            )
            .join("")}
        </div>
      `
          : ""
      }
      ${list
        .map(
          (f) => `
        <div class="matte-card">
          <div class="matte-card-title">
            <span>${escapeHtml(f.title)}</span>
            <span class="pill"><span class="dot ${f.status === "paid_off" ? "ok" : "warn"}"></span>${escapeHtml(f.status)}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">${escapeHtml(f.plantedSummary)}</div>
          <div class="tabular-nums" style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">
            埋笔: 第 ${f.plantedChapter} 章 · 预期回收窗口: 第 ${f.expectedPayoffMinChapter ?? "?"} ~ ${f.expectedPayoffMaxChapter ?? "?"} 章 · 优先级: ${escapeHtml(f.priority)}
          </div>
          ${
            (f.updates || []).length > 0
              ? `
            <div style="padding-top:6px;border-top:1px solid var(--border-hairline);font-size:11px;color:var(--text-secondary);">
              <div style="color:var(--text-muted);margin-bottom:3px;">推进与回收轨迹 (${f.updates.length})：</div>
              ${f.updates
                .map(
                  (u) =>
                    `<div style="margin-bottom:3px;">• [Ch.${u.chapter} → ${escapeHtml(u.statusAfter)}] ${escapeHtml(u.note)}</div>`,
                )
                .join("")}
            </div>
          `
              : ""
          }
        </div>
      `,
        )
        .join("")}
    `;
  }

  if (state.codexSubTab === "timeline") {
    const events = codex.timelineEvents || [];
    if (events.length === 0) {
      return `<div class="matte-card" style="grid-column:1 / -1;color:var(--text-muted);">当前时间切面（截至第 ${currentAtCh} 章）尚无已记录的因果时间线事件。</div>`;
    }
    return events
      .map(
        (ev) => `
      <div class="matte-card">
        <div class="matte-card-title">
          <span class="tabular-nums">第 ${ev.chapter} 章 · ${escapeHtml(ev.storyTime?.label || `Day ${ev.storyTime?.day ?? 1}`)}</span>
          <span class="pill tabular-nums">权重 W${ev.weight}</span>
        </div>
        <div style="font-size:12.5px;color:var(--text-primary);margin-bottom:8px;line-height:1.6;">
          ${escapeHtml(ev.summary)}
        </div>
        <div style="font-size:11px;color:var(--text-muted);">
          涉及实体: ${escapeHtml((ev.participantIds || []).join("、") || "-")}
          ${ev.locationId ? ` · 地点: ${escapeHtml(ev.locationId)}` : ""}
          ${(ev.facetTargetKeys || []).length > 0 ? ` · 触发属性刻度: ${escapeHtml(ev.facetTargetKeys.join(", "))}` : ""}
        </div>
      </div>
    `,
      )
      .join("");
  }

  if (state.codexSubTab === "scale") {
    const c = codex.constitution;
    const facets = codex.facetRegistry || [];
    const scaleAlerts = codex.scaleAlerts || [];
    return `
      ${
        scaleAlerts.length > 0
          ? `
        <div class="matte-card" style="grid-column:1 / -1;border-left:2px solid var(--status-warn);">
          <div class="matte-card-title">尺度与战力膨胀巡检告警 (${scaleAlerts.length})</div>
          ${scaleAlerts.map((a) => `<div style="font-size:12px;color:var(--text-secondary);">• ${escapeHtml(a)}</div>`).join("")}
        </div>
      `
          : ""
      }
      <div class="matte-card">
        <div class="matte-card-title">全书尺度与破坏力天花板标尺 (Scale Anchors)</div>
        ${(c?.scaleAnchors || [])
          .map(
            (s) =>
              `<div style="font-size:12px;color:var(--text-secondary);padding:4px 0;border-bottom:1px solid var(--border-hairline);">• ${escapeHtml(s)}</div>`,
          )
          .join("")}
      </div>
      ${facets
        .map(
          (f) => `
        <div class="matte-card">
          <div class="matte-card-title">
            <span>动态属性刻度: ${escapeHtml(f.label)} (<code>${escapeHtml(f.facetKey)}</code>)</span>
            <span class="pill">${escapeHtml(f.valueType)}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;">${escapeHtml(f.description)}</div>
          ${
            f.orderedValues?.length
              ? `<div style="font-size:11.5px;color:var(--text-primary);background:var(--bg-canvas);padding:8px;border-radius:4px;">序列: ${escapeHtml(f.orderedValues.join(" → "))}</div>`
              : ""
          }
          ${
            f.scaleGovernance
              ? `<div style="margin-top:8px;font-size:11px;color:var(--text-muted);">
                  全书硬顶: ${escapeHtml(String(f.scaleGovernance.globalCeiling ?? "无"))} · 单幕最大跨度: ${escapeHtml(String(f.scaleGovernance.maxDeltaPerArc ?? 1))}
                </div>`
              : ""
          }
        </div>
      `,
        )
        .join("")}
    `;
  }

  if (state.codexSubTab === "roadmap") {
    const roadmap = codex.bookRoadmap;
    const volumes = codex.volumePlans || [];
    const arcs = codex.arcPlans || [];
    const bridges = codex.pendingBridges || [];
    const snapshots = codex.canonSnapshots || [];

    return `
      <div class="matte-card" style="grid-column:1 / -1;">
        <div class="matte-card-title">全书宏观蓝图 (“远粗近细” Book Roadmap)</div>
        <div style="font-size:12px;color:var(--text-secondary);line-height:1.75;">
          <div><strong>核心母题：</strong>${escapeHtml(roadmap?.coreTheme || "-")}</div>
          <div><strong>终局愿景：</strong>${escapeHtml(roadmap?.endgameVision || "-")}</div>
          <div><strong>核心谜团：</strong>${escapeHtml((roadmap?.majorMysteries || []).join("；") || "-")}</div>
        </div>
      </div>

      ${volumes
        .map(
          (v) => `
        <div class="matte-card">
          <div class="matte-card-title">
            <span>第 ${v.volumeNumber} 卷：${escapeHtml(v.title)}</span>
            <span class="pill tabular-nums">Ch.${v.chapterRange[0]}~${v.chapterRange[1]}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);line-height:1.65;">
            <div><strong>卷核心冲突：</strong>${escapeHtml(v.coreConflict)}</div>
            <div><strong>高潮目标：</strong>${escapeHtml(v.climaxTarget)}</div>
            <div style="margin-top:4px;font-size:11px;color:var(--text-muted);">卷级属性封顶锁：${escapeHtml(JSON.stringify(v.facetCaps || {}))}</div>
          </div>
        </div>
      `,
        )
        .join("")}

      ${arcs
        .map(
          (a) => `
        <div class="matte-card">
          <div class="matte-card-title">
            <span>幕计划 ${escapeHtml(a.arcId)}：${escapeHtml(a.title)}</span>
            <span class="pill tabular-nums">Ch.${a.chapterRange[0]}~${a.chapterRange[1]}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);line-height:1.65;">
            <div><strong>本幕戏剧任务：</strong>${escapeHtml(a.coreProblem)}</div>
            <div><strong>出口目标：</strong>${escapeHtml(a.exitGoal)}</div>
          </div>
        </div>
      `,
        )
        .join("")}

      ${
        bridges.length > 0 || snapshots.length > 0
          ? `
        <div class="matte-card" style="grid-column:1 / -1;">
          <div class="matte-card-title">中途变轨圆场桥段 (${bridges.length}) 与受控回滚归档快照 (${snapshots.length})</div>
          ${bridges.map((b) => `<div style="font-size:12px;color:var(--text-secondary);">• [待执行圆场桥段] ${escapeHtml(b)}</div>`).join("")}
          ${snapshots.map((s) => `<div style="font-size:12px;color:var(--text-muted);">• [回滚快照 ${escapeHtml(s.snapshotId)}] 从 Ch.${s.fromChapter} 回滚至 Ch.${s.rewindToChapter} (${escapeHtml(s.reason)})</div>`).join("")}
        </div>
      `
          : ""
      }
    `;
  }

  // Wiki & ActiveIndex
  const activeIdx = codex.activeIndex;
  const wikis = codex.wikiPages || [];
  return `
    <div class="matte-card" style="grid-column:1 / -1;">
      <div class="matte-card-title">
        <span>常驻索引快照 (ActiveIndex · 严格预算上限 ≤ 2500 Tokens)</span>
        <span class="pill tabular-nums">当前占用: ${activeIdx?.tokenEstimate || 0} Tokens</span>
      </div>
      <div style="font-size:12px;color:var(--text-secondary);">
        当前幕核心目标：${escapeHtml(activeIdx?.currentArcGoal || "-")} · 主角状态：${escapeHtml(activeIdx?.protagonistStateSummary || "-")} · 活跃实体指针 ${activeIdx?.activeEntities?.length || 0} 个 · 待收伏笔指针 ${activeIdx?.activeForeshadowing?.length || 0} 个
      </div>
    </div>
    ${wikis
      .map(
        (w) => `
      <div class="matte-card">
        <div class="matte-card-title">
          <span>Wiki: ${escapeHtml(w.entityId)}</span>
          <span class="tabular-nums" style="font-size:11px;color:var(--text-muted);">${w.tokenEstimate} tokens</span>
        </div>
        <pre class="pre-memo" style="font-size:12px;max-height:220px;overflow-y:auto;">${escapeHtml(w.contentMarkdown)}</pre>
      </div>
    `,
      )
      .join("")}
  `;
}

// ============================================================================
// Workspace 4: Cross-Volume Dreaming (Offline Consolidation)
// ============================================================================

function renderDreamingWorkspace() {
  const dreamingRuns = state.snapshot?.runs?.dreamingRuns || [];
  const metrics = state.snapshot?.metrics;

  return `
    <div class="codex-layout">
      <div class="time-machine-bar">
        <div>
          <span style="font-weight:600;">跨卷离线休眠室 (Sleep-Time Compute / Dreaming)</span>
          <span style="color:var(--text-secondary);font-size:12px;margin-left:10px;">
            重放近期章节日志、对齐时序事实、降级退场角色、重写限长 Story Wiki 并巡检沉睡伏笔与战力通胀
          </span>
        </div>
        <div style="display:flex;gap:8px;">
          <button class="btn" id="btn-flush-outbox">
            刷新 Outbox 导出 .md
          </button>
          <button class="btn" id="btn-sync-embeddings">
            同步衍生向量索引 (Tier A/B)
          </button>
          <button class="btn btn-primary" id="btn-run-dreaming">
            ▶ 立即执行跨卷 Dreaming 整理
          </button>
        </div>
      </div>

      <div class="codex-grid">
        <div class="matte-card">
          <div class="matte-card-title">衍生 Embedding 索引健康度</div>
          <div class="tabular-nums" style="font-size:12.5px;color:var(--text-secondary);line-height:1.9;">
            <div><strong>模型签名：</strong><code>${escapeHtml(metrics?.embeddingStats?.modelSignature || "-")}</code></div>
            <div><strong>Tier A (轻量语义层)：</strong>${metrics?.embeddingStats?.tierAReady || 0} 就绪 / ${metrics?.embeddingStats?.tierAPending || 0} 待算</div>
            <div><strong>Tier B (场景原文切片)：</strong>${metrics?.embeddingStats?.tierBReady || 0} 就绪 / ${metrics?.embeddingStats?.tierBPending || 0} 待算</div>
          </div>
        </div>

        ${
          dreamingRuns.length > 0
            ? dreamingRuns
                .map(
                  (dr) => `
              <div class="matte-card" style="grid-column:span 2;">
                <div class="matte-card-title">
                  <span>Dreaming Run (Ch.${dr.chapterRange[0]} ~ Ch.${dr.chapterRange[1]})</span>
                  <span class="pill"><span class="dot ${dr.stage === "COMMITTED" ? "ok" : "warn"}"></span>${escapeHtml(dr.stage)}</span>
                </div>
                <div style="font-size:12px;color:var(--text-secondary);line-height:1.75;">
                  <div><strong>触发原因：</strong>${escapeHtml(dr.triggerReason)}</div>
                  <div><strong>生命周期降级实体 (${dr.proposal?.lifecycleChanges?.length || 0})：</strong>${escapeHtml((dr.proposal?.lifecycleChanges || []).map((c) => `${c.entityId}: ${c.fromLifecycle}→${c.toLifecycle}`).join("；") || "无")}</div>
                  <div><strong>重写压缩 Wiki 页 (${dr.proposal?.compactedWikiPages?.length || 0})：</strong>${escapeHtml((dr.proposal?.compactedWikiPages || []).map((w) => w.entityId).join("、") || "无")}</div>
                  <div><strong>沉睡伏笔告警 (${dr.proposal?.dormantAlerts?.length || 0})：</strong>${escapeHtml((dr.proposal?.dormantAlerts || []).map((a) => a.title).join("；") || "无")}</div>
                  <div><strong>尺度通胀巡检建议 (${dr.proposal?.scaleInflationAlerts?.length || 0})：</strong>${escapeHtml((dr.proposal?.scaleInflationAlerts || []).map((s) => `${s.facetOrDimension}: ${s.lateralTensionDirective}`).join("；") || "无")}</div>
                </div>
              </div>
            `,
                )
                .join("")
            : `
              <div class="matte-card">
                <div class="matte-card-title">尚无跨卷休眠运行记录</div>
                <div style="color:var(--text-muted);font-size:12px;line-height:1.7;">
                  系统默认每推进 20 章或在一幕/一卷结束时自动触发 Dreaming。你也可以点击右上角按钮立即对现有章节执行离线记忆蒸馏。
                </div>
              </div>
            `
        }
      </div>
    </div>
  `;
}

// ============================================================================
// Workspace 5: Engine & Model Settings (.nove/config.json — Complete Controls)
// ============================================================================

function renderSettingsWorkspace() {
  const cfg = state.configState?.config;
  const readiness = state.configState?.readiness;
  if (!cfg) return "";

  const roles = Object.entries(cfg.roles || {});
  const providers = Object.entries(cfg.providers || {});
  const emb = cfg.embedding || {};
  const budgets = cfg.budgets || {};
  const proj = cfg.project || {};

  return `
    <div class="codex-layout">
      <div class="time-machine-bar">
        <div>
          <span style="font-weight:600;">引擎与隔离角色模型配置 (.nove/config.json)</span>
          <span class="pill" style="margin-left:10px;">
            <span class="dot ${readiness?.allRolesConfigured ? "ok" : "warn"}"></span>
            <span>${readiness?.allRolesConfigured ? "所有隔离角色 API 凭据就绪" : "部分角色待配置 API Key"}</span>
          </span>
        </div>
        <div style="display:flex;gap:8px;">
          <button class="btn" id="btn-test-system-error" title="模拟触发一次 API 401/额度不足系统级故障，检验唯一高饱和警示红 #E5484D 横幅">
            [自测] 模拟系统级 API Error 红色告警
          </button>
          <button class="btn btn-primary" id="btn-save-settings">
            保存配置并热重载引擎
          </button>
        </div>
      </div>

      <div style="flex:1;overflow-y:auto;padding:18px;display:grid;grid-template-columns:1fr 1fr;gap:14px;align-content:start;">
        <!-- Providers Configuration -->
        <div class="matte-card">
          <div class="matte-card-title">模型供应商与自定义 Header (如 x-opencode-session)</div>
          <div style="display:flex;flex-direction:column;gap:10px;">
            ${providers
              .map(
                ([pKey, pVal]) => `
              <div style="padding:10px;background:var(--bg-canvas);border:1px solid var(--border-hairline);border-radius:4px;">
                <div style="font-weight:600;margin-bottom:6px;font-family:var(--font-mono);">${escapeHtml(pKey)}</div>
                <div style="display:grid;grid-template-columns:80px 1fr;gap:6px;align-items:center;font-size:11.5px;">
                  <span style="color:var(--text-secondary);">API Key:</span>
                  <input class="input-matte" type="password" data-prov-key="${escapeHtml(pKey)}" data-prov-field="apiKey" value="${escapeHtml(pVal.apiKey || "")}" />
                  <span style="color:var(--text-secondary);">Base URL:</span>
                  <input class="input-matte" data-prov-key="${escapeHtml(pKey)}" data-prov-field="baseUrl" value="${escapeHtml(pVal.baseUrl || "")}" placeholder="默认官方端点" />
                  <span style="color:var(--text-secondary);">Headers:</span>
                  <input class="input-matte" data-prov-key="${escapeHtml(pKey)}" data-prov-field="headers" value="${escapeHtml(JSON.stringify(pVal.headers || {}))}" />
                </div>
              </div>
            `,
              )
              .join("")}
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:14px;">
          <!-- 9 Isolated Agent Roles Configuration -->
          <div class="matte-card">
            <div class="matte-card-title">9 大隔离 Agent 角色采样与模型分配</div>
            <div style="display:flex;flex-direction:column;gap:7px;">
              ${roles
                .map(
                  ([rKey, rVal]) => `
                <div style="padding:7px 10px;background:var(--bg-canvas);border:1px solid var(--border-hairline);border-radius:4px;display:grid;grid-template-columns:115px 105px 1fr 68px;gap:8px;align-items:center;font-size:12px;">
                  <strong style="font-family:var(--font-mono);">${escapeHtml(rKey)}</strong>
                  <input class="input-matte" data-role-key="${escapeHtml(rKey)}" data-role-field="provider" value="${escapeHtml(rVal.provider)}" title="供应商" />
                  <input class="input-matte" data-role-key="${escapeHtml(rKey)}" data-role-field="modelId" value="${escapeHtml(rVal.modelId)}" title="模型 ID" />
                  <input class="input-matte tabular-nums" type="number" step="0.05" data-role-key="${escapeHtml(rKey)}" data-role-field="temperature" value="${rVal.temperature ?? 0.5}" title="采样温度 Temperature" />
                </div>
              `,
                )
                .join("")}
            </div>
          </div>

          <!-- Embedding & Context Budget Configuration -->
          <div class="matte-card">
            <div class="matte-card-title">衍生 Embedding 向量与单章篇幅/上下文预算</div>
            <div style="display:grid;grid-template-columns:145px 1fr;gap:8px;align-items:center;font-size:12px;">
              <span style="color:var(--text-secondary);">Embedding 端点 URL:</span>
              <input id="cfg-emb-baseurl" class="input-matte" value="${escapeHtml(emb.baseUrl || "")}" />
              <span style="color:var(--text-secondary);">Embedding 模型 ID:</span>
              <input id="cfg-emb-model" class="input-matte" value="${escapeHtml(emb.modelId || "")}" />
              <span style="color:var(--text-secondary);">向量维度 (Dimensions):</span>
              <input id="cfg-emb-dims" type="number" class="input-matte tabular-nums" value="${emb.dimensions ?? 1024}" />
              <span style="color:var(--text-secondary);">单章目标字数区间:</span>
              <div style="display:flex;gap:6px;align-items:center;">
                <input id="cfg-words-min" type="number" class="input-matte tabular-nums" value="${proj.targetChapterWords?.min ?? 2200}" />
                <span>~</span>
                <input id="cfg-words-max" type="number" class="input-matte tabular-nums" value="${proj.targetChapterWords?.max ?? 2800}" />
              </div>
              <span style="color:var(--text-secondary);">常驻索引最大 Tokens:</span>
              <input id="cfg-budget-activeindex" type="number" class="input-matte tabular-nums" value="${budgets.activeIndexMaxTokens ?? 2500}" />
              <span style="color:var(--text-secondary);">跨卷 Dreaming 间隔章数:</span>
              <input id="cfg-budget-dreaming" type="number" class="input-matte tabular-nums" value="${budgets.dreamingIntervalChapters ?? 20}" />
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

// ============================================================================
// L3 Overlays: Entity Deep-Dive Modal, New Book Modal & Human Gate Modal
// ============================================================================

function renderEntityDeepDiveModal() {
  const modal = state.selectedEntityModal;
  if (!modal || !modal.view) return "";
  const ent = modal.view.entity;
  const wiki = modal.view.wikiPage;
  const allFacts = modal.fullHistoryFacts || [];

  return `
    <div class="l3-modal-backdrop" id="modal-entity-backdrop">
      <div class="l3-modal-box" style="max-width:740px;max-height:84vh;overflow-y:auto;">
        <div class="matte-card-title">
          <span>${escapeHtml(ent.canonicalName)} · 跨章节全生命周期时序档案 (<code>${escapeHtml(ent.id)}</code>)</span>
          <button class="btn" id="btn-close-entity-modal">关闭</button>
        </div>
        <div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;">
          类型: ${escapeHtml(ent.type)} · 层级: ${escapeHtml(ent.tier)} · 状态: ${escapeHtml(ent.lifecycle)} · 首次出场 Ch.${ent.firstSeenChapter} · 最近活跃 Ch.${ent.lastSeenChapter}
        </div>

        <div style="font-size:12px;font-weight:600;margin-bottom:6px;">
          全书时序事实变迁链 (${allFacts.length} 条记录，含已关闭历史旧窗口与原文证据引用)：
        </div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
          ${
            allFacts.length > 0
              ? allFacts
                  .map(
                    (f) => `
                <div style="padding:8px 10px;background:var(--bg-panel);border:1px solid var(--border-hairline);border-left:2px solid ${f.validToChapter === null ? "var(--status-ok)" : "var(--text-muted)"};border-radius:4px;font-size:12px;">
                  <div style="display:flex;justify-content:space-between;">
                    <span><code>${escapeHtml(f.predicate)}</code> → <strong>${escapeHtml(JSON.stringify(f.value ?? f.objectEntityId ?? ""))}</strong></span>
                    <span class="tabular-nums" style="color:var(--text-muted);">[Ch.${f.validFromChapter} ~ ${f.validToChapter ?? "今 (生效中)"}]</span>
                  </div>
                  ${
                    f.provenance?.evidenceQuote
                      ? `<div style="margin-top:4px;font-size:11px;color:var(--text-muted);">原文证据 (Ch.${f.provenance.sourceChapter}): “${escapeHtml(f.provenance.evidenceQuote)}”</div>`
                      : ""
                  }
                </div>
              `,
                  )
                  .join("")
              : `<div style="color:var(--text-muted);font-size:12px;">暂无时序事实记录</div>`
          }
        </div>

        ${
          wiki
            ? `
          <div style="font-size:12px;font-weight:600;margin-bottom:6px;">Story Wiki 档案 (${wiki.tokenEstimate} Tokens)：</div>
          <div style="padding:10px;background:var(--bg-panel);border:1px solid var(--border-hairline);border-radius:4px;">
            <pre class="pre-memo" style="font-size:12px;">${escapeHtml(wiki.contentMarkdown)}</pre>
          </div>
        `
            : ""
        }
      </div>
    </div>
  `;
}

function renderNewBookModal() {
  return `
    <div class="l3-modal-backdrop" id="modal-new-book-backdrop">
      <div class="l3-modal-box">
        <div class="empty-book-title">新建超长篇小说项目</div>
        <div class="empty-book-desc">
          每个项目拥有独立的 SQLite WAL 事务存储与 Markdown 导出目录。
        </div>
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;">小说名称</div>
            <input id="modal-book-title" class="input-matte" placeholder="例如：《九州烬》" />
          </div>
          <div>
            <div style="font-size:11.5px;color:var(--text-secondary);margin-bottom:4px;">题材标签</div>
            <input id="modal-book-genre" class="input-matte" placeholder="例如：古典武侠 / 权谋" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
            <button class="btn" id="btn-cancel-new-book-modal">取消</button>
            <button class="btn btn-primary" id="btn-confirm-new-book-modal">创建并切换</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderL3HumanGateModal() {
  const gStatus = state.snapshot?.globalStatus;
  const activeChRun = state.snapshot?.runs?.activeChapterRun;
  if (gStatus?.status !== "NEEDS_HUMAN" || !activeChRun) {
    return "";
  }

  return `
    <div class="l3-modal-backdrop">
      <div class="l3-modal-box" style="max-width:680px;">
        <div class="matte-card-title">
          <span>主创裁决闸门 (Showrunner Gate · 第 ${activeChRun.chapterNumber} 章)</span>
          <span class="pill"><span class="dot warn"></span> NEEDS_HUMAN</span>
        </div>
        <div style="font-size:12.5px;color:var(--text-secondary);margin-bottom:10px;">
          该章节在自动审校或硬冲突校验中连续未通过，流水线已安全停在 Staging 检查点，请选择以下三种主创裁决出口之一：
        </div>
        <div style="padding:10px;background:var(--bg-panel);border:1px solid var(--border-hairline);border-radius:4px;font-size:12px;margin-bottom:12px;max-height:140px;overflow-y:auto;">
          ${escapeHtml(activeChRun.lastError || activeChRun.auditReport?.summary || "需要人工复核当前草稿与设定一致性")}
        </div>

        ${
          state.gateManualMode
            ? `
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px;">
            <input id="input-gate-manual-title" class="input-matte" value="${escapeHtml(state.gateEditTitle || activeChRun.draft?.title || "")}" placeholder="章节标题" />
            <textarea id="textarea-gate-manual-content" class="textarea-matte" rows="8">${escapeHtml(state.gateEditContent || activeChRun.draft?.content || "")}</textarea>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
              <button class="btn" id="btn-gate-cancel-manual">返回</button>
              <button class="btn btn-primary" id="btn-gate-submit-manual">确认手改稿并直接进入抽取落库</button>
            </div>
          </div>
        `
            : `
          <div style="margin-bottom:12px;">
            <input id="input-gate-replan-note" class="input-matte" placeholder="可选：给导演补充重排本章的指导意见..." value="${escapeHtml(state.gateReplanNote)}" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button class="btn" id="btn-gate-open-manual">出口 1：手动修改草稿直接放行</button>
            <button class="btn" id="btn-gate-replan">出口 2：让导演按意见重新排戏</button>
            <button class="btn btn-primary" id="btn-gate-escalate">出口 3：升级为中途改纲 (Amendment)</button>
          </div>
        `
        }
      </div>
    </div>
  `;
}

// ============================================================================
// DOM Event Delegation & Action Handlers
// ============================================================================

function bindDOMEvents() {
  // L0 Native Book Switcher (<select>) & Quick Action Buttons
  document
    .getElementById("select-active-book")
    ?.addEventListener("change", async (e) => {
      const bookId = e.target.value;
      if (!bookId || (state.activeBook && state.activeBook.bookId === bookId)) {
        return;
      }
      state.bookDropdownOpen = false;
      state.busyAction = "切换书籍中...";
      renderApp();
      try {
        await callRpc("books.switch", { bookId });
        state.selectedChapterNumber = 1;
        state.timeMachineChapter = null;
        showMutedToast("已切换活跃作品");
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-l0-new-book")
    ?.addEventListener("click", () => {
      state.bookDropdownOpen = false;
      state.newBookModalOpen = true;
      renderApp();
    });

  document
    .getElementById("btn-l0-close-book")
    ?.addEventListener("click", async () => {
      state.bookDropdownOpen = false;
      await callRpc("books.closeActive");
      await refreshGlobalState();
    });

  // Batch chapter count selector
  document
    .getElementById("select-batch-count")
    ?.addEventListener("change", (e) => {
      state.batchChapterCount = Number(e.target.value) || 3;
      renderApp();
    });

  // Switch Book buttons
  document.querySelectorAll("[data-switch-book]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const bookId = btn.getAttribute("data-switch-book");
      if (!bookId) return;
      state.bookDropdownOpen = false;
      state.busyAction = "切换书籍中...";
      renderApp();
      try {
        await callRpc("books.switch", { bookId });
        state.selectedChapterNumber = 1;
        state.timeMachineChapter = null;
        showMutedToast("已切换活跃作品");
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });
  });

  // Open New Book Modal from menu
  document
    .getElementById("btn-menu-new-book")
    ?.addEventListener("click", () => {
      state.bookDropdownOpen = false;
      state.newBookModalOpen = true;
      renderApp();
    });

  // Close Active Book (Return to Empty State)
  document
    .getElementById("btn-menu-close-book")
    ?.addEventListener("click", async () => {
      state.bookDropdownOpen = false;
      await callRpc("books.closeActive");
      await refreshGlobalState();
    });

  // Create book from Empty State
  document
    .getElementById("btn-empty-create-book")
    ?.addEventListener("click", async () => {
      const titleEl = document.getElementById("empty-new-title");
      const genreEl = document.getElementById("empty-new-genre");
      const hookEl = document.getElementById("empty-new-hook");
      const title = titleEl?.value?.trim() || "未命名长篇小说";
      const genre = genreEl?.value?.trim() || "综合长篇";
      const initialInput = hookEl?.value?.trim() || "";

      state.busyAction = "正在初始化书籍库...";
      renderApp();
      try {
        await callRpc("books.create", { title, genre, initialInput });
        if (initialInput) {
          state.activeWorkspace = "blueprint";
        }
        showMutedToast(`已创建《${title}》`);
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  // New Book Modal confirm/cancel
  document
    .getElementById("btn-cancel-new-book-modal")
    ?.addEventListener("click", () => {
      state.newBookModalOpen = false;
      renderApp();
    });

  document
    .getElementById("btn-confirm-new-book-modal")
    ?.addEventListener("click", async () => {
      const title =
        document.getElementById("modal-book-title")?.value?.trim() ||
        "未命名长篇小说";
      const genre =
        document.getElementById("modal-book-genre")?.value?.trim() ||
        "综合长篇";
      state.newBookModalOpen = false;
      state.busyAction = "正在创建新书...";
      renderApp();
      try {
        await callRpc("books.create", { title, genre });
        showMutedToast(`已创建《${title}》`);
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  // L1 Activity Rail Workspace Switching
  document.querySelectorAll("[data-workspace]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ws = btn.getAttribute("data-workspace");
      if (ws) {
        state.activeWorkspace = ws;
        state.bookDropdownOpen = false;
        renderApp();
      }
    });
  });

  // L0 Pipeline Controls: Run Next Chapter / Batch / Pause / Amendment
  document
    .getElementById("btn-run-next-chapter")
    ?.addEventListener("click", async () => {
      state.busyAction = "撰写下一章中...";
      state.activeWorkspace = "studio";
      renderApp();
      try {
        const res = await callRpc("pipeline.runNextChapter");
        if (res?.run?.chapterNumber) {
          state.selectedChapterNumber = res.run.chapterNumber;
        }
        showMutedToast("单章创作流水线执行完毕");
        await refreshGlobalState({ reloadChapter: true });
      } catch {
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-run-batch-chapters")
    ?.addEventListener("click", async () => {
      state.activeWorkspace = "studio";
      const res = await callRpc("pipeline.runBatchChapters", {
        count: state.batchChapterCount,
      });
      state.snapshot = res.snapshot;
      showMutedToast(`已启动连续推进 ${state.batchChapterCount} 章任务`);
      renderApp();
    });

  document
    .getElementById("btn-pause-run")
    ?.addEventListener("click", async () => {
      await callRpc("pipeline.pause");
      state.busyAction = "";
      showMutedToast("已安全暂停在最近 Staging 检查点");
      await refreshGlobalState();
    });

  document
    .getElementById("btn-start-amendment")
    ?.addEventListener("click", () => {
      state.activeWorkspace = "blueprint";
      renderApp();
    });

  // System Error Banner Controls
  document
    .getElementById("btn-clear-system-error")
    ?.addEventListener("click", async () => {
      await callRpc("pipeline.clearSystemError");
      await refreshGlobalState();
    });

  document
    .getElementById("btn-error-go-settings")
    ?.addEventListener("click", () => {
      state.activeWorkspace = "settings";
      renderApp();
    });

  // Studio: Reconcile external .md edits & rescan style
  document
    .getElementById("btn-reconcile-workspace")
    ?.addEventListener("click", async () => {
      state.busyAction = "扫描外部 .md 变更...";
      renderApp();
      try {
        const res = await callRpc("studio.reconcileWorkspace", {
          importChanges: true,
        });
        const count = res.report?.modifiedFilesDetected?.length || 0;
        showMutedToast(
          count > 0
            ? `已同步 ${count} 个外部修改的 Markdown 文件入库`
            : "扫描完成：本地 .md 与 SQLite 权威库完全一致",
        );
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-rescan-style")
    ?.addEventListener("click", async () => {
      const res = await callRpc("studio.rescanChapterStyle", {
        chapterNumber: state.selectedChapterNumber,
      });
      state.chapterDetail = res.detail;
      state.snapshot = res.snapshot;
      showMutedToast(
        `已完成纯代码文风重扫 · AI 味指数: ${res.report?.aiToneScore ?? 0}/100`,
      );
      renderApp();
    });

  // Studio: Resume or Abort uncommitted chapter run
  document
    .getElementById("btn-resume-chapter-run")
    ?.addEventListener("click", async (e) => {
      const runId = e.currentTarget.getAttribute("data-run-id");
      if (!runId) return;
      state.busyAction = "从 Staging 检查点续跑中...";
      renderApp();
      try {
        await callRpc("pipeline.resumeChapterRun", { runId });
        showMutedToast("断点续跑完成");
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-abort-chapter-run")
    ?.addEventListener("click", async (e) => {
      const runId = e.currentTarget.getAttribute("data-run-id");
      if (!runId) return;
      await callRpc("pipeline.abortChapterRun", { runId });
      showMutedToast("已放弃未提交草稿");
      await refreshGlobalState({ reloadChapter: true });
    });

  // Studio: Chapter Selection & Search
  const searchInput = document.getElementById("input-chapter-search");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      state.chapterSearchQuery = e.target.value;
      renderApp();
      const el = document.getElementById("input-chapter-search");
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }

  document.querySelectorAll("[data-select-chapter]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const chNum = Number(btn.getAttribute("data-select-chapter"));
      if (chNum) {
        await loadChapterDetail(chNum, true);
      }
    });
  });

  // Studio Center Sub-Tabs
  document.querySelectorAll("[data-studio-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.studioCenterTab = btn.getAttribute("data-studio-tab") || "manuscript";
      renderApp();
    });
  });

  // Toggle Prose X-Ray & Font Mode
  document.getElementById("btn-toggle-xray")?.addEventListener("click", () => {
    state.proseXRayEnabled = !state.proseXRayEnabled;
    renderApp();
  });

  document.getElementById("btn-toggle-font")?.addEventListener("click", () => {
    state.proseFontMode = state.proseFontMode === "serif" ? "sans" : "serif";
    renderApp();
  });

  // Manual Manuscript Edit & Save
  document
    .getElementById("btn-start-edit-manuscript")
    ?.addEventListener("click", () => {
      const ch = state.chapterDetail?.chapter;
      if (!ch) return;
      state.isEditingManuscript = true;
      state.editTitleDraft = ch.title;
      state.editContentDraft = ch.content;
      renderApp();
    });

  document
    .getElementById("btn-cancel-edit-manuscript")
    ?.addEventListener("click", () => {
      state.isEditingManuscript = false;
      renderApp();
    });

  document
    .getElementById("btn-save-manuscript")
    ?.addEventListener("click", async () => {
      const title =
        document.getElementById("input-edit-chapter-title")?.value ?? "";
      const content =
        document.getElementById("textarea-edit-chapter-content")?.value ?? "";
      const res = await callRpc("studio.saveManualChapter", {
        chapterNumber: state.selectedChapterNumber,
        title,
        content,
      });
      state.isEditingManuscript = false;
      state.chapterDetail = res.detail;
      state.snapshot = res.snapshot;
      showMutedToast("手改稿已原子保存入库并同步至 .md");
      renderApp();
    });

  // Studio Right Pipeline Drawer Toggle & Stage Cards
  document
    .getElementById("btn-toggle-pipeline-drawer")
    ?.addEventListener("click", () => {
      state.pipelineDrawerExpanded = !state.pipelineDrawerExpanded;
      renderApp();
    });

  document.querySelectorAll("[data-pipeline-stage]").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest(".stage-card-detail")) {
        return;
      }
      const key = card.getAttribute("data-pipeline-stage");
      if (state.selectedPipelineStageKey === key && state.pipelineDrawerExpanded) {
        state.pipelineDrawerExpanded = false;
      } else {
        state.selectedPipelineStageKey = key;
        state.pipelineDrawerExpanded = true;
      }
      renderApp();
    });
  });

  // Blueprint Workspace Actions
  document.querySelectorAll("[data-select-blueprint]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedBlueprintRunId = btn.getAttribute("data-select-blueprint");
      renderApp();
    });
  });

  document
    .getElementById("select-blueprint-role")
    ?.addEventListener("change", (e) => {
      state.blueprintRole = e.target.value;
    });

  document.querySelectorAll("[data-fill-question]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const q = btn.getAttribute("data-fill-question") || "";
      state.blueprintInputText = `针对「${q}」我的想法是：`;
      renderApp();
      document.getElementById("input-blueprint-turn")?.focus();
    });
  });

  document
    .getElementById("btn-start-proposal-genesis")
    ?.addEventListener("click", async () => {
      const seedText =
        document.getElementById("input-genesis-seed")?.value?.trim() || undefined;
      state.busyAction = "正在生成全提案制 3 组候选方案...";
      renderApp();
      try {
        const res = await callRpc("blueprint.startRun", {
          mode: "genesis",
          triggerSource: state.blueprintRole,
          initialInput: seedText,
          interactionMode: "proposal_first",
        });
        state.selectedBlueprintRunId = res.run?.runId;
        showMutedToast("已生成 3 组立项提案，请点击选定");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-start-autopilot-genesis")
    ?.addEventListener("click", async () => {
      const seedText =
        document.getElementById("input-genesis-seed")?.value?.trim() || undefined;
      state.busyAction = "正在全自动立项（提案→六层展开→门禁→样章→预演→落库）...";
      renderApp();
      try {
        const res = await callRpc("blueprint.startRun", {
          mode: "genesis",
          triggerSource: state.blueprintRole,
          initialInput: seedText,
          interactionMode: "autopilot_test",
        });
        state.selectedBlueprintRunId = res.run?.runId;
        showMutedToast("全自动立项并通过三道硬门禁落库完成");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-new-blueprint-run")
    ?.addEventListener("click", async () => {
      const hasGenesis =
        (state.snapshot?.metrics?.totalChapters || 0) > 0 ||
        Boolean(state.snapshot?.codex?.constitution);
      const seedText = hasGenesis
        ? undefined
        : state.blueprintInputText?.trim() || undefined;
      state.busyAction = hasGenesis
        ? "正在启动脑洞引导..."
        : "正在生成全提案制候选方案...";
      renderApp();
      try {
        const res = await callRpc("blueprint.startRun", {
          mode: hasGenesis ? "amendment" : "genesis",
          triggerSource: state.blueprintRole,
          initialInput: seedText,
          interactionMode: hasGenesis ? "guided" : "proposal_first",
        });
        state.selectedBlueprintRunId = res.run?.runId;
        showMutedToast(
          hasGenesis ? "已开启中途变轨引导" : "已生成创世全提案候选方案",
        );
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document.querySelectorAll("[data-select-pitch]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pitchId = btn.getAttribute("data-select-pitch");
      if (!pitchId || !state.selectedBlueprintRunId) return;
      state.busyAction = "正在展开六层设定、试写样章并运行大纲预演...";
      renderApp();
      try {
        await callRpc("blueprint.selectPitch", {
          runId: state.selectedBlueprintRunId,
          pitchId,
        });
        showMutedToast("已完成六层展开、槽位门禁、样章试笔与大纲预演");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });
  });

  document
    .getElementById("btn-revise-sample-prose")
    ?.addEventListener("click", async () => {
      if (!state.selectedBlueprintRunId) return;
      const fb =
        document.getElementById("input-sample-feedback")?.value?.trim() ||
        "增强情感拉扯与口语呼吸感";
      state.busyAction = "正在按反馈重写试笔样章...";
      renderApp();
      try {
        await callRpc("blueprint.reviseSampleProse", {
          runId: state.selectedBlueprintRunId,
          feedback: fb,
        });
        showMutedToast("样章已按反馈重写完成");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-abort-blueprint")
    ?.addEventListener("click", async () => {
      if (!state.selectedBlueprintRunId) return;
      await callRpc("blueprint.abortRun", {
        runId: state.selectedBlueprintRunId,
      });
      showMutedToast("已中止本次变轨并解除书级锁定");
      await refreshGlobalState();
    });

  document
    .getElementById("btn-submit-blueprint-turn")
    ?.addEventListener("click", async () => {
      const inputEl = document.getElementById("input-blueprint-turn");
      const text = inputEl?.value?.trim();
      if (!text || !state.selectedBlueprintRunId) return;
      state.blueprintInputText = "";
      state.busyAction = "IdeationAgent 思考中...";
      renderApp();
      try {
        await callRpc("blueprint.submitDialogueTurn", {
          runId: state.selectedBlueprintRunId,
          input: text,
          role: state.blueprintRole,
        });
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-crystallize-blueprint")
    ?.addEventListener("click", async () => {
      if (!state.selectedBlueprintRunId) return;
      state.busyAction = "正在凝结设定并扫描前文冲突...";
      renderApp();
      try {
        await callRpc("blueprint.crystallizeAndAudit", {
          runId: state.selectedBlueprintRunId,
        });
        showMutedToast("已完成设定结晶与前文冲突扫描");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  // Blueprint 3 Conflict Resolution Choices (A / B / C)
  document
    .getElementById("btn-resolve-revise-proposal")
    ?.addEventListener("click", async () => {
      if (!state.selectedBlueprintRunId) return;
      const feedback =
        document.getElementById("input-conflict-revise")?.value?.trim() ||
        "调整本次新设定以兼容前文";
      state.conflictReviseText = feedback;
      state.busyAction = "正在按方案 A 修正提案...";
      renderApp();
      try {
        await callRpc("blueprint.resolveConflict", {
          runId: state.selectedBlueprintRunId,
          choice: {
            strategy: "revise_proposal",
            authorFeedback: feedback,
          },
        });
        showMutedToast("已应用方案 A 并重新结晶设定草案");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-resolve-diegetic-bridge")
    ?.addEventListener("click", async () => {
      if (!state.selectedBlueprintRunId) return;
      const bridgeText =
        document.getElementById("input-conflict-bridge")?.value?.trim() ||
        state.conflictBridgeText;
      state.conflictBridgeText = bridgeText;
      state.busyAction = "正在按方案 B 登记剧情过渡桥段...";
      renderApp();
      try {
        await callRpc("blueprint.resolveConflict", {
          runId: state.selectedBlueprintRunId,
          choice: {
            strategy: "diegetic_bridge",
            bridgeDirective: bridgeText,
          },
        });
        showMutedToast("已登记方案 B 后续剧情圆场过渡指令");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-resolve-controlled-rewind")
    ?.addEventListener("click", async () => {
      if (!state.selectedBlueprintRunId) return;
      const targetCh = Number(
        document.getElementById("input-conflict-rewind-ch")?.value ?? 0,
      );
      state.conflictRewindChapter = targetCh;
      state.busyAction = `正在受控回滚至第 ${targetCh} 章...`;
      renderApp();
      try {
        await callRpc("blueprint.resolveConflict", {
          runId: state.selectedBlueprintRunId,
          choice: {
            strategy: "controlled_rewind_or_retcon",
            rewindToChapter: targetCh,
            reason: `中途改纲冲突裁决：受控回滚至第 ${targetCh} 章`,
          },
        });
        showMutedToast(`已归档快照并受控回滚至第 ${targetCh} 章`);
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-approve-blueprint")
    ?.addEventListener("click", async () => {
      if (!state.selectedBlueprintRunId) return;
      state.busyAction = "正在执行 ACID 落库...";
      renderApp();
      try {
        await callRpc("blueprint.approveAndCommit", {
          runId: state.selectedBlueprintRunId,
        });
        showMutedToast("设定变轨已签字并原子落库生效");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  // Codex & Time-Machine Scrubber + Entity Deep-Dive Modal
  const slider = document.getElementById("slider-time-machine");
  if (slider) {
    slider.addEventListener("change", async (e) => {
      const targetCh = Number(e.target.value);
      state.timeMachineChapter = targetCh;
      const res = await callRpc("codex.getSnapshotAtChapter", {
        atChapter: targetCh,
      });
      state.snapshot = res.snapshot;
      renderApp();
    });
  }

  document.querySelectorAll("[data-codex-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.codexSubTab = btn.getAttribute("data-codex-tab") || "entities";
      renderApp();
    });
  });

  document.querySelectorAll("[data-inspect-entity]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const entityId = btn.getAttribute("data-inspect-entity");
      if (!entityId) return;
      const detail = await callRpc("codex.getEntityDetail", {
        entityId,
        atChapter: state.timeMachineChapter ?? undefined,
      });
      state.selectedEntityModal = detail;
      renderApp();
    });
  });

  document
    .getElementById("btn-close-entity-modal")
    ?.addEventListener("click", () => {
      state.selectedEntityModal = null;
      renderApp();
    });

  // Dreaming Workspace Actions
  document
    .getElementById("btn-flush-outbox")
    ?.addEventListener("click", async () => {
      const res = await callRpc("workspace.flushOutbox");
      showMutedToast(`已刷新 Outbox 队列（写入 ${res.flushed ?? 0} 个文件）`);
      await refreshGlobalState();
    });

  document
    .getElementById("btn-run-dreaming")
    ?.addEventListener("click", async () => {
      state.busyAction = "跨卷 Dreaming 整理中...";
      renderApp();
      try {
        await callRpc("dreaming.run");
        showMutedToast("跨卷 Dreaming 记忆蒸馏已完成");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-sync-embeddings")
    ?.addEventListener("click", async () => {
      state.busyAction = "同步衍生向量中...";
      renderApp();
      try {
        await callRpc("dreaming.syncEmbeddings");
        showMutedToast("衍生向量索引同步完成");
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  // Settings Workspace: Save Config & Trigger System Error Test
  document
    .getElementById("btn-test-system-error")
    ?.addEventListener("click", async () => {
      await callRpc("pipeline.triggerSystemError", {
        errorCode: "API_AUTH_FAILED",
        message:
          "HTTP 401 Unauthorized: 供应商 API Key 无效或账户额度已耗尽，请求被上游网关拒绝。",
        role: "writer",
      });
      await refreshGlobalState();
    });

  document
    .getElementById("btn-save-settings")
    ?.addEventListener("click", async () => {
      if (!state.configState?.config) return;
      const nextCfg = structuredClone(state.configState.config);

      document.querySelectorAll("[data-prov-key]").forEach((el) => {
        const pKey = el.getAttribute("data-prov-key");
        const field = el.getAttribute("data-prov-field");
        if (!pKey || !field || !nextCfg.providers[pKey]) return;
        if (field === "headers") {
          try {
            nextCfg.providers[pKey].headers = JSON.parse(el.value || "{}");
          } catch {
            // Keep existing headers if JSON invalid
          }
        } else {
          nextCfg.providers[pKey][field] = el.value;
        }
      });

      document.querySelectorAll("[data-role-key]").forEach((el) => {
        const rKey = el.getAttribute("data-role-key");
        const field = el.getAttribute("data-role-field");
        if (!rKey || !field || !nextCfg.roles[rKey]) return;
        if (field === "temperature") {
          nextCfg.roles[rKey].temperature = Number(el.value);
        } else {
          nextCfg.roles[rKey][field] = el.value;
        }
      });

      // Embedding & Budget fields
      const embUrl = document.getElementById("cfg-emb-baseurl")?.value;
      const embModel = document.getElementById("cfg-emb-model")?.value;
      const embDims = Number(document.getElementById("cfg-emb-dims")?.value);
      if (embUrl !== undefined) nextCfg.embedding.baseUrl = embUrl;
      if (embModel !== undefined) nextCfg.embedding.modelId = embModel;
      if (embDims > 0) nextCfg.embedding.dimensions = embDims;

      const wMin = Number(document.getElementById("cfg-words-min")?.value);
      const wMax = Number(document.getElementById("cfg-words-max")?.value);
      if (wMin > 0 && wMax >= wMin) {
        nextCfg.project.targetChapterWords = { min: wMin, max: wMax };
      }

      const bActive = Number(
        document.getElementById("cfg-budget-activeindex")?.value,
      );
      const bDream = Number(
        document.getElementById("cfg-budget-dreaming")?.value,
      );
      if (bActive > 0) nextCfg.budgets.activeIndexMaxTokens = bActive;
      if (bDream > 0) nextCfg.budgets.dreamingIntervalChapters = bDream;

      state.busyAction = "保存配置并重载引擎...";
      renderApp();
      try {
        const res = await callRpc("settings.saveConfig", { config: nextCfg });
        state.configState = res.configState;
        state.snapshot = res.snapshot;
        showMutedToast("✓ 配置已保存至 .nove/config.json 并热重载引擎");
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  // L3 Human Gate Modal 3 Exits
  document
    .getElementById("btn-gate-open-manual")
    ?.addEventListener("click", () => {
      const activeChRun = state.snapshot?.runs?.activeChapterRun;
      state.gateManualMode = true;
      state.gateEditTitle = activeChRun?.draft?.title || "";
      state.gateEditContent = activeChRun?.draft?.content || "";
      renderApp();
    });

  document
    .getElementById("btn-gate-cancel-manual")
    ?.addEventListener("click", () => {
      state.gateManualMode = false;
      renderApp();
    });

  document
    .getElementById("btn-gate-submit-manual")
    ?.addEventListener("click", async () => {
      const runId = state.snapshot?.runs?.activeChapterRun?.runId;
      if (!runId) return;
      const title =
        document.getElementById("input-gate-manual-title")?.value ?? "";
      const content =
        document.getElementById("textarea-gate-manual-content")?.value ?? "";
      state.gateManualMode = false;
      state.busyAction = "应用手改草稿并提交落库...";
      renderApp();
      try {
        await callRpc("pipeline.resolveHumanGate", {
          runId,
          decision: { action: "apply_manual_draft", title, content },
        });
        showMutedToast("手改草稿已放行并完成落库");
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-gate-replan")
    ?.addEventListener("click", async () => {
      const runId = state.snapshot?.runs?.activeChapterRun?.runId;
      if (!runId) return;
      const note =
        document.getElementById("input-gate-replan-note")?.value?.trim() ||
        "主创要求重新规划场景节拍";
      state.busyAction = "正在重新排戏...";
      renderApp();
      try {
        await callRpc("pipeline.resolveHumanGate", {
          runId,
          decision: { action: "retry_replan", note },
        });
        await refreshGlobalState({ reloadChapter: true });
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });

  document
    .getElementById("btn-gate-escalate")
    ?.addEventListener("click", async () => {
      const runId = state.snapshot?.runs?.activeChapterRun?.runId;
      if (!runId) return;
      state.busyAction = "升级至中途改纲...";
      renderApp();
      try {
        await callRpc("pipeline.resolveHumanGate", {
          runId,
          decision: {
            action: "escalate_to_amendment",
            initialInput: "从单章审校卡点升级：调整相关设定以消除前文冲突",
          },
        });
        state.activeWorkspace = "blueprint";
        await refreshGlobalState();
      } finally {
        state.busyAction = "";
        renderApp();
      }
    });
}

// ============================================================================
// Live Event Subscription & Bootstrap
// ============================================================================

subscribeEngineEvents((ev) => {
  if (!ev || typeof ev !== "object") return;
  if (ev.type === "agent.stream_delta") {
    state.lastActiveRole = ev.role || "";
    if (ev.deltaType === "text" && ev.textDelta && ev.runId) {
      const prev = state.streamBufferByRun[ev.runId] || "";
      state.streamBufferByRun[ev.runId] = (prev + ev.textDelta).slice(-4000);
    }
    return;
  }

  if (
    ev.type === "run.stage_changed" ||
    ev.type === "engine.status_changed" ||
    ev.type === "canon.committed" ||
    ev.type === "gate.human_required" ||
    ev.type === "engine.error"
  ) {
    if (ev.type === "canon.committed" && ev.asOfChapter > 0) {
      state.selectedChapterNumber = ev.asOfChapter;
    }
    refreshGlobalState({
      reloadChapter: ev.type === "canon.committed",
    }).catch(() => undefined);
  }
});

// Close dropdown on outside click
window.addEventListener("click", (e) => {
  if (
    state.bookDropdownOpen &&
    !e.target.closest("#btn-toggle-book-menu") &&
    !e.target.closest("#book-dropdown-menu")
  ) {
    state.bookDropdownOpen = false;
    renderApp();
  }
});

refreshGlobalState({ reloadChapter: true });
