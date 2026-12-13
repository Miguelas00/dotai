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
  <title>dotai — Safe Sync &amp; AI Config Studio</title>
  <style>
    :root {
      --bg: #060913;
      --bg-card: #0b1022;
      --bg-card-2: #0f172a;
      --border: #1e293b;
      --border-strong: #334155;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #6366f1;
      --cyan: #00D2FF;
      --green: #34d399;
      --amber: #fbbf24;
      --red: #f87171;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background:
        radial-gradient(900px 420px at 10% -10%, rgba(99, 102, 241, 0.16), transparent 60%),
        radial-gradient(800px 380px at 90% 0%, rgba(0, 210, 255, 0.12), transparent 60%),
        var(--bg);
      color: var(--text);
      line-height: 1.45;
      min-height: 100vh;
    }
    .wrap { max-width: 1240px; margin: 0 auto; padding: 20px 20px 48px; }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      background: rgba(11, 16, 34, 0.9);
      border: 1px solid var(--border);
      border-radius: 14px;
      margin-bottom: 18px;
      backdrop-filter: blur(8px);
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand h1 { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.02em; color: #fff; }
    .pill {
      display: inline-flex; align-items: center; gap: 5px;
      font-size: 11px; font-weight: 600; padding: 2px 9px; border-radius: 999px;
      background: rgba(99, 102, 241, 0.18); border: 1px solid rgba(99, 102, 241, 0.45);
      color: #c7d2fe;
    }
    .path-badge {
      font-family: var(--mono); font-size: 12px; color: var(--muted);
      background: #090e1d; border: 1px solid var(--border);
      padding: 4px 10px; border-radius: 8px; max-width: 440px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .segmented {
      display: inline-flex; background: #090e1d; border: 1px solid var(--border);
      border-radius: 9px; padding: 2px;
    }
    .segmented button {
      border: 0; background: transparent; color: var(--muted);
      font-size: 12px; font-weight: 600; padding: 6px 11px; border-radius: 7px;
      cursor: pointer; transition: 0.15s ease;
    }
    .segmented button.active { background: var(--accent); color: #fff; }
    .btn {
      border: 1px solid var(--border-strong); background: var(--bg-card-2); color: var(--text);
      font-size: 13px; font-weight: 600; padding: 8px 14px; border-radius: 9px;
      cursor: pointer; transition: 0.15s ease; display: inline-flex; align-items: center; gap: 6px;
    }
    .btn:hover:not(:disabled) { border-color: var(--cyan); color: #fff; }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary {
      background: linear-gradient(135deg, #6366f1, #2563eb);
      border-color: rgba(99, 102, 241, 0.6); color: #fff;
    }
    .btn-primary:hover:not(:disabled) { filter: brightness(1.1); }
    .btn-cyan {
      background: rgba(0, 210, 255, 0.14);
      border-color: rgba(0, 210, 255, 0.45); color: #7dd3fc;
    }
    .kpi-grid {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-bottom: 18px;
    }
    @media (max-width: 900px) { .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 540px) { .kpi-grid { grid-template-columns: 1fr; } }
    .card {
      background: var(--bg-card); border: 1px solid var(--border);
      border-radius: 14px; padding: 16px 18px;
    }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
    .kpi-value { font-size: 28px; font-weight: 700; margin: 6px 0 4px; color: #fff; }
    .kpi-sub { font-size: 12px; color: var(--muted); }
    .score-good { color: var(--green); }
    .score-warn { color: var(--amber); }
    .score-bad { color: var(--red); }

    .alert-banner {
      display: none; background: rgba(248, 113, 113, 0.1);
      border: 1px solid rgba(248, 113, 113, 0.5); border-radius: 12px;
      padding: 14px 18px; margin-bottom: 18px;
    }
    .alert-banner.show { display: block; }
    .alert-title { font-weight: 700; color: var(--red); margin-bottom: 6px; font-size: 14px; }
    .alert-item { font-family: var(--mono); font-size: 12px; color: #fecaca; margin: 3px 0; }

    .action-strip {
      display: grid; grid-template-columns: 1.2fr 1fr; gap: 14px; margin-bottom: 18px;
    }
    @media (max-width: 900px) { .action-strip { grid-template-columns: 1fr; } }
    .card h2 {
      margin: 0 0 10px; font-size: 15px; font-weight: 700; color: #fff;
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    .card p.desc { margin: 0 0 12px; font-size: 13px; color: var(--muted); }
    .migrate-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    select {
      background: #090e1d; color: var(--text); border: 1px solid var(--border-strong);
      border-radius: 8px; padding: 8px 10px; font-size: 13px;
    }
    .arrow { color: var(--cyan); font-weight: 700; font-size: 16px; }
    .quick-btns { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }

    .toast {
      margin-top: 10px; font-size: 12px; font-family: var(--mono);
      padding: 8px 10px; border-radius: 8px; background: #090e1d;
      border: 1px solid var(--border); color: var(--muted); display: none;
    }
    .toast.show { display: block; }
    .toast.ok { border-color: rgba(52, 211, 153, 0.5); color: #a7f3d0; }
    .toast.err { border-color: rgba(248, 113, 113, 0.5); color: #fecaca; }

    .main-grid { display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 14px; margin-bottom: 18px; }
    @media (max-width: 960px) { .main-grid { grid-template-columns: 1fr; } }

    .tools-list { display: flex; flex-direction: column; gap: 8px; }
    .tool-row {
      display: grid; grid-template-columns: auto 1fr auto auto; align-items: center; gap: 10px;
      padding: 10px 12px; border-radius: 10px; background: #080d1c; border: 1px solid var(--border);
    }
    .tool-row.dim { opacity: 0.5; }
    .tool-name { font-weight: 600; font-size: 13px; color: #fff; }
    .tool-meta { font-size: 11px; color: var(--muted); font-family: var(--mono); }
    .badge {
      font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
      border: 1px solid transparent; white-space: nowrap;
    }
    .b-detected { background: rgba(0, 210, 255, 0.12); color: #7dd3fc; border-color: rgba(0, 210, 255, 0.35); }
    .b-synced { background: rgba(52, 211, 153, 0.12); color: var(--green); border-color: rgba(52, 211, 153, 0.35); }
    .b-pending { background: rgba(251, 191, 36, 0.12); color: var(--amber); border-color: rgba(251, 191, 36, 0.35); }
    .b-conflict { background: rgba(244, 114, 182, 0.14); color: #f472b6; border-color: rgba(244, 114, 182, 0.4); }
    .b-error { background: rgba(248, 113, 113, 0.15); color: var(--red); border-color: rgba(248, 113, 113, 0.4); }
    .b-warn { background: rgba(251, 191, 36, 0.15); color: var(--amber); border-color: rgba(251, 191, 36, 0.4); }
    .b-info { background: rgba(56, 189, 248, 0.12); color: #7dd3fc; border-color: rgba(56, 189, 248, 0.35); }

    .findings-list { display: flex; flex-direction: column; gap: 8px; max-height: 410px; overflow-y: auto; }
    .finding-item {
      padding: 10px 12px; border-radius: 10px; background: #080d1c; border: 1px solid var(--border);
    }
    .finding-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; flex-wrap: wrap; }
    .finding-code { font-family: var(--mono); font-size: 11px; color: var(--muted); }
    .finding-file { font-family: var(--mono); font-size: 12px; color: #fff; font-weight: 600; }
    .finding-msg { font-size: 12px; color: var(--muted); }

    .diff-drawer { display: none; margin-bottom: 18px; }
    .diff-drawer.show { display: block; }
    .diff-file {
      border: 1px solid var(--border); border-radius: 10px; margin-top: 10px; overflow: hidden;
      background: #070b17;
    }
    .diff-file-head {
      padding: 8px 12px; background: #0d1428; border-bottom: 1px solid var(--border);
      font-family: var(--mono); font-size: 12px; display: flex; justify-content: space-between;
    }
    .diff-lines { font-family: var(--mono); font-size: 12px; padding: 8px 0; overflow-x: auto; }
    .dl { padding: 1px 12px; white-space: pre; }
    .dl-add { background: rgba(52, 211, 153, 0.12); color: #86efac; }
    .dl-rem { background: rgba(248, 113, 113, 0.12); color: #fca5a5; }
    .dl-ctx { color: var(--muted); }

    .tabs { display: flex; gap: 6px; margin-bottom: 12px; }
    .tab-btn {
      border: 1px solid var(--border); background: #080d1c; color: var(--muted);
      padding: 6px 12px; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .tab-btn.active { border-color: var(--cyan); color: #fff; background: rgba(0, 210, 255, 0.1); }
    .asset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 10px; }
    .asset-card {
      padding: 12px; border-radius: 10px; background: #080d1c; border: 1px solid var(--border);
    }
    .asset-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
    .asset-title { font-weight: 700; font-size: 13px; color: #fff; }
    .asset-sub { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
    .asset-code {
      font-family: var(--mono); font-size: 11px; color: #cbd5e1;
      background: #050811; border: 1px solid var(--border); border-radius: 6px;
      padding: 6px 8px; max-height: 90px; overflow: hidden; white-space: pre-wrap;
    }
    .btn-sm {
      border: 1px solid var(--border-strong); background: var(--bg-card-2); color: var(--text);
      font-size: 11px; font-weight: 600; padding: 4px 9px; border-radius: 7px; cursor: pointer;
    }
    .btn-sm:hover:not(:disabled) { border-color: var(--cyan); color: #fff; }
    .btn-sm:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-fix {
      background: rgba(52, 211, 153, 0.14); border-color: rgba(52, 211, 153, 0.45); color: #6ee7b7;
    }
    .rule-editor {
      width: 100%; min-height: 110px; font-family: var(--mono); font-size: 12px;
      background: #050811; color: var(--text); border: 1px solid var(--cyan);
      border-radius: 6px; padding: 8px; resize: vertical; margin-bottom: 8px;
    }
    .warn-strip {
      grid-column: 1 / -1; padding: 10px 12px; border-radius: 10px;
      background: rgba(251, 191, 36, 0.1); border: 1px solid rgba(251, 191, 36, 0.4);
      color: #fde68a; font-size: 12px;
    }
    .empty-note { color: var(--muted); font-size: 13px; padding: 8px 0; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <h1>dotai</h1>
        <span class="pill">v${safeVersion}</span>
        <span class="pill" data-i18n="safeSyncBadge">Safe Sync UI</span>
        <span id="rootPathBadge" class="path-badge" title="">...</span>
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
        <button id="refreshBtn" class="btn" type="button" data-i18n="refresh">Refresh</button>
      </div>
    </header>

    <section id="secretBanner" class="alert-banner" role="alert">
      <div class="alert-title" data-i18n="secretBannerTitle">Safe Sync blocked writing: hardcoded secrets detected in MCP config</div>
      <div id="secretBannerItems"></div>
      <div class="kpi-sub" style="margin-top:6px;color:#fecaca;" data-i18n="secretBannerHint">Replace raw tokens with \${ENV_VAR} in .dotai/mcp.json before syncing.</div>
    </section>

    <section id="unicodeBanner" class="alert-banner" role="alert">
      <div class="alert-title" data-i18n="unicodeBannerTitle">Safe Sync blocked writing: hidden Unicode prompt-injection characters detected</div>
      <div id="unicodeBannerItems"></div>
      <div style="margin-top:8px;">
        <button id="unicodeFixBtn" class="btn btn-sm btn-fix" type="button" data-i18n="stripUnicodeBtn">Strip Hidden Unicode (Auto-Fix)</button>
      </div>
    </section>

    <section id="lockBanner" class="alert-banner" role="alert">
      <div class="alert-title" data-i18n="lockBannerTitle">Safe Sync blocked writing: MCP or skill changes differ from .dotai/lock.json</div>
      <div id="lockBannerItems"></div>
      <div style="margin-top:8px;">
        <button id="approveLockBtn" class="btn btn-sm btn-fix" type="button" data-i18n="approveLockBtn">Approve &amp; Update Lockfile</button>
      </div>
    </section>

    <section class="kpi-grid">
      <div class="card">
        <div class="kpi-label" data-i18n="kpiHealth">Safe Sync Score</div>
        <div id="kpiScore" class="kpi-value">--</div>
        <div id="kpiScoreSub" class="kpi-sub">...</div>
      </div>
      <div class="card">
        <div class="kpi-label" data-i18n="kpiTools">Detected AI Tools</div>
        <div id="kpiDetected" class="kpi-value">--</div>
        <div id="kpiDetectedSub" class="kpi-sub">...</div>
      </div>
      <div class="card">
        <div class="kpi-label" data-i18n="kpiAssets">.dotai/ Assets</div>
        <div id="kpiAssets" class="kpi-value">--</div>
        <div id="kpiAssetsSub" class="kpi-sub">...</div>
      </div>
      <div class="card">
        <div class="kpi-label" data-i18n="kpiTokens">Context Budget</div>
        <div id="kpiTokens" class="kpi-value">--</div>
        <div id="kpiTokensSub" class="kpi-sub">...</div>
      </div>
    </section>

    <section class="action-strip">
      <div class="card">
        <h2>
          <span data-i18n="migrateTitle">1-Click Migration</span>
          <span class="pill" data-i18n="migrateTag">Import &amp; Sync</span>
        </h2>
        <p class="desc" data-i18n="migrateDesc">Copy existing rules, skills, and MCP servers from one AI tool into another without memorizing CLI commands.</p>
        <div class="migrate-row">
          <select id="migrateFrom"></select>
          <span class="arrow">&rarr;</span>
          <select id="migrateTo"></select>
          <select id="migrateConflict">
            <option value="skip" data-i18n="conflictSkip">Skip existing manual files</option>
            <option value="overwrite" data-i18n="conflictOverwrite">Overwrite existing</option>
          </select>
          <button id="migrateBtn" class="btn btn-primary" type="button" data-i18n="migrateBtn">Migrate Now</button>
        </div>
        <div id="migrateToast" class="toast"></div>
      </div>

      <div class="card">
        <h2>
          <span data-i18n="actionsTitle">Workspace Actions</span>
          <span id="lockStatusPill" class="pill">Unlocked</span>
        </h2>
        <p class="desc" data-i18n="actionsDesc">Manage your single source of truth for the checked tools below.</p>
        <div class="quick-btns">
          <button id="initBtn" class="btn btn-cyan" type="button" data-i18n="initBtn">Initialize .dotai/</button>
          <button id="importBtn" class="btn" type="button" data-i18n="importBtn">Import Detected</button>
          <button id="diffBtn" class="btn" type="button" data-i18n="diffBtn">Preview Diff</button>
          <button id="lockBtn" class="btn" type="button" data-i18n="lockBtn">Lock Configs</button>
          <button id="syncBtn" class="btn btn-primary" type="button" data-i18n="syncBtn">Sync Selected</button>
        </div>
        <div id="actionToast" class="toast"></div>
      </div>
    </section>

    <section id="diffDrawer" class="card diff-drawer">
      <h2>
        <span data-i18n="diffTitle">Pending Changes Preview</span>
        <button id="closeDiffBtn" class="btn" type="button" data-i18n="close">Close</button>
      </h2>
      <div id="diffContent"></div>
    </section>

    <section class="main-grid">
      <div class="card">
        <h2>
          <span data-i18n="toolsTitle">AI Tools Matrix</span>
          <span id="toolsScopeLabel" class="pill">Project</span>
        </h2>
        <div id="toolsList" class="tools-list"></div>
      </div>

      <div class="card">
        <h2>
          <span data-i18n="findingsTitle">Audit &amp; Drift Checks</span>
          <span style="display:flex;align-items:center;gap:6px;">
            <button id="autoFixBtn" class="btn-sm btn-fix" type="button" data-i18n="autoFixBtn" disabled>Auto-Fix</button>
            <span id="findingsBadge" class="pill">0</span>
          </span>
        </h2>
        <div id="findingsList" class="findings-list"></div>
      </div>
    </section>

    <section class="card">
      <h2 data-i18n="assetsTitle">Source Assets (.dotai/)</h2>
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
      var currentTab = 'rules';
      var selectedTargets = {};
      var editingSlug = null;
      var mcpProbeReport = null;
      var probingMcp = false;

      var I18N = {
        en: {
          safeSyncBadge: 'Safe Sync UI',
          scopeProject: 'Project',
          scopeGlobal: 'Global (PC)',
          refresh: 'Refresh',
          secretBannerTitle: 'Safe Sync blocked writing: hardcoded secrets detected in MCP config',
          secretBannerHint: 'Replace raw tokens with \${ENV_VAR} in .dotai/mcp.json before syncing.',
          unicodeBannerTitle: 'Safe Sync blocked writing: hidden Unicode prompt-injection characters detected',
          stripUnicodeBtn: 'Strip Hidden Unicode (Auto-Fix)',
          lockBannerTitle: 'Safe Sync blocked writing: MCP or skill changes differ from .dotai/lock.json',
          approveLockBtn: 'Approve & Update Lockfile',
          lockBtn: 'Lock Configs',
          lockLocked: 'Locked',
          lockUnlocked: 'Unlocked',
          lockDrift: 'Lock Drift',
          probeMcpBtn: 'Measure MCP Tokens (tools/list)',
          probingMcp: 'Probing MCP servers...',
          probeSummaryTitle: 'Measured MCP Token Tax',
          autoFixBtn: 'Auto-Fix',
          kpiHealth: 'Safe Sync Score',
          kpiTools: 'Detected AI Tools',
          kpiAssets: '.dotai/ Assets',
          kpiTokens: 'Context Budget',
          migrateTitle: '1-Click Migration',
          migrateTag: 'Import & Sync',
          migrateDesc: 'Copy existing rules, skills, and MCP servers from one AI tool into another without memorizing CLI commands.',
          conflictSkip: 'Skip unmanaged files',
          conflictOverwrite: 'Overwrite existing',
          migrateBtn: 'Migrate Now',
          actionsTitle: 'Workspace Actions',
          actionsDesc: 'Manage your single source of truth for the checked tools below.',
          initBtn: 'Initialize .dotai/',
          importBtn: 'Import Detected',
          diffBtn: 'Preview Diff',
          syncBtn: 'Sync Selected',
          diffTitle: 'Pending Changes Preview',
          close: 'Close',
          toolsTitle: 'AI Tools Matrix',
          findingsTitle: 'Audit & Drift Checks',
          assetsTitle: 'Source Assets (.dotai/)',
          tabRules: 'Rules',
          tabSkills: 'Skills',
          tabMcp: 'MCP Servers',
          tabIgnore: 'Ignore',
          editBtn: 'Edit',
          saveBtn: 'Save',
          cancelBtn: 'Cancel',
          enableBtn: 'Enable',
          disableBtn: 'Disable',
          mcpTaxWarn: 'MCP Token Tax warning: {count} active MCP servers inject tool schemas into every prompt. Disable unused servers to save context.',
          ignoreHelp: 'Synced to .cursorignore, .clineignore, and .codeiumignore. Note: ignore files filter AI context and do not replace OS sandboxing.',
          noIssues: 'All checks passed! Zero secrets, zero broken paths, healthy context budget.',
          notInit: 'Not initialized yet — click "Initialize .dotai/" or "Import Detected".',
          detected: 'Detected',
          synced: 'Synced',
          pending: 'Pending sync',
          conflict: 'Conflict',
          unsupportedGlobal: 'Project-only',
          noAssets: 'No items in this section yet.',
          diffEmpty: 'Everything is already in sync. No pending diffs.'
        },
        es: {
          safeSyncBadge: 'Panel Safe Sync',
          scopeProject: 'Proyecto',
          scopeGlobal: 'Global (PC)',
          refresh: 'Actualizar',
          secretBannerTitle: 'Safe Sync bloqueó la escritura: se detectaron secretos en la config MCP',
          secretBannerHint: 'Sustituye los tokens reales por \${ENV_VAR} en .dotai/mcp.json antes de sincronizar.',
          unicodeBannerTitle: 'Safe Sync bloqueó la escritura: se detectó Unicode oculto de prompt-injection',
          stripUnicodeBtn: 'Limpiar Unicode oculto (Auto-Fix)',
          lockBannerTitle: 'Safe Sync bloqueó la escritura: hay cambios en MCPs o skills respecto a .dotai/lock.json',
          approveLockBtn: 'Aprobar y actualizar Lockfile',
          lockBtn: 'Bloquear integridad',
          lockLocked: 'Verificado (Lock)',
          lockUnlocked: 'Sin lockfile',
          lockDrift: 'Cambio detectado',
          probeMcpBtn: 'Medir tokens MCP (tools/list)',
          probingMcp: 'Consultando servidores MCP...',
          probeSummaryTitle: 'Consumo real de tokens MCP',
          autoFixBtn: 'Auto-Fix',
          kpiHealth: 'Salud Safe Sync',
          kpiTools: 'IAs Detectadas',
          kpiAssets: 'Elementos .dotai/',
          kpiTokens: 'Peso en Contexto',
          migrateTitle: 'Migración en 1 Clic',
          migrateTag: 'Importar y Sincronizar',
          migrateDesc: 'Copia reglas, skills y servidores MCP de una IA a otra sin recordar comandos ni flags.',
          conflictSkip: 'Respetar archivos manuales',
          conflictOverwrite: 'Sobrescribir existentes',
          migrateBtn: 'Migrar ahora',
          actionsTitle: 'Acciones del Espacio',
          actionsDesc: 'Controla tu fuente única de verdad para las herramientas marcadas abajo.',
          initBtn: 'Inicializar .dotai/',
          importBtn: 'Importar detectadas',
          diffBtn: 'Ver cambios (Diff)',
          syncBtn: 'Sincronizar marcadas',
          diffTitle: 'Vista Previa de Cambios',
          close: 'Cerrar',
          toolsTitle: 'Herramientas de IA',
          findingsTitle: 'Auditoría y Drift',
          assetsTitle: 'Contenido en .dotai/',
          tabRules: 'Reglas',
          tabSkills: 'Skills',
          tabMcp: 'Servidores MCP',
          tabIgnore: 'Ignore',
          editBtn: 'Editar',
          saveBtn: 'Guardar',
          cancelBtn: 'Cancelar',
          enableBtn: 'Activar',
          disableBtn: 'Desactivar',
          mcpTaxWarn: 'Aviso de Impuesto MCP: {count} servidores MCP activos cargan sus esquemas en cada chat. Desactiva los que no uses.',
          ignoreHelp: 'Sincronizado a .cursorignore, .clineignore y .codeiumignore. Nota: filtra el contexto de la IA y no sustituye al sandbox del SO.',
          noIssues: '¡Todo limpio! Sin secretos, sin rutas rotas y presupuesto de contexto saludable.',
          notInit: 'Aún no inicializado — pulsa "Inicializar .dotai/" o "Importar detectadas".',
          detected: 'Detectada',
          synced: 'Al día',
          pending: 'Pendiente',
          conflict: 'Conflicto',
          unsupportedGlobal: 'Solo proyecto',
          noAssets: 'Todavía no hay elementos en esta pestaña.',
          diffEmpty: 'Todo está sincronizado. No hay cambios pendientes.'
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
        applyI18n();

        var pathBadge = document.getElementById('rootPathBadge');
        pathBadge.textContent = state.rootDir;
        pathBadge.title = state.rootDir;
        document.getElementById('toolsScopeLabel').textContent =
          currentScope === 'global' ? t('scopeGlobal') : t('scopeProject');

        var score = state.audit.score;
        var scoreEl = document.getElementById('kpiScore');
        scoreEl.textContent = state.initialized ? (score + '/100') : '--';
        scoreEl.className = 'kpi-value ' + (!state.initialized ? '' : score >= 85 ? 'score-good' : score >= 60 ? 'score-warn' : 'score-bad');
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
          ? state.audit.budgets.length + ' target(s)'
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
            lockPill.style.borderColor = 'rgba(248,113,113,0.6)';
            lockPill.style.color = '#fecaca';
          } else {
            lockPill.textContent = t('lockLocked');
            lockPill.style.borderColor = 'rgba(52,211,153,0.5)';
            lockPill.style.color = '#6ee7b7';
          }
        } else {
          lockPill.textContent = t('lockUnlocked');
          lockPill.style.borderColor = '';
          lockPill.style.color = '';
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

        var supportedTools = state.tools.filter(function (x) { return x.supportedInScope; });
        var fromSel = document.getElementById('migrateFrom');
        var toSel = document.getElementById('migrateTo');
        var prevFrom = fromSel.value;
        var prevTo = toSel.value;
        fromSel.innerHTML = supportedTools.map(function (x) {
          return '<option value="' + esc(x.target) + '">' + esc(x.label) + (x.detected ? ' ★' : '') + '</option>';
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

        document.getElementById('initBtn').disabled = state.initialized;
        document.getElementById('syncBtn').disabled = !state.initialized;
        document.getElementById('diffBtn').disabled = !state.initialized;

        // Sync target checkboxes initialization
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
            ? '<span class="badge">' + esc(t('unsupportedGlobal')) + '</span>'
            : hasConflict
              ? '<span class="badge b-conflict">' + esc(t('conflict')) + '</span>'
              : hasPending
                ? '<span class="badge b-pending">' + esc(t('pending')) + '</span>'
                : state.initialized && tFiles.length > 0
                  ? '<span class="badge b-synced">' + esc(t('synced')) + '</span>'
                  : '';
          var detBadge = tool.detected
            ? '<span class="badge b-detected">' + esc(t('detected')) + ' (' + tool.ruleCount + 'R/' + tool.skillCount + 'S/' + tool.mcpCount + 'M)</span>'
            : '';
          var b = budgetByTarget[tool.target];
          var tokInfo = b ? ('~' + b.estimatedTokens + ' tok') : '';

          return '<div class="tool-row ' + (tool.supportedInScope ? '' : 'dim') + '">' +
            '<input type="checkbox" class="tool-chk" data-target="' + esc(tool.target) + '" ' + (checked ? 'checked' : '') + ' ' + (tool.supportedInScope ? '' : 'disabled') + ' />' +
            '<div><div class="tool-name">' + esc(tool.label) + ' <span class="tool-meta">' + esc(tokInfo) + '</span></div>' +
            '<div class="tool-meta">' + esc(tool.pathsFound.join(', ') || tool.target) + '</div></div>' +
            detBadge + statusBadge + '</div>';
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
            var cls = f.severity === 'error' ? 'b-error' : f.severity === 'warn' ? 'b-warn' : 'b-info';
            return '<div class="finding-item">' +
              '<div class="finding-head"><span class="badge ' + cls + '">' + esc(f.severity) + '</span>' +
              '<span class="finding-code">' + esc(f.code) + '</span>' +
              '<span class="finding-file">' + esc(f.file) + '</span></div>' +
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
                '<button class="btn-sm btn-fix save-rule-btn" data-slug="' + esc(r.slug) + '" type="button">' + esc(t('saveBtn')) + '</button>' +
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
            ? '<div class="warn-strip">' + esc(t('mcpTaxWarn').replace('{count}', String(activeCount))) + '</div>'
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
            probeSummaryHtml = '<div class="asset-card" style="grid-column:1 / -1;border-color:rgba(0,210,255,0.4);">' +
              '<div class="asset-head"><div class="asset-title">' + esc(t('probeSummaryTitle')) + ': ' + mcpProbeReport.totalTools + ' tool(s) · ~' + mcpProbeReport.totalEstimatedTokens + ' tok</div></div>' +
              rows + warnRows + '</div>';
          }

          var probeBarHtml = '<div style="grid-column:1 / -1;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<button id="probeMcpBtn" class="btn btn-cyan" type="button" ' + (probingMcp || activeCount === 0 ? 'disabled' : '') + '>' + esc(probingMcp ? t('probingMcp') : t('probeMcpBtn')) + '</button>' +
            '</div>';

          grid.innerHTML = taxBanner + probeBarHtml + probeSummaryHtml + keys.map(function (name) {
            var srv = servers[name];
            var isDisabled = Boolean(srv.disabled);
            var probed = mcpProbeReport && mcpProbeReport.servers.find(function (s) { return s.server === name; });
            var tokBadge = probed && probed.status === 'ok'
              ? ' <span class="badge b-detected">' + probed.toolCount + ' tools · ~' + probed.estimatedTokens + ' tok</span>'
              : '';
            return '<div class="asset-card">' +
              '<div class="asset-head">' +
              '<div class="asset-title">' + esc(name) + (isDisabled ? ' <span class="badge">disabled</span>' : ' <span class="badge b-synced">active</span>') + tokBadge + '</div>' +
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
          grid.innerHTML = '<div class="warn-strip" style="background:rgba(0,210,255,0.08);border-color:rgba(0,210,255,0.3);color:#bae6fd;">' + esc(t('ignoreHelp')) + '</div>' +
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
