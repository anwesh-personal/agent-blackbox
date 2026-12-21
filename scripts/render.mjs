/**
 * render.mjs
 *
 * Compiles a Blackbox Flight Recorder report into:
 *   1. blackbox.md   (Markdown + remediation checklist)
 *   2. blackbox.html (Zero-network Avionics Flight-Recorder Cockpit HUD)
 */

import { readFileSync } from "node:fs";
import { parseScope, inScope } from "./scope.mjs";
import { createAuditor } from "./audit.mjs";

const CLIENT_UI_JS = readFileSync(new URL("./client-ui.js", import.meta.url), "utf8");
const INTERFACE_CSS = readFileSync(new URL("./interface.css", import.meta.url), "utf8").replace(
  /url\("assets\/([^"]+\.woff2)"\)/g,
  (_, filename) => {
    const font = readFileSync(new URL("./assets/" + filename, import.meta.url)).toString("base64");
    return 'url("data:font/woff2;base64,' + font + '")';
  }
);
const NOTICES = ["../LICENSE", "./assets/space-grotesk-OFL.txt", "./assets/inter-OFL.txt", "./assets/jetbrains-mono-OFL.txt"]
  .map(filename => readFileSync(new URL(filename, import.meta.url), "utf8"))
  .join("\n\n");
const FAVICON = readFileSync(new URL("./assets/ais-mark.svg", import.meta.url)).toString("base64");
const BRAND_MARK = readFileSync(new URL("./assets/ais-lockup.svg", import.meta.url), "utf8");

export function renderMarkdownReport(report) {
  const s = report.summary;
  const safe = value => String(value ?? "").replace(/[\r\n|\x60]/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const score = value => Number.isFinite(value) ? value + "/100" : "Unscored";
  const coverage = report.untrackedCount ? report.untrackedCount + " untracked files were outside the diff. Review those files separately." : report.partialDiff ? "Partial diff. Obtain the full changes before deciding." :
    s.textFiles === 0 ? "No text changes were available for review." :
    (s.textFiles ?? report.files.filter(file => file.hunks.length).length) + " of " + s.filesTouched + " changed files include text. Review binary and metadata changes separately.";
  const rows = report.findings.length
    ? report.findings
        .map(
          (f) =>
            `| **${f.id}** | \`${f.severity.toUpperCase()}\` | \`${f.code}\` | \`${safe(f.file)}:${f.line}\` | ${safe(f.title)} | ${safe(f.remediation)} |`
        )
        .join("\n")
    : "| — | — | — | — | No rule matches in the supplied text | Verify coverage and run tests |";

  const axisRows = report.axes
    .map((a) => `| **${a.axis}** | ${score(a.score)} |`)
    .join("\n");

  return `# Agent Blackbox Flight Recording: ${safe(report.target)}

* **Verdict:** \`${report.verdict}\`
* **Check score** \`${score(report.trustScore)}\`
* **Diff Source:** \`${safe(report.diffSource)}\`
* **Files Touched:** ${s.filesTouched} (+${s.additions} / -${s.deletions})
* **Recorded At:** \`${report.recordedAt}\`

---

${coverage}

## 1. Review checks

| Integrity Axis | Score |
| :--- | :--- |
${axisRows}

---

## 2. Forensic Findings (${s.totalFindings})

| ID | Severity | Signature | Location | Finding | Required Remediation |
| :--- | :--- | :--- | :--- | :--- | :--- |
${rows}
`;
}

export function renderHtmlReport(report, { sample = false } = {}) {
  const targetUrl = sample ? String(report.targetUrl ?? "").replace(/[&<">]/g, character => ({"&":"&amp;","<":"&lt;","\"":"&quot;",">":"&gt;"})[character]) : "";
  const safeJson = JSON.stringify(report).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#050609">
  <meta name="description" content="Review AI-written changes with file-level findings and evidence from the diff. A free tool from AI Standards.">
  <title>Agent Blackbox</title>
  <link rel="icon" href="data:image/svg+xml;base64,${FAVICON}">
  <style>${INTERFACE_CSS}</style>
</head>
<body class="blackbox${sample ? " sample-report" : ""}">
  <a class="skip-link" href="#main">Skip to the Git field</a>
  <header class="site-bar">
    <div class="wrap">
      <div class="tool-lockup">
        <span class="tool-emblem" aria-hidden="true"></span>
        <div><h1 id="tool-title">Agent Blackbox</h1><p>Git diff flight recorder</p></div>
      </div>
      <a class="nlogo" href="https://www.aistandards.inc/" aria-label="AI Standards website">${BRAND_MARK}</a>
    </div>
  </header>

  <div class="scan-modal-backdrop" id="scan-modal">
    <div class="scan-modal" role="dialog" aria-modal="true" aria-labelledby="scan-modal-eyebrow" tabindex="-1">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div class="eyebrow" id="scan-modal-eyebrow">DECODING FLIGHT RECORDER TELEMETRY</div>
        <div style="font-size:12px;color:var(--amber);font-weight:900" id="scan-elapsed-timer">0.0s</div>
      </div>
      <div class="orbital-row">
        <svg aria-hidden="true" width="72" height="72" viewBox="0 0 72 72">
          <circle cx="36" cy="36" r="31" fill="none" stroke="rgba(255,159,28,0.16)" stroke-width="2"/>
          <g class="orbit-outer"><circle cx="36" cy="36" r="31" fill="none" stroke="#ff9f1c" stroke-width="2.6" stroke-dasharray="45 150" stroke-linecap="round"/></g>
          <circle cx="36" cy="36" r="20" fill="none" stroke="rgba(255,42,95,0.18)" stroke-width="2"/>
          <g class="orbit-inner"><circle cx="36" cy="36" r="20" fill="none" stroke="#ff2a5f" stroke-width="2.6" stroke-dasharray="30 95" stroke-linecap="round"/></g>
          <circle cx="36" cy="36" r="6" fill="#00f5a0"/>
        </svg>
        <div style="flex:1;min-width:0">
          <div style="font-size:14.5px;font-weight:800;color:#fff;word-break:break-all" id="scan-modal-target">Connecting...</div>
          <div style="font-size:11.5px;color:var(--muted);margin-top:5px" id="scan-modal-status" role="status">Acquiring Git diff stream...</div>
        </div>
      </div>
      <div class="progress-track" role="progressbar" aria-label="Analysis progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="progress-fill" id="scan-progress-fill"></div></div>
      <div class="phase-grid">
        <div class="phase-item active" id="phase-step-1"><span class="phase-badge" id="phase-icon-1">01</span><span>DIFF ACQUISITION</span></div>
        <div class="phase-item" id="phase-step-2"><span class="phase-badge" id="phase-icon-2">02</span><span>HUNK PARSER</span></div>
        <div class="phase-item" id="phase-step-3"><span class="phase-badge" id="phase-icon-3">03</span><span>DIFF RULE CHECKS</span></div>
        <div class="phase-item" id="phase-step-4"><span class="phase-badge" id="phase-icon-4">04</span><span>COCKPIT RENDER</span></div>
      </div>
      <div id="scan-modal-error" role="alert" style="display:none;margin-top:14px;padding:12px;border-radius:8px;background:rgba(255,42,95,0.14);border:1px solid var(--crimson);color:#fecdd3;font-size:12px;white-space:pre-wrap"></div>
      <div style="margin-top:12px;text-align:right">
        <button class="tool-btn" id="scan-modal-close" style="display:none" onclick="closeScanModal()">CLOSE</button>
      </div>
    </div>
  </div>

  <main id="main">
    <section class="tool-intro" aria-label="Analysis input">
      <div class="wrap">
        <div class="source-panel">
          <label class="field-label" for="repo-url-input">Pull request, commit, or Git repository URL</label>
          <form class="source-form" onsubmit="handleDecodeSubmit(event)">
            <input type="text" id="repo-url-input" value="${targetUrl}" placeholder="https://github.com/owner/repo/pull/42" aria-describedby="source-help" autocomplete="off" spellcheck="false" enterkeyhint="go" required>
            <button type="submit" id="scan-submit-btn" class="button button-primary">Review changes <span aria-hidden="true">→</span></button>
          </form>
          <button type="button" id="scope-reminder" hidden></button>
          <div class="source-meta">
            <span id="source-help">Repository links review the latest commit. You can also use a GitHub PR or commit.</span>
            <input type="file" id="diff-file" hidden accept=".diff,.patch,text/x-diff,text/x-patch">
            <button type="button" id="open-diff" title="Choose a Git unified diff up to 8 MiB. The file stays in this browser.">Open local diff <span aria-hidden="true">↗</span></button>
            <span class="engine-pill" id="engine-status-pill">
              <span class="mini-ring" id="engine-spinner" aria-hidden="true"></span>
              <span class="engine-dot" id="engine-status-dot" aria-hidden="true"></span>
              <span id="engine-status-text" role="status">Checking local engine…</span>
            </span>
            <details>
              <summary>Local or private repository</summary>
              <p>From the source folder, run <code>node scripts/serve.mjs</code>. Open <a href="http://127.0.0.1:7799">127.0.0.1:7799</a> and enter the path or Git URL there.</p>
            </details>
          </div>
        </div>
      </div>
    </section>
    <section class="wrap report-workspace" aria-labelledby="hud-title">
      <header class="report-head">
        <div class="report-identity">
          <p class="report-kicker" id="report-kicker">${sample ? "Example findings · Select Review changes to check the Git URL" : "Diff review"}</p>
          <h2 id="hud-title"></h2>
          <p class="sub-meta" id="hud-sub"></p>
        </div>
        <div class="report-actions">
          <button type="button" class="tool-btn primary-export" onclick="downloadReviewBrief()">Export review brief <span aria-hidden="true">↓</span></button>
          <button type="button" class="tool-btn" onclick="downloadJson()">JSON <span aria-hidden="true">↓</span></button>
        </div>
      </header>
      <div class="metric-strip" id="verdict-pill" aria-label="Review metrics"></div>
      <p class="source-coverage" id="source-coverage">Rule-based review of this diff. Scores summarize the checks below.</p>

      <nav class="tabs-bar" aria-label="Report views">
        <button class="tab-btn active" id="tab-btn-radar" aria-controls="view-radar" aria-pressed="true" onclick="switchTab('radar', this)">Findings</button>
        <button class="tab-btn" id="tab-btn-diff" aria-controls="view-diff" aria-pressed="false" onclick="switchTab('diff', this)">Diff inspector</button>
        <button class="tab-btn" id="tab-btn-scope" aria-controls="view-scope" aria-pressed="false" onclick="switchTab('scope', this)">Change scope</button>
        <button class="tab-btn" id="tab-btn-prompt" aria-controls="view-prompt" aria-pressed="false" onclick="switchTab('prompt', this)">Fix prompt</button>
      </nav>

      <section id="view-radar" class="view active" aria-label="Findings and review checks">
        <div class="verdict-grid">
          <div class="findings-panel">
            <div class="panel-heading">
              <h3 id="findings-stream-header" aria-live="polite">Findings</h3>
              <button type="button" class="canvas-btn" id="clear-axis-filter-btn" style="display:none" onclick="clearAxisFilter()">Clear filters</button>
            </div>
            <div class="finding-filters" id="finding-filters" role="group" aria-label="Filter by severity"></div>
            <div id="findings-stream"></div>
          </div>
          <aside class="panel checks-panel">
            <h3 class="panel-title">Review checks</h3>
            <p class="panel-caption">Select a check to filter findings.</p>
            <p class="panel-caption" id="unscored-notice" hidden></p>
            <details class="chart-details" id="chart-details" open>
              <summary>Integrity radar</summary>
              <div class="hex-radar-shell" id="hex-radar-shell">
                <div class="canvas-hud-controls">
                  <span class="sub-meta" id="zoom-readout">1.00x</span>
                  <button type="button" class="canvas-btn" onclick="zoomRadar(1.18)" aria-label="Zoom radar in">+</button>
                  <button type="button" class="canvas-btn" onclick="zoomRadar(0.84)" aria-label="Zoom radar out">−</button>
                  <button type="button" class="canvas-btn" onclick="resetRadarView()">Fit</button>
                  <button type="button" class="canvas-btn" id="expand-radar" aria-pressed="false" onclick="toggleRadarFullscreen()">Expand</button>
                </div>
                <canvas id="hex-radar-canvas" class="hex-radar-canvas" aria-label="Radar chart of the review check scores"></canvas>
                <div class="canvas-telemetry-readout" id="axis-hover-readout">Select a check to filter findings</div>
              </div>
            </details>
            <div class="check-key" id="axis-filters" role="group" aria-label="Filter findings by check"></div>
          </aside>
        </div>
      </section>

      <section id="view-diff" class="view" aria-label="Diff inspector">
        <div class="diff-layout">
          <div class="cockpit-card rail-box" id="diff-file-rail"></div>
          <div class="cockpit-card diff-pane" id="diff-hunk-pane"></div>
        </div>
      </section>

      <section id="view-scope" class="view" aria-label="Change scope">
        <div class="scope-control">
          <label class="field-label" for="scope-input">Allowed paths
            <input type="text" id="scope-input" placeholder="src/components, tests/" oninput="applyLiveScopeFilter()" autocomplete="off" spellcheck="false">
          </label>
          <p class="panel-caption">Enter comma-separated files or directories to check the diff against your intended scope.</p>
        </div>
        <div class="scope-grid" id="scope-matrix-mount"></div>
      </section>

      <section id="view-prompt" class="view" aria-label="Fix prompt">
        <div class="cockpit-card">
          <div class="panel-heading">
            <div><h3>Remediation prompt</h3><p class="panel-caption">Copy the selected report’s findings and next steps into your coding agent.</p></div>
            <button type="button" class="decode-btn" id="copy-prompt-btn" onclick="copyAgentPrompt()">Copy prompt</button>
          </div>
          <textarea id="agent-prompt-textarea" class="prompt-area" aria-label="Remediation prompt" readonly></textarea>
          <p id="copy-status" class="copy-status" role="status"></p>
        </div>
      </section>
    </section>
  </main>
  <footer class="site-footer" id="about">
    <div class="wrap footer-inner">
      <div>
        <h2>A free tool from AI Standards</h2>
        <p>We build enterprise AI governance infrastructure. We’re sharing Agent Blackbox to help teams review agent-generated changes with evidence.</p>
      </div>
      <a class="site-link" href="https://www.aistandards.inc/">Visit AI Standards&nbsp; ↗</a>
    </div>
  </footer>
  <script type="text/plain" id="license-notices">${NOTICES}</script>
  <script type="application/json" id="report-data">${safeJson}</script>
  <script>
let REPORT = JSON.parse(document.getElementById('report-data').textContent);
const SAMPLE_REPORT = ${sample};
${parseScope.toString()}
${inScope.toString()}
${createAuditor.toString()}
${CLIENT_UI_JS}
  </script>
</body>
</html>
`;
}
