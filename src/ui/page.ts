import type { SyncScope } from '../types.js';

export interface RenderUiOptions {
  csrfToken: string;
  version: string;
  defaultScope: SyncScope;
}

export function renderUiHtml(options: RenderUiOptions): string {
  const safeVersion = options.version.replace(/[<>&"']/g, '');
  const safeToken = JSON.stringify(options.csrfToken);
  const safeDefaultScope = JSON.stringify(options.defaultScope);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>dotai — Safe Sync</title>
  <style>
    :root {
      --bg: #fafafa;
      --surface: #ffffff;
      --surface-muted: #f4f4f5;
      --border: #e4e4e7;
      --border-strong: #d4d4d8;
      --fg: #18181b;
      --fg-secondary: #52525b;
      --fg-muted: #71717a;
      --primary-bg: #18181b;
      --primary-fg: #ffffff;
      --green: #15803d;
      --green-bg: #f0fdf4;
      --green-border: #bbf7d0;
      --amber: #b45309;
      --amber-bg: #fffbeb;
      --amber-border: #fde68a;
      --red: #b91c1c;
      --red-bg: #fef2f2;
      --red-border: #fecaca;
      --blue: #1d4ed8;
      --blue-bg: #eff6ff;
      --blue-border: #bfdbfe;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    }

    html[data-theme="dark"] {
      --bg: #09090b;
      --surface: #111113;
      --surface-muted: #18181b;
      --border: #27272a;
      --border-strong: #3f3f46;
      --fg: #fafafa;
      --fg-secondary: #a1a1aa;
      --fg-muted: #71717a;
      --primary-bg: #fafafa;
      --primary-fg: #09090b;
      --green: #4ade80;
      --green-bg: #052e16;
      --green-border: #14532d;
      --amber: #fbbf24;
      --amber-bg: #1c1404;
      --amber-border: #78350f;
      --red: #f87171;
      --red-bg: #1f0d10;
      --red-border: #7f1d1d;
      --blue: #60a5fa;
      --blue-bg: #0c192c;
      --blue-border: #1e3a8a;
    }

    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--fg);
      line-height: 1.5;
      font-size: 14px;
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      max-width: 1120px;
      margin: 0 auto;
      padding: 20px 24px 56px;
    }

    /* Flat Header */
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 20px;
    }
    .brand {
      display: flex;
      align-items: baseline;
      gap: 10px;
      flex-wrap: wrap;
    }
    .brand h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    .ver {
      font-family: var(--mono);
      font-size: 12px;
      color: var(--fg-muted);
    }
    .path-text {
      font-family: var(--mono);
      font-size: 12px;
      color: var(--fg-secondary);
      padding-left: 10px;
      border-left: 1px solid var(--border);
      max-width: 380px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .segmented {
      display: inline-flex;
      background: var(--surface-muted);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 2px;
    }
    .segmented button {
      border: 0;
      background: transparent;
      color: var(--fg-secondary);
      font-size: 12px;
      font-weight: 500;
      padding: 4px 10px;
      border-radius: 4px;
      cursor: pointer;
    }
    .segmented button.active {
      background: var(--surface);
      color: var(--fg);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
      font-weight: 600;
    }

    /* Buttons */
    .btn {
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--fg);
      font-size: 12.5px;
      font-weight: 500;
      padding: 6px 12px;
      border-radius: 6px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .btn:hover:not(:disabled) {
      background: var(--surface-muted);
    }
    .btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .btn-primary {
      background: var(--primary-bg);
      color: var(--primary-fg);
      border-color: var(--primary-bg);
    }
    .btn-primary:hover:not(:disabled) {
      opacity: 0.88;
      background: var(--primary-bg);
    }
    .btn-sm {
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--fg-secondary);
      font-size: 11.5px;
      font-weight: 500;
      padding: 3px 9px;
      border-radius: 5px;
      cursor: pointer;
    }
    .btn-sm:hover:not(:disabled) {
      background: var(--surface-muted);
      color: var(--fg);
    }
    .btn-sm:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    /* Alerts */
    .alert-banner {
      display: none;
      background: var(--red-bg);
      border: 1px solid var(--red-border);
      border-left: 3px solid var(--red);
      border-radius: 6px;
      padding: 12px 14px;
      margin-bottom: 16px;
    }
    .alert-banner.show { display: block; }
    .alert-title {
      font-weight: 600;
      font-size: 13px;
      color: var(--red);
      margin-bottom: 4px;
    }
    .alert-item {
      font-family: var(--mono);
      font-size: 12px;
      color: var(--fg);
      margin: 2px 0;
    }
    .alert-hint {
      font-size: 12px;
      color: var(--fg-secondary);
      margin-top: 6px;
    }

    /* Summary Strip */
    .summary-strip {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      margin-bottom: 16px;
      overflow: hidden;
    }
    @media (max-width: 880px) {
      .summary-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .stat {
      padding: 12px 16px;
      border-right: 1px solid var(--border);
    }
    .stat:last-child { border-right: 0; }
    @media (max-width: 880px) {
      .stat { border-bottom: 1px solid var(--border); }
    }
    .stat-label {
      font-size: 11.5px;
      color: var(--fg-muted);
      font-weight: 500;
    }
    .stat-value {
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.02em;
      margin: 2px 0;
    }
    .stat-sub {
      font-size: 11.5px;
      color: var(--fg-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .score-good { color: var(--green); }
    .score-warn { color: var(--amber); }
    .score-bad { color: var(--red); }

    /* Action & Migration Panel */
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      margin-bottom: 16px;
    }
    .toolbar-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 16px;
    }
    .toolbar-row + .toolbar-row {
      border-top: 1px solid var(--border);
      background: var(--bg);
      border-bottom-left-radius: 8px;
      border-bottom-right-radius: 8px;
    }
    .btn-group {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .migrate-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
      color: var(--fg-secondary);
    }
    select {
      background: var(--surface);
      color: var(--fg);
      border: 1px solid var(--border-strong);
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 12.5px;
    }
    .toast {
      margin: 0 16px 12px;
      font-family: var(--mono);
      font-size: 12px;
      padding: 7px 10px;
      border-radius: 6px;
      background: var(--surface-muted);
      border: 1px solid var(--border);
      color: var(--fg-secondary);
      display: none;
    }
    .toast.show { display: block; }
    .toast.ok {
      background: var(--green-bg);
      border-color: var(--green-border);
      color: var(--green);
    }
    .toast.err {
      background: var(--red-bg);
      border-color: var(--red-border);
      color: var(--red);
    }

    /* Two-column Workspace */
    .main-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin-bottom: 16px;
    }
    @media (max-width: 900px) {
      .main-grid { grid-template-columns: 1fr; }
    }
    .panel-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
    }
    .panel-title {
      font-size: 13.5px;
      font-weight: 600;
      margin: 0;
    }
    .muted-count {
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--fg-muted);
    }

    /* Hairline Lists */
    .list-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 16px;
      border-bottom: 1px solid var(--border);
    }
    .list-row:last-child { border-bottom: 0; }
    .list-row.dim { opacity: 0.45; }
    .tool-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .tool-name {
      font-size: 13px;
      font-weight: 500;
    }
    .tool-path {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--fg-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 240px;
    }
    .tool-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .tok {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--fg-muted);
    }

    /* Semantic Tags */
    .tag {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      font-weight: 500;
      padding: 2px 7px;
      border-radius: 999px;
      border: 1px solid var(--border);
      color: var(--fg-secondary);
      background: var(--surface-muted);
      white-space: nowrap;
    }
    .tag-ok {
      color: var(--green);
      background: var(--green-bg);
      border-color: var(--green-border);
    }
    .tag-warn {
      color: var(--amber);
      background: var(--amber-bg);
      border-color: var(--amber-border);
    }
    .tag-err {
      color: var(--red);
      background: var(--red-bg);
      border-color: var(--red-border);
    }
    .tag-info {
      color: var(--blue);
      background: var(--blue-bg);
      border-color: var(--blue-border);
    }

    .findings-scroll {
      max-height: 410px;
      overflow-y: auto;
    }
    .finding-row {
      padding: 10px 16px;
      border-bottom: 1px solid var(--border);
    }
    .finding-row:last-child { border-bottom: 0; }
    .finding-meta {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 3px;
      flex-wrap: wrap;
    }
    .finding-file {
      font-family: var(--mono);
      font-size: 12px;
      font-weight: 600;
    }
    .finding-code {
      font-family: var(--mono);
      font-size: 11px;
      color: var(--fg-muted);
    }
    .finding-msg {
      font-size: 12.5px;
      color: var(--fg-secondary);
    }

    /* Diff Drawer */
    .diff-drawer { display: none; }
    .diff-drawer.show { display: block; }
    .diff-box { padding: 12px 16px; }
    .diff-file {
      border: 1px solid var(--border);
      border-radius: 6px;
      margin-bottom: 10px;
      overflow: hidden;
    }
    .diff-file:last-child { margin-bottom: 0; }
    .diff-file-head {
      padding: 6px 10px;
      background: var(--surface-muted);
      border-bottom: 1px solid var(--border);
      font-family: var(--mono);
      font-size: 11.5px;
      display: flex;
      justify-content: space-between;
    }
    .diff-lines {
      font-family: var(--mono);
      font-size: 11.5px;
      padding: 6px 0;
      overflow-x: auto;
      background: var(--surface);
    }
    .dl { padding: 1px 10px; white-space: pre; }
    .dl-add { background: var(--green-bg); color: var(--green); }
    .dl-rem { background: var(--red-bg); color: var(--red); }
    .dl-ctx { color: var(--fg-muted); }

    /* Underline Tabs */
    .tabs {
      display: flex;
      gap: 18px;
      padding: 0 16px;
      border-bottom: 1px solid var(--border);
    }
    .tab-btn {
      border: 0;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: var(--fg-muted);
      padding: 10px 2px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .tab-btn:hover { color: var(--fg); }
    .tab-btn.active {
      color: var(--fg);
      border-bottom-color: var(--fg);
      font-weight: 600;
    }

    .asset-grid {
      padding: 16px;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 12px;
    }
    .asset-card {
      padding: 12px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg);
    }
    .asset-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 4px;
    }
    .asset-title {
      font-size: 13px;
      font-weight: 600;
      font-family: var(--mono);
    }
    .asset-sub {
      font-size: 12px;
      color: var(--fg-secondary);
      margin-bottom: 8px;
    }
    .asset-code {
      font-family: var(--mono);
      font-size: 11.5px;
      color: var(--fg-secondary);
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 5px;
      padding: 8px;
      max-height: 96px;
      overflow: hidden;
      white-space: pre-wrap;
    }
    .rule-editor {
      width: 100%;
      min-height: 110px;
      font-family: var(--mono);
      font-size: 12px;
      background: var(--surface);
      color: var(--fg);
      border: 1px solid var(--fg);
      border-radius: 5px;
      padding: 8px;
      resize: vertical;
      margin-bottom: 8px;
    }
    .notice-strip {
      grid-column: 1 / -1;
      padding: 9px 12px;
      border-radius: 6px;
      background: var(--amber-bg);
      border: 1px solid var(--amber-border);
      color: var(--amber);
      font-size: 12px;
    }
    .notice-info {
      background: var(--surface-muted);
      border-color: var(--border);
      color: var(--fg-secondary);
    }
    .empty-note {
      padding: 16px;
      color: var(--fg-muted);
      font-size: 13px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <h1>dotai</h1>
        <span class="ver">v${safeVersion}</span>
        <span id="rootPathBadge" class="path-text" title="">...</span>
      </div>
      <div class="controls">
        <div class="segmented" role="group" aria-label="Scope">
          <button id="scopeProjectBtn" type="button" data-i18n="scopeProject">Project</button>
          <button id="scopeGlobalBtn" type="button" data-i18n="scopeGlobal">Global (PC)</button>
        </div>
        <div class="segmented" role="group" aria-label="Language">
          <button id="langEnBtn" type="button">EN</button>
          <button id="langEsBtn" type="button">ES</button>
        </div>
        <button id="themeToggleBtn" class="btn" type="button" title="Toggle theme">&#9680;</button>
        <button id="refreshBtn" class="btn" type="button" data-i18n="refresh">Refresh</button>
      </div>
    </header>

    <section id="secretBanner" class="alert-banner" role="alert">
      <div class="alert-title" data-i18n="secretBannerTitle">Safe Sync blocked writing: hardcoded secrets detected in MCP config</div>
      <div id="secretBannerItems"></div>
      <div class="alert-hint" data-i18n="secretBannerHint">Replace raw tokens with \${ENV_VAR} in .dotai/mcp.json before syncing.</div>
    </section>

    <section id="unicodeBanner" class="alert-banner" role="alert">
      <div class="alert-title" data-i18n="unicodeBannerTitle">Safe Sync blocked writing: hidden Unicode prompt-injection characters detected</div>
      <div id="unicodeBannerItems"></div>
      <div style="margin-top:8px;">
        <button id="unicodeFixBtn" class="btn-sm" type="button" data-i18n="stripUnicodeBtn">Strip Hidden Unicode (Auto-Fix)</button>
      </div>
    </section>

    <section id="lockBanner" class="alert-banner" role="alert">
      <div class="alert-title" data-i18n="lockBannerTitle">Safe Sync blocked writing: MCP or skill changes differ from .dotai/lock.json</div>
      <div id="lockBannerItems"></div>
      <div style="margin-top:8px;">
        <button id="approveLockBtn" class="btn-sm" type="button" data-i18n="approveLockBtn">Approve &amp; Update Lockfile</button>
      </div>
    </section>

    <section class="summary-strip">
      <div class="stat">
        <div class="stat-label" data-i18n="kpiHealth">Health Score</div>
        <div id="kpiScore" class="stat-value">--</div>
        <div id="kpiScoreSub" class="stat-sub">...</div>
      </div>
      <div class="stat">
        <div class="stat-label" data-i18n="kpiTools">Detected Tools</div>
        <div id="kpiDetected" class="stat-value">--</div>
        <div id="kpiDetectedSub" class="stat-sub">...</div>
      </div>
      <div class="stat">
        <div class="stat-label" data-i18n="kpiAssets">.dotai/ Source</div>
        <div id="kpiAssets" class="stat-value">--</div>
        <div id="kpiAssetsSub" class="stat-sub">...</div>
      </div>
      <div class="stat">
        <div class="stat-label" data-i18n="kpiTokens">Context Budget</div>
        <div id="kpiTokens" class="stat-value">--</div>
        <div id="kpiTokensSub" class="stat-sub">...</div>
      </div>
      <div class="stat">
        <div class="stat-label" data-i18n="kpiIntegrity">Integrity</div>
        <div style="margin-top:6px;"><span id="lockStatusPill" class="tag">Unlocked</span></div>
        <div class="stat-sub" style="margin-top:4px;">.dotai/lock.json</div>
      </div>
    </section>

    <section class="panel">
      <div class="toolbar-row">
        <div class="btn-group">
          <button id="syncBtn" class="btn btn-primary" type="button" data-i18n="syncBtn">Sync Selected</button>
          <button id="diffBtn" class="btn" type="button" data-i18n="diffBtn">Preview Diff</button>
          <button id="importBtn" class="btn" type="button" data-i18n="importBtn">Import Detected</button>
          <button id="lockBtn" class="btn" type="button" data-i18n="lockBtn">Lock Configs</button>
          <button id="initBtn" class="btn" type="button" data-i18n="initBtn">Initialize .dotai/</button>
        </div>
      </div>
      <div class="toolbar-row">
        <div class="migrate-row">
          <span data-i18n="migrateLabel">Migrate:</span>
          <select id="migrateFrom"></select>
          <span>&rarr;</span>
          <select id="migrateTo"></select>
          <select id="migrateConflict">
            <option value="skip" data-i18n="conflictSkip">Skip unmanaged files</option>
            <option value="overwrite" data-i18n="conflictOverwrite">Overwrite existing</option>
          </select>
          <button id="migrateBtn" class="btn" type="button" data-i18n="migrateBtn">Migrate</button>
        </div>
      </div>
      <div id="actionToast" class="toast"></div>
      <div id="migrateToast" class="toast"></div>
    </section>

    <section id="diffDrawer" class="panel diff-drawer">
      <div class="panel-head">
        <h2 class="panel-title" data-i18n="diffTitle">Pending Changes</h2>
        <button id="closeDiffBtn" class="btn-sm" type="button" data-i18n="close">Close</button>
      </div>
      <div id="diffContent" class="diff-box"></div>
    </section>

    <section class="main-grid">
      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title" data-i18n="toolsTitle">AI Tools</h2>
          <span id="toolsScopeLabel" class="muted-count">Project</span>
        </div>
        <div id="toolsList"></div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <h2 class="panel-title" data-i18n="findingsTitle">Audit &amp; Security</h2>
          <div class="btn-group">
            <button id="autoFixBtn" class="btn-sm" type="button" data-i18n="autoFixBtn" disabled>Auto-Fix</button>
            <span id="findingsBadge" class="muted-count">0</span>
          </div>
        </div>
        <div id="findingsList" class="findings-scroll"></div>
      </div>
    </section>

    <section class="panel">
      <div class="tabs">
        <button class="tab-btn active" data-tab="rules" type="button" data-i18n="tabRules">Rules</button>
        <button class="tab-btn" data-tab="skills" type="button" data-i18n="tabSkills">Skills</button>
        <button class="tab-btn" data-tab="mcp" type="button" data-i18n="tabMcp">MCP Servers</button>
        <button class="tab-btn" data-tab="ignore" type="button" data-i18n="tabIgnore">Ignore</button>
      </div>
      <div id="assetsGrid" class="asset-grid"></div>
    </section>
  </div>

  <script>
    (function () {
      var CSRF_TOKEN = ${safeToken};
      var state = null;
      var currentScope = ${safeDefaultScope};
      var currentLang = (navigator.language || '').toLowerCase().indexOf('es') === 0 ? 'es' : 'en';
      var currentTheme = 'light';
      try {
        var savedTheme = localStorage.getItem('dotai-ui-theme');
        if (savedTheme === 'dark' || savedTheme === 'light') currentTheme = savedTheme;
      } catch (e) {}
      var currentTab = 'rules';
      var selectedTargets = {};
      var editingSlug = null;
      var mcpProbeReport = null;
      var probingMcp = false;

      var I18N = {
        en: {
          scopeProject: 'Project',
          scopeGlobal: 'Global',
          refresh: 'Refresh',
          secretBannerTitle: 'Safe Sync blocked writing: hardcoded secrets detected in MCP config',
          secretBannerHint: 'Replace raw tokens with \${ENV_VAR} in .dotai/mcp.json before syncing.',
          unicodeBannerTitle: 'Safe Sync blocked writing: hidden Unicode prompt-injection characters detected',
          stripUnicodeBtn: 'Strip Hidden Unicode (Auto-Fix)',
          lockBannerTitle: 'Safe Sync blocked writing: MCP or skill changes differ from .dotai/lock.json',
          approveLockBtn: 'Approve & Update Lockfile',
          kpiHealth: 'Health Score',
          kpiTools: 'Detected Tools',
          kpiAssets: '.dotai/ Source',
          kpiTokens: 'Context Budget',
          kpiIntegrity: 'Integrity',
          lockBtn: 'Lock Configs',
          lockLocked: 'Locked',
          lockUnlocked: 'Unlocked',
          lockDrift: 'Drift',
          probeMcpBtn: 'Measure MCP Tokens (tools/list)',
          probingMcp: 'Probing MCP servers...',
          probeSummaryTitle: 'Measured MCP Token Tax',
          autoFixBtn: 'Auto-Fix',
          migrateLabel: 'Migrate:',
          conflictSkip: 'Skip unmanaged files',
          conflictOverwrite: 'Overwrite existing',
          migrateBtn: 'Migrate',
          initBtn: 'Initialize .dotai/',
          importBtn: 'Import Detected',
          diffBtn: 'Preview Diff',
          syncBtn: 'Sync Selected',
          diffTitle: 'Pending Changes',
          close: 'Close',
          toolsTitle: 'AI Tools',
          findingsTitle: 'Audit & Security',
          tabRules: 'Rules',
          tabSkills: 'Skills',
          tabMcp: 'MCP Servers',
          tabIgnore: 'Ignore',
          editBtn: 'Edit',
          saveBtn: 'Save',
          cancelBtn: 'Cancel',
          enableBtn: 'Enable',
          disableBtn: 'Disable',
          mcpTaxWarn: 'MCP Token Tax: {count} active MCP servers inject schemas into every prompt. Disable unused ones to save context.',
          ignoreHelp: 'Synced to .cursorignore, .clineignore, and .codeiumignore. Note: ignore files filter AI context and do not replace OS sandboxing.',
          noIssues: 'No issues found. Clean context, no secrets, no broken paths.',
          notInit: 'Not initialized yet — click "Initialize .dotai/" or "Import Detected".',
          detected: 'Detected',
          synced: 'Synced',
          pending: 'Pending',
          conflict: 'Conflict',
          unsupportedGlobal: 'Project-only',
          noAssets: 'No items in this tab.',
          diffEmpty: 'Everything is in sync. No pending diffs.'
        },
        es: {
          scopeProject: 'Proyecto',
          scopeGlobal: 'Global',
          refresh: 'Actualizar',
          secretBannerTitle: 'Safe Sync bloqueó la escritura: hay secretos en la config MCP',
          secretBannerHint: 'Sustituye los tokens reales por \${ENV_VAR} en .dotai/mcp.json antes de sincronizar.',
          unicodeBannerTitle: 'Safe Sync bloqueó la escritura: se detectó Unicode oculto en reglas o skills',
          stripUnicodeBtn: 'Limpiar Unicode oculto (Auto-Fix)',
          lockBannerTitle: 'Safe Sync bloqueó la escritura: hay cambios frente a .dotai/lock.json',
          approveLockBtn: 'Aprobar y actualizar Lockfile',
          kpiHealth: 'Salud',
          kpiTools: 'IAs detectadas',
          kpiAssets: 'Origen .dotai/',
          kpiTokens: 'Contexto',
          kpiIntegrity: 'Integridad',
          lockBtn: 'Bloquear hashes',
          lockLocked: 'Verificado',
          lockUnlocked: 'Sin lockfile',
          lockDrift: 'Cambio detectado',
          probeMcpBtn: 'Medir tokens MCP (tools/list)',
          probingMcp: 'Consultando MCPs...',
          probeSummaryTitle: 'Consumo real de tokens MCP',
          autoFixBtn: 'Auto-Fix',
          migrateLabel: 'Migrar:',
          conflictSkip: 'Respetar manuales',
          conflictOverwrite: 'Sobrescribir',
          migrateBtn: 'Migrar',
          initBtn: 'Inicializar .dotai/',
          importBtn: 'Importar detectadas',
          diffBtn: 'Ver cambios',
          syncBtn: 'Sincronizar',
          diffTitle: 'Cambios pendientes',
          close: 'Cerrar',
          toolsTitle: 'Herramientas de IA',
          findingsTitle: 'Auditoría y seguridad',
          tabRules: 'Reglas',
          tabSkills: 'Skills',
          tabMcp: 'Servidores MCP',
          tabIgnore: 'Ignore',
          editBtn: 'Editar',
          saveBtn: 'Guardar',
          cancelBtn: 'Cancelar',
          enableBtn: 'Activar',
          disableBtn: 'Desactivar',
          mcpTaxWarn: 'Aviso MCP: {count} servidores activos cargan esquemas en cada chat. Desactiva los que no uses.',
          ignoreHelp: 'Sincronizado a .cursorignore, .clineignore y .codeiumignore. Filtra el contexto de la IA; no sustituye al sandbox del SO.',
          noIssues: 'Todo limpio. Sin secretos, sin rutas rotas y presupuesto saludable.',
          notInit: 'Aún no inicializado — pulsa "Inicializar .dotai/" o "Importar detectadas".',
          detected: 'Detectada',
          synced: 'Al día',
          pending: 'Pendiente',
          conflict: 'Conflicto',
          unsupportedGlobal: 'Solo proyecto',
          noAssets: 'No hay elementos en esta pestaña.',
          diffEmpty: 'Todo está al día. No hay cambios pendientes.'
        }
      };

      function t(key) {
        return (I18N[currentLang] && I18N[currentLang][key]) || I18N.en[key] || key;
      }

      function esc(str) {
        return String(str == null ? '' : str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function applyTheme() {
        document.documentElement.setAttribute('data-theme', currentTheme);
        document.getElementById('themeToggleBtn').textContent = currentTheme === 'dark' ? '☀' : '◐';
      }

      function applyI18n() {
        document.documentElement.lang = currentLang;
        document.getElementById('langEnBtn').classList.toggle('active', currentLang === 'en');
        document.getElementById('langEsBtn').classList.toggle('active', currentLang === 'es');
        document.getElementById('scopeProjectBtn').classList.toggle('active', currentScope === 'project');
        document.getElementById('scopeGlobalBtn').classList.toggle('active', currentScope === 'global');

        var els = document.querySelectorAll('[data-i18n]');
        for (var i = 0; i < els.length; i++) {
          var key = els[i].getAttribute('data-i18n');
          if (key) els[i].textContent = t(key);
        }
      }

      function showToast(id, msg, isErr) {
        var el = document.getElementById(id);
        el.textContent = msg;
        el.className = 'toast show ' + (isErr ? 'err' : 'ok');
      }

      async function apiGet(url) {
        var res = await fetch(url);
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Request failed');
        return data;
      }

      async function apiPost(url, body) {
        var res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Dotai-Token': CSRF_TOKEN
          },
          body: JSON.stringify(body)
        });
        var data = await res.json();
        if (!res.ok) {
          var err = new Error(data.error || 'Action failed');
          err.payload = data;
          throw err;
        }
        return data;
      }

      function renderState() {
        if (!state) return;
        applyTheme();
        applyI18n();

        var pathBadge = document.getElementById('rootPathBadge');
        pathBadge.textContent = state.rootDir;
        pathBadge.title = state.rootDir;
        document.getElementById('toolsScopeLabel').textContent =
          currentScope === 'global' ? t('scopeGlobal') : t('scopeProject');

        var score = state.audit.score;
        var scoreEl = document.getElementById('kpiScore');
        scoreEl.textContent = state.initialized ? (score + '/100') : '--';
        scoreEl.className = 'stat-value ' + (!state.initialized ? '' : score >= 85 ? 'score-good' : score >= 60 ? 'score-warn' : 'score-bad');
        document.getElementById('kpiScoreSub').textContent = state.initialized
          ? state.audit.summary.errors + ' err · ' + state.audit.summary.warnings + ' warn · ' + state.audit.summary.infos + ' info'
          : t('notInit');

        var detectedTools = state.tools.filter(function (x) { return x.detected; });
        document.getElementById('kpiDetected').textContent = detectedTools.length + ' / ' + state.tools.filter(function (x) { return x.supportedInScope; }).length;
        document.getElementById('kpiDetectedSub').textContent = detectedTools.length > 0
          ? detectedTools.map(function (x) { return x.target; }).join(', ')
          : '—';

        var mcpCount = Object.keys((state.mcp && state.mcp.servers) || {}).length;
        document.getElementById('kpiAssets').textContent = state.rules.length + 'R · ' + state.skills.length + 'S · ' + mcpCount + 'M';
        document.getElementById('kpiAssetsSub').textContent = state.initialized ? '.dotai/' : t('notInit');

        var maxBudget = state.audit.budgets.reduce(function (acc, b) {
          return b.estimatedTokens > acc ? b.estimatedTokens : acc;
        }, 0);
        document.getElementById('kpiTokens').textContent = state.initialized ? ('~' + maxBudget) : '--';
        document.getElementById('kpiTokensSub').textContent = state.audit.budgets.length > 0
          ? state.audit.budgets.length + ' targets'
          : '—';

        var banner = document.getElementById('secretBanner');
        var bannerItems = document.getElementById('secretBannerItems');
        if (state.sync.blockedBySecrets && state.sync.secretFindings.length > 0) {
          banner.classList.add('show');
          bannerItems.innerHTML = state.sync.secretFindings.map(function (f) {
            return '<div class="alert-item">• [' + esc(f.server) + '] ' + esc(f.location) + ' (' + esc(f.rule) + ': ' + esc(f.preview) + ')</div>';
          }).join('');
        } else {
          banner.classList.remove('show');
          bannerItems.innerHTML = '';
        }

        var uBanner = document.getElementById('unicodeBanner');
        var uItems = document.getElementById('unicodeBannerItems');
        if (state.sync.blockedByUnicode && state.sync.unicodeFindings && state.sync.unicodeFindings.length > 0) {
          uBanner.classList.add('show');
          uItems.innerHTML = state.sync.unicodeFindings.map(function (u) {
            return '<div class="alert-item">• ' + esc(u.file) + ' (' + u.count + ' hidden: ' + esc(u.categories.join(', ')) + ')</div>';
          }).join('');
        } else {
          uBanner.classList.remove('show');
          uItems.innerHTML = '';
        }

        var hasFixable = state.audit.findings.some(function (f) {
          return f.code === 'hidden-unicode' || f.code === 'ignore-missing-env';
        });
        document.getElementById('autoFixBtn').disabled = !hasFixable;

        var lockBanner = document.getElementById('lockBanner');
        var lockItems = document.getElementById('lockBannerItems');
        var lockPill = document.getElementById('lockStatusPill');
        if (state.lockfile && state.lockfile.exists) {
          if (state.lockfile.drift && state.lockfile.drift.length > 0) {
            lockPill.textContent = t('lockDrift') + ' (' + state.lockfile.drift.length + ')';
            lockPill.className = 'tag tag-err';
          } else {
            lockPill.textContent = t('lockLocked');
            lockPill.className = 'tag tag-ok';
          }
        } else {
          lockPill.textContent = t('lockUnlocked');
          lockPill.className = 'tag';
        }

        if (state.sync.blockedByLockDrift && state.sync.lockDrift && state.sync.lockDrift.length > 0) {
          lockBanner.classList.add('show');
          lockItems.innerHTML = state.sync.lockDrift.map(function (d) {
            return '<div class="alert-item">• [' + esc(d.kind) + '] ' + esc(d.id) + ' (' + esc(d.change) + ')</div>';
          }).join('');
        } else {
          lockBanner.classList.remove('show');
          lockItems.innerHTML = '';
        }

        document.getElementById('lockBtn').disabled = !state.initialized;
        document.getElementById('initBtn').disabled = state.initialized;
        document.getElementById('syncBtn').disabled = !state.initialized;
        document.getElementById('diffBtn').disabled = !state.initialized;

        var supportedTools = state.tools.filter(function (x) { return x.supportedInScope; });
        var fromSel = document.getElementById('migrateFrom');
        var toSel = document.getElementById('migrateTo');
        var prevFrom = fromSel.value;
        var prevTo = toSel.value;
        fromSel.innerHTML = supportedTools.map(function (x) {
          return '<option value="' + esc(x.target) + '">' + esc(x.label) + (x.detected ? ' *' : '') + '</option>';
        }).join('');
        toSel.innerHTML = supportedTools.map(function (x) {
          return '<option value="' + esc(x.target) + '">' + esc(x.label) + '</option>';
        }).join('');
        if (prevFrom && supportedTools.some(function (x) { return x.target === prevFrom; })) {
          fromSel.value = prevFrom;
        } else {
          var firstDet = supportedTools.find(function (x) { return x.detected; });
          if (firstDet) fromSel.value = firstDet.target;
        }
        if (prevTo && supportedTools.some(function (x) { return x.target === prevTo; })) {
          toSel.value = prevTo;
        } else {
          var altTool = supportedTools.find(function (x) { return x.target !== fromSel.value; });
          if (altTool) toSel.value = altTool.target;
        }

        if (Object.keys(selectedTargets).length === 0) {
          state.configTargets.forEach(function (tg) { selectedTargets[tg] = true; });
        }

        var budgetByTarget = {};
        state.audit.budgets.forEach(function (b) { budgetByTarget[b.target] = b; });

        var filesByTarget = {};
        state.sync.files.forEach(function (f) {
          if (!filesByTarget[f.target]) filesByTarget[f.target] = [];
          filesByTarget[f.target].push(f);
        });

        var toolsHtml = state.tools.map(function (tool) {
          var checked = Boolean(selectedTargets[tool.target]) && tool.supportedInScope;
          var tFiles = filesByTarget[tool.target] || [];
          var hasConflict = tFiles.some(function (f) { return f.status === 'conflict'; });
          var hasPending = tFiles.some(function (f) { return f.status === 'created' || f.status === 'updated' || f.status === 'deleted'; });
          var statusBadge = !tool.supportedInScope
            ? '<span class="tag">' + esc(t('unsupportedGlobal')) + '</span>'
            : hasConflict
              ? '<span class="tag tag-err">' + esc(t('conflict')) + '</span>'
              : hasPending
                ? '<span class="tag tag-warn">' + esc(t('pending')) + '</span>'
                : state.initialized && tFiles.length > 0
                  ? '<span class="tag tag-ok">' + esc(t('synced')) + '</span>'
                  : '';
          var detBadge = tool.detected
            ? '<span class="tag tag-info">' + esc(t('detected')) + ' (' + tool.ruleCount + 'R/' + tool.skillCount + 'S/' + tool.mcpCount + 'M)</span>'
            : '';
          var b = budgetByTarget[tool.target];
          var tokInfo = b ? ('~' + b.estimatedTokens + ' tok') : '';

          return '<div class="list-row ' + (tool.supportedInScope ? '' : 'dim') + '">' +
            '<div class="tool-left">' +
            '<input type="checkbox" class="tool-chk" data-target="' + esc(tool.target) + '" ' + (checked ? 'checked' : '') + ' ' + (tool.supportedInScope ? '' : 'disabled') + ' />' +
            '<div style="min-width:0;"><div class="tool-name">' + esc(tool.label) + '</div>' +
            '<div class="tool-path">' + esc(tool.pathsFound.join(', ') || tool.target) + '</div></div>' +
            '</div>' +
            '<div class="tool-right"><span class="tok">' + esc(tokInfo) + '</span>' + detBadge + statusBadge + '</div></div>';
        }).join('');

        var toolsList = document.getElementById('toolsList');
        toolsList.innerHTML = toolsHtml;
        var chks = toolsList.querySelectorAll('.tool-chk');
        for (var j = 0; j < chks.length; j++) {
          chks[j].addEventListener('change', function (e) {
            var tg = e.target.getAttribute('data-target');
            if (tg) selectedTargets[tg] = e.target.checked;
          });
        }

        document.getElementById('findingsBadge').textContent = String(state.audit.findings.length);
        var findingsEl = document.getElementById('findingsList');
        if (!state.initialized) {
          findingsEl.innerHTML = '<div class="empty-note">' + esc(t('notInit')) + '</div>';
        } else if (state.audit.findings.length === 0) {
          findingsEl.innerHTML = '<div class="empty-note" style="color:var(--green)">' + esc(t('noIssues')) + '</div>';
        } else {
          findingsEl.innerHTML = state.audit.findings.map(function (f) {
            var cls = f.severity === 'error' ? 'tag-err' : f.severity === 'warn' ? 'tag-warn' : 'tag-info';
            return '<div class="finding-row">' +
              '<div class="finding-meta"><span class="tag ' + cls + '">' + esc(f.severity) + '</span>' +
              '<span class="finding-file">' + esc(f.file) + '</span>' +
              '<span class="finding-code">' + esc(f.code) + '</span></div>' +
              '<div class="finding-msg">' + esc(f.message) + '</div></div>';
          }).join('');
        }

        renderAssets();
      }

      function renderAssets() {
        if (!state) return;
        var grid = document.getElementById('assetsGrid');
        var tabBtns = document.querySelectorAll('.tab-btn');
        for (var i = 0; i < tabBtns.length; i++) {
          tabBtns[i].classList.toggle('active', tabBtns[i].getAttribute('data-tab') === currentTab);
        }

        if (currentTab === 'rules') {
          if (state.rules.length === 0) {
            grid.innerHTML = '<div class="empty-note">' + esc(t('noAssets')) + '</div>';
            return;
          }
          grid.innerHTML = state.rules.map(function (r) {
            var isEditing = editingSlug === r.slug;
            var bodyHtml = isEditing
              ? '<textarea class="rule-editor" id="ruleEditorText">' + esc(r.content || r.preview) + '</textarea>' +
                '<div style="display:flex;gap:6px;">' +
                '<button class="btn btn-primary btn-sm save-rule-btn" data-slug="' + esc(r.slug) + '" type="button">' + esc(t('saveBtn')) + '</button>' +
                '<button class="btn-sm cancel-rule-btn" type="button">' + esc(t('cancelBtn')) + '</button></div>'
              : '<div class="asset-code">' + esc(r.preview) + '</div>';
            var editAction = isEditing
              ? ''
              : '<button class="btn-sm edit-rule-btn" data-slug="' + esc(r.slug) + '" type="button">' + esc(t('editBtn')) + '</button>';
            return '<div class="asset-card">' +
              '<div class="asset-head"><div class="asset-title">' + esc(r.slug) + '.md</div>' + editAction + '</div>' +
              '<div class="asset-sub">' + esc(r.description) + ' · ' + r.lines + ' lines · ~' + r.tokens + ' tok</div>' +
              bodyHtml + '</div>';
          }).join('');

          var editBtns = grid.querySelectorAll('.edit-rule-btn');
          for (var ei = 0; ei < editBtns.length; ei++) {
            editBtns[ei].addEventListener('click', function (e) {
              editingSlug = e.target.getAttribute('data-slug');
              renderAssets();
            });
          }
          var cancelBtns = grid.querySelectorAll('.cancel-rule-btn');
          for (var ci = 0; ci < cancelBtns.length; ci++) {
            cancelBtns[ci].addEventListener('click', function () {
              editingSlug = null;
              renderAssets();
            });
          }
          var saveBtns = grid.querySelectorAll('.save-rule-btn');
          for (var si = 0; si < saveBtns.length; si++) {
            saveBtns[si].addEventListener('click', async function (e) {
              var slug = e.target.getAttribute('data-slug');
              var txt = document.getElementById('ruleEditorText');
              if (!slug || !txt) return;
              try {
                await apiPost('/api/rule/save', { scope: currentScope, slug: slug, content: txt.value });
                editingSlug = null;
                showToast('actionToast', 'Saved ' + slug + '.md', false);
                await loadState();
              } catch (err) {
                showToast('actionToast', err.message, true);
              }
            });
          }
        } else if (currentTab === 'skills') {
          if (state.skills.length === 0) {
            grid.innerHTML = '<div class="empty-note">' + esc(t('noAssets')) + '</div>';
            return;
          }
          grid.innerHTML = state.skills.map(function (s) {
            return '<div class="asset-card">' +
              '<div class="asset-head"><div class="asset-title">' + esc(s.slug) + '/</div></div>' +
              '<div class="asset-sub">' + s.files + ' file(s) · ' + s.lines + ' lines · ~' + s.tokens + ' tok</div></div>';
          }).join('');
        } else if (currentTab === 'mcp') {
          var servers = (state.mcp && state.mcp.servers) || {};
          var keys = Object.keys(servers);
          if (keys.length === 0) {
            grid.innerHTML = '<div class="empty-note">' + esc(t('noAssets')) + '</div>';
            return;
          }
          var activeCount = keys.filter(function (k) { return !servers[k].disabled; }).length;
          var taxBanner = activeCount >= 5
            ? '<div class="notice-strip">' + esc(t('mcpTaxWarn').replace('{count}', String(activeCount))) + '</div>'
            : '';

          var probeSummaryHtml = '';
          if (mcpProbeReport) {
            var rows = mcpProbeReport.servers.map(function (ps) {
              var detail = ps.status === 'ok'
                ? (ps.toolCount + ' tool(s) · ~' + ps.estimatedTokens + ' tok (' + ps.durationMs + 'ms)')
                : (ps.status + ': ' + (ps.error || ''));
              return '<div class="asset-sub" style="margin:3px 0;">• <b>' + esc(ps.server) + '</b> [' + esc(ps.transport) + '] — ' + esc(detail) + '</div>';
            }).join('');
            var warnRows = (mcpProbeReport.warnings || []).map(function (w) {
              return '<div class="asset-sub" style="color:var(--amber);margin:3px 0;">! ' + esc(w.message) + '</div>';
            }).join('');
            probeSummaryHtml = '<div class="asset-card" style="grid-column:1 / -1;">' +
              '<div class="asset-head"><div class="asset-title">' + esc(t('probeSummaryTitle')) + ': ' + mcpProbeReport.totalTools + ' tool(s) · ~' + mcpProbeReport.totalEstimatedTokens + ' tok</div></div>' +
              rows + warnRows + '</div>';
          }

          var probeBarHtml = '<div style="grid-column:1 / -1;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<button id="probeMcpBtn" class="btn" type="button" ' + (probingMcp || activeCount === 0 ? 'disabled' : '') + '>' + esc(probingMcp ? t('probingMcp') : t('probeMcpBtn')) + '</button>' +
            '</div>';

          grid.innerHTML = taxBanner + probeBarHtml + probeSummaryHtml + keys.map(function (name) {
            var srv = servers[name];
            var isDisabled = Boolean(srv.disabled);
            var probed = mcpProbeReport && mcpProbeReport.servers.find(function (s) { return s.server === name; });
            var tokBadge = probed && probed.status === 'ok'
              ? ' <span class="tag tag-info">' + probed.toolCount + ' tools · ~' + probed.estimatedTokens + ' tok</span>'
              : '';
            return '<div class="asset-card">' +
              '<div class="asset-head">' +
              '<div class="asset-title">' + esc(name) + (isDisabled ? ' <span class="tag">disabled</span>' : ' <span class="tag tag-ok">active</span>') + tokBadge + '</div>' +
              '<button class="btn-sm mcp-toggle-btn" data-server="' + esc(name) + '" data-disabled="' + (isDisabled ? 'false' : 'true') + '" type="button">' + esc(isDisabled ? t('enableBtn') : t('disableBtn')) + '</button>' +
              '</div>' +
              '<div class="asset-code">' + esc(JSON.stringify(srv, null, 2)) + '</div></div>';
          }).join('');

          var probeBtn = document.getElementById('probeMcpBtn');
          if (probeBtn) {
            probeBtn.addEventListener('click', async function () {
              probingMcp = true;
              renderAssets();
              try {
                mcpProbeReport = await apiPost('/api/mcp/probe', { scope: currentScope });
                showToast('actionToast', 'MCP probe: ' + mcpProbeReport.totalTools + ' tool(s), ~' + mcpProbeReport.totalEstimatedTokens + ' tok.', false);
              } catch (err) {
                showToast('actionToast', err.message, true);
              } finally {
                probingMcp = false;
                renderAssets();
              }
            });
          }

          var toggleBtns = grid.querySelectorAll('.mcp-toggle-btn');
          for (var ti = 0; ti < toggleBtns.length; ti++) {
            toggleBtns[ti].addEventListener('click', async function (e) {
              var serverName = e.target.getAttribute('data-server');
              var nextDisabled = e.target.getAttribute('data-disabled') === 'true';
              if (!serverName) return;
              try {
                await apiPost('/api/mcp/toggle', {
                  scope: currentScope,
                  serverName: serverName,
                  disabled: nextDisabled
                });
                showToast('actionToast', serverName + ': ' + (nextDisabled ? 'disabled' : 'enabled'), false);
                await loadState();
              } catch (err) {
                showToast('actionToast', err.message, true);
              }
            });
          }
        } else {
          var patterns = state.ignorePatterns || [];
          if (patterns.length === 0) {
            grid.innerHTML = '<div class="empty-note">' + esc(t('noAssets')) + '</div>';
            return;
          }
          grid.innerHTML = '<div class="notice-strip notice-info">' + esc(t('ignoreHelp')) + '</div>' +
            '<div class="asset-card" style="grid-column:1 / -1;"><div class="asset-title">.dotai/ignore (' + patterns.length + ')</div>' +
            '<div class="asset-code" style="max-height:220px;">' + esc(patterns.join('\\n')) + '</div></div>';
        }
      }

      function getCheckedTargets() {
        if (!state) return [];
        return state.tools
          .filter(function (x) { return x.supportedInScope && selectedTargets[x.target]; })
          .map(function (x) { return x.target; });
      }

      async function loadState() {
        try {
          state = await apiGet('/api/state?scope=' + encodeURIComponent(currentScope));
          renderState();
        } catch (err) {
          showToast('actionToast', err.message, true);
        }
      }

      document.getElementById('scopeProjectBtn').addEventListener('click', function () {
        currentScope = 'project';
        selectedTargets = {};
        mcpProbeReport = null;
        document.getElementById('diffDrawer').classList.remove('show');
        loadState();
      });
      document.getElementById('scopeGlobalBtn').addEventListener('click', function () {
        currentScope = 'global';
        selectedTargets = {};
        mcpProbeReport = null;
        document.getElementById('diffDrawer').classList.remove('show');
        loadState();
      });
      document.getElementById('langEnBtn').addEventListener('click', function () {
        currentLang = 'en';
        renderState();
      });
      document.getElementById('langEsBtn').addEventListener('click', function () {
        currentLang = 'es';
        renderState();
      });
      document.getElementById('themeToggleBtn').addEventListener('click', function () {
        currentTheme = currentTheme === 'dark' ? 'light' : 'dark';
        try { localStorage.setItem('dotai-ui-theme', currentTheme); } catch (e) {}
        applyTheme();
      });
      document.getElementById('refreshBtn').addEventListener('click', loadState);
      document.getElementById('closeDiffBtn').addEventListener('click', function () {
        document.getElementById('diffDrawer').classList.remove('show');
      });

      var tabs = document.querySelectorAll('.tab-btn');
      for (var k = 0; k < tabs.length; k++) {
        tabs[k].addEventListener('click', function (e) {
          currentTab = e.target.getAttribute('data-tab') || 'rules';
          renderAssets();
        });
      }

      document.getElementById('initBtn').addEventListener('click', async function () {
        try {
          var res = await apiPost('/api/init', { scope: currentScope });
          showToast('actionToast', 'Initialized: ' + res.created.length + ' file(s) created.', false);
          await loadState();
        } catch (err) {
          showToast('actionToast', err.message, true);
        }
      });

      document.getElementById('importBtn').addEventListener('click', async function () {
        try {
          var res = await apiPost('/api/import', { scope: currentScope });
          showToast('actionToast', 'Imported ' + res.importedRules.length + ' rule(s), ' + res.importedSkills.length + ' skill file(s), ' + res.importedServers.length + ' MCP server(s).', false);
          await loadState();
        } catch (err) {
          showToast('actionToast', err.message, true);
        }
      });

      document.getElementById('syncBtn').addEventListener('click', async function () {
        try {
          var targets = getCheckedTargets();
          var res = await apiPost('/api/sync', { scope: currentScope, targets: targets, onConflict: 'skip' });
          var changed = res.files.filter(function (f) { return f.status !== 'unchanged'; }).length;
          showToast('actionToast', 'Synced: ' + changed + ' changed, ' + (res.files.length - changed) + ' unchanged.', false);
          await loadState();
        } catch (err) {
          showToast('actionToast', err.message, true);
          await loadState();
        }
      });

      document.getElementById('diffBtn').addEventListener('click', async function () {
        try {
          var targets = getCheckedTargets();
          var data = await apiGet('/api/diff?scope=' + encodeURIComponent(currentScope) + '&targets=' + encodeURIComponent(targets.join(',')));
          var drawer = document.getElementById('diffDrawer');
          var content = document.getElementById('diffContent');
          drawer.classList.add('show');
          if (!data.diffs || data.diffs.length === 0) {
            content.innerHTML = '<div class="empty-note">' + esc(t('diffEmpty')) + '</div>';
            return;
          }
          content.innerHTML = data.diffs.map(function (d) {
            var linesHtml = d.lines.map(function (ln) {
              if (ln.type === 'ellipsis') return '<div class="dl dl-ctx">  ...</div>';
              if (ln.type === 'add') return '<div class="dl dl-add">+ ' + esc(ln.text) + '</div>';
              if (ln.type === 'remove') return '<div class="dl dl-rem">- ' + esc(ln.text) + '</div>';
              return '<div class="dl dl-ctx">  ' + esc(ln.text) + '</div>';
            }).join('');
            return '<div class="diff-file"><div class="diff-file-head"><span>' + esc(d.relativePath) + '</span><span>[' + esc(d.target) + ' · ' + esc(d.status) + ']</span></div><div class="diff-lines">' + linesHtml + '</div></div>';
          }).join('');
        } catch (err) {
          showToast('actionToast', err.message, true);
        }
      });

      document.getElementById('migrateBtn').addEventListener('click', async function () {
        var from = document.getElementById('migrateFrom').value;
        var to = document.getElementById('migrateTo').value;
        var onConflict = document.getElementById('migrateConflict').value;
        try {
          var res = await apiPost('/api/migrate', {
            scope: currentScope,
            from: from,
            to: [to],
            onConflict: onConflict
          });
          var changed = res.sync.files.filter(function (f) { return f.status !== 'unchanged' && f.status !== 'conflict'; }).length;
          showToast('migrateToast', from + ' -> ' + to + ': imported ' + res.imported.importedRules.length + 'R/' + res.imported.importedSkills.length + 'S/' + res.imported.importedServers.length + 'M, wrote ' + changed + ' file(s).', false);
          await loadState();
        } catch (err) {
          showToast('migrateToast', err.message, true);
          await loadState();
        }
      });

      async function runAutoFix() {
        try {
          var res = await apiPost('/api/fix', { scope: currentScope });
          var count = (res.fixesApplied && res.fixesApplied.length) || 0;
          showToast('actionToast', 'Auto-Fix applied ' + count + ' fix(es).', false);
          await loadState();
        } catch (err) {
          showToast('actionToast', err.message, true);
        }
      }

      async function runUpdateLock() {
        try {
          var res = await apiPost('/api/lock', { scope: currentScope });
          showToast('actionToast', 'Locked ' + res.trackedServers + ' MCP(s) and ' + res.trackedSkills + ' skill file(s).', false);
          await loadState();
        } catch (err) {
          showToast('actionToast', err.message, true);
        }
      }

      document.getElementById('autoFixBtn').addEventListener('click', runAutoFix);
      document.getElementById('unicodeFixBtn').addEventListener('click', runAutoFix);
      document.getElementById('lockBtn').addEventListener('click', runUpdateLock);
      document.getElementById('approveLockBtn').addEventListener('click', runUpdateLock);

      loadState();
    })();
  </script>
</body>
</html>`;
}
