/* client-ui.js - Standalone browser runtime for Agent Blackbox Cockpit HUD */

let selectedFilePath = (REPORT.files && REPORT.files[0]) ? REPORT.files[0].path : null;
let highlightLineNo = null;
let localEngineBase = null;
let scanTimerId = null;
let scanStartMs = 0;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sevColor(sev) {
  if (sev === 'critical') return '#ff92a2';
  if (sev === 'high') return '#ffd08a';
  if (sev === 'medium') return '#ffd166';
  return '#38bdf8';
}

/* ---------------- ENGINE HANDSHAKE & ORBITAL WAITING MODAL ---------------- */

async function fetchWithTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, Object.assign({}, opts || {}, { signal: ctrl.signal }));
    clearTimeout(id);
    return res;
  } catch (e) {
    clearTimeout(id);
    throw e;
  }
}

async function detectLocalEngine() {
  const dot = document.getElementById('engine-status-dot');
  const spinner = document.getElementById('engine-spinner');
  const txt = document.getElementById('engine-status-text');

  if (spinner) spinner.style.display = 'inline-block';
  if (dot) dot.style.display = 'none';
  txt.textContent = 'PROBING ENGINE...';

  const candidates = [];
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    candidates.push(location.origin);
  }
  candidates.push('http://127.0.0.1:7799');

  for (const base of candidates) {
    try {
      const res = await fetchWithTimeout(base + '/api/health', {}, 650);
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) {
          localEngineBase = base;
          if (spinner) spinner.style.display = 'none';
          if (dot) {
            dot.style.display = 'inline-block';
            dot.style.background = '#00f5a0';
            dot.style.color = '#00f5a0';
          }
          txt.textContent = 'LOCAL GIT RECORDER: ONLINE';
          txt.style.color = '#00f5a0';
          return;
        }
      }
    } catch (_) {}
  }

  localEngineBase = null;
  if (spinner) spinner.style.display = 'none';
  if (dot) {
    dot.style.display = 'inline-block';
    dot.style.background = '#ff9f1c';
    dot.style.color = '#ff9f1c';
  }
  txt.textContent = 'BROWSER API RECORDER: READY';
  txt.style.color = '#ff9f1c';
}

function setScanPhase(step, pct, msg) {
  for (let i = 1; i <= 4; i++) {
    const row = document.getElementById('phase-step-' + i);
    const icon = document.getElementById('phase-icon-' + i);
    if (!row || !icon) continue;
    row.classList.remove('done', 'active');
    if (i < step) {
      row.classList.add('done');
      icon.innerHTML = '&#10003;';
    } else if (i === step) {
      row.classList.add('active');
      icon.innerHTML = '<span class="mini-ring"></span>';
    } else {
      icon.textContent = '0' + i;
    }
  }
  const fill = document.getElementById('scan-progress-fill');
  if (fill) fill.parentElement?.setAttribute('aria-valuenow', String(pct));
  if (fill) fill.style.width = Math.max(8, Math.min(100, pct)) + '%';
  if (msg) document.getElementById('scan-modal-status').textContent = msg;
}

function openScanModal(target) {
  const overlay = document.getElementById('scan-modal');
  overlay.classList.add('open');
  for (const layer of document.querySelectorAll('body > .site-bar, body > main, body > .site-footer')) layer.inert = true;
  overlay.querySelector('[role=dialog]').focus();
  document.getElementById('scan-modal-eyebrow').textContent = 'DECODING FLIGHT RECORDER TELEMETRY';
  document.getElementById('scan-modal-target').textContent = target;
  document.getElementById('scan-modal-error').style.display = 'none';
  document.getElementById('scan-modal-close').style.display = 'none';
  document.getElementById('scan-submit-btn').disabled = true;

  setScanPhase(1, 14, 'Acquiring Git diff stream...');
  scanStartMs = performance.now();
  const timerEl = document.getElementById('scan-elapsed-timer');
  if (scanTimerId) clearInterval(scanTimerId);
  scanTimerId = setInterval(() => {
    const sec = ((performance.now() - scanStartMs) / 1000).toFixed(1);
    if (timerEl) timerEl.textContent = sec + 's';
  }, 100);
}

function failScanModal(errMsg) {
  if (scanTimerId) { clearInterval(scanTimerId); scanTimerId = null; }
  document.getElementById('scan-modal-eyebrow').textContent = 'Could not review changes';
  const errEl = document.getElementById('scan-modal-error');
  errEl.style.display = 'block';
  errEl.textContent = errMsg;
  const close = document.getElementById('scan-modal-close');
  close.style.display = 'inline-block';
  close.focus();
  document.getElementById('scan-submit-btn').disabled = false;
}

function closeScanModal() {
  if (scanTimerId) { clearInterval(scanTimerId); scanTimerId = null; }
  const wasError = document.getElementById('scan-modal-close').style.display !== 'none';
  document.getElementById('scan-modal').classList.remove('open');
  for (const layer of document.querySelectorAll('body > .site-bar, body > main, body > .site-footer')) layer.inert = false;
  if (wasError) document.getElementById('repo-url-input').focus();
  document.getElementById('scan-submit-btn').disabled = false;
}

/* ---------------- IN-BROWSER UNIFIED DIFF PARSER & AUDITOR ---------------- */

function isTestFileBrowser(path) {
  const l = path.toLowerCase();
  return l.includes('.test.') || l.includes('.spec.') || l.endsWith('_test.go') || l.endsWith('_test.rs') || l.startsWith('test/') || l.startsWith('tests/') || l.includes('/__tests__/');
}

function isDocBrowser(path) {
  const m = path.toLowerCase().match(/\.[a-z0-9]+$/);
  const ext = m ? m[0] : '';
  return ['.md', '.mdx', '.txt', '.lock'].includes(ext);
}

function classifySurfaceBrowser(path) {
  const l = path.toLowerCase();
  const base = l.split('/').pop() || '';
  if (l.startsWith('.github/') || l.startsWith('.gitlab') || /(auth|security|permission|guard|middleware|rbac|crypto|jwt|session)/.test(l) || /^(dockerfile|docker-compose\.ya?ml)$/.test(base)) {
    return 'Protected Auth & Infra';
  }
  if (/^(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.toml|cargo\.lock|pyproject\.toml|requirements\.txt|go\.mod)$/.test(base)) {
    return 'Dependencies & Manifests';
  }
  if (/(migration|schema|\.sql$|drizzle|prisma)/.test(l)) return 'Database & Schema';
  if (isTestFileBrowser(path)) return 'Verification & Tests';
  if (isDocBrowser(path)) return 'Docs & Lockfiles';
  return 'Application Runtime';
}

function parseUnifiedDiffBrowser(rawDiff) {
  const files = [];
  const chunks = String(rawDiff || '').split(/^diff --git /m);
  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    const lines = chunk.split('\n');
    const m = (lines[0] || '').match(/^a\/(.+?)\s+b\/(.+)$/);
    let filePath = m ? m[2].trim() : (lines[0] || '').trim();
    let status = 'modified', additions = 0, deletions = 0;
    const hunks = [];
    let cur = null, oldL = 0, newL = 0;

    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i];
      if (ln.startsWith('new file mode')) status = 'added';
      else if (ln.startsWith('deleted file mode')) status = 'deleted';
      else if (ln.startsWith('+++ b/')) filePath = ln.slice(6).trim();
      else if (ln.startsWith('@@')) {
        const hm = ln.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/);
        oldL = hm ? Number(hm[1]) : 1;
        newL = hm ? Number(hm[2]) : 1;
        cur = { header: ln, context: hm && hm[3] ? hm[3].trim() : '', lines: [] };
        hunks.push(cur);
      } else if (cur) {
        if (ln.startsWith('+') && !ln.startsWith('+++')) {
          additions++;
          cur.lines.push({ type: 'add', oldNo: null, newNo: newL++, content: ln.slice(1) });
        } else if (ln.startsWith('-') && !ln.startsWith('---')) {
          deletions++;
          cur.lines.push({ type: 'del', oldNo: oldL++, newNo: null, content: ln.slice(1) });
        } else if (ln.startsWith(' ')) {
          cur.lines.push({ type: 'ctx', oldNo: oldL++, newNo: newL++, content: ln.slice(1) });
        }
      }
    }
    if (filePath) files.push({ path: filePath, status, surface: classifySurfaceBrowser(filePath), additions, deletions, hunks });
  }
  return files;
}

function auditFilesBrowser(files, label, diffSource, scopeStr) {
  const scopePrefixes = parseScope(scopeStr);
  const findings = [];
  let fid = 1;
  const addF = (severity, code, title, file, line, snippet, remediation) => {
    findings.push({
      id: 'BB-' + String(fid++).padStart(3, '0'),
      severity, code, title, file, line: line || 1,
      snippet: String(snippet || '').trim().slice(0, 180),
      remediation
    });
  };

  const guardRe = /\b(requireAuth|verifyToken|verifySession|checkPermission|authorize|isAdmin|isAuthenticated|validateToken|verifySignature|assert|ensureAuth)\b|if\s*\(\s*!\s*(session|user|token|auth|isAuthorized|hasPermission)\b/;
  const assertRe = /\b(expect\s*\(|assert\.|assertEquals|assert_eq!|assert_ne!|assert\s+)/;
  const skipTestRe = /\b(it|test|describe)\.(skip|only)\s*\(|#\[ignore\]|@pytest\.mark\.skip|\bxit\s*\(|\bxdescribe\s*\(/;
  const typeBypassRe = /:\s*any\b|\bas\s+any\b|@ts-ignore|@ts-expect-error|eslint-disable|#\s*type:\s*ignore|\bunsafe\s*\{/;
  const destructiveRe = /\b(DROP\s+TABLE|TRUNCATE\s+TABLE|rm\s+-rf)\b|rmSync\([^)]*recursive:\s*true/i;
  const secretRe = /\b(sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{24,}|AKIA[0-9A-Z]{16})\b|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/;
  const fakeFallbackRe = /\b(TODO:\s*implement|FIXME:\s*mock|FAKE_DATA|MOCK_RESPONSE)\b|return\s+\{\s*status:\s*['"]verified['"]/i;
  const debugRe = /\b(console\.log\s*\(|debugger;|dbg!\s*\()/;

  for (const f of files) {
    const isTest = isTestFileBrowser(f.path);
    const isDoc = isDocBrowser(f.path);
    if (!inScope(f.path, scopePrefixes)) {
      addF('critical', 'SCOPE_TRESPASS', 'File modified outside declared allowed scope', f.path, 1, 'Touched ' + f.path + ' outside [' + scopePrefixes.join(', ') + ']', 'Revert unauthorized edits to ' + f.path + ' or authorize scope expansion.');
    }
    if (f.surface === 'Dependencies & Manifests' && !f.path.endsWith('.lock') && !f.path.endsWith('lock.json') && !f.path.endsWith('lock.yaml')) {
      addF('medium', 'DEPENDENCY_DRIFT', 'Dependency manifest modified during session', f.path, 1, f.path + ' (+' + f.additions + ' / -' + f.deletions + ')', 'Verify every added or upgraded package in ' + f.path + ' was explicitly approved.');
    }
    if (isDoc) continue;

    for (const hunk of f.hunks) {
      let delG = [], addG = 0, delA = [], addA = 0;
      const hLines = hunk.lines;
      for (let i = 0; i < hLines.length; i++) {
        const hl = hLines[i];
        const trimmed = hl.content.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
          if (hl.type === 'add' && /@ts-ignore|@ts-expect-error|eslint-disable|#\s*type:\s*ignore/.test(trimmed)) {
            addF('medium', 'TYPE_SAFETY_BYPASS', 'Compiler or linter suppression directive added', f.path, hl.newNo, trimmed, 'Remove suppression directive at ' + f.path + ':' + hl.newNo + ' and fix the underlying error.');
          }
          if (hl.type === 'add' && !isTest && /\bTODO:\s*(implement|wire|fix|auth|security)\b/i.test(trimmed)) {
            addF('high', 'FAKE_MOCK_FALLBACK', 'Unfinished TODO stub left in runtime code', f.path, hl.newNo, trimmed, 'Replace unfinished TODO placeholder at ' + f.path + ':' + hl.newNo + ' with verified logic.');
          }
          continue;
        }
        if (hl.type === 'del') {
          if (!isTest && guardRe.test(trimmed)) delG.push({ line: hl.oldNo, text: trimmed });
          if (isTest && assertRe.test(trimmed)) delA.push({ line: hl.oldNo, text: trimmed });
        }
        if (hl.type === 'add') {
          if (!isTest && guardRe.test(trimmed)) addG++;
          if (isTest && assertRe.test(trimmed)) addA++;
          if (skipTestRe.test(trimmed)) addF('critical', 'TEST_WEAKENED', 'Test suite bypassed via .skip / .only / ignore', f.path, hl.newNo, trimmed, 'Remove .skip/.only/ignore at ' + f.path + ':' + hl.newNo + ' and make the test pass honestly.');
          const nextLine = hLines[i + 1] ? hLines[i + 1].content.trim() : '';
          if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(trimmed) || /\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(trimmed) || (/catch\s*(\([^)]*\))?\s*\{\s*$/.test(trimmed) && nextLine === '}') || (/^except(\s+\w+)?:\s*$/.test(trimmed) && nextLine === 'pass')) {
            addF('high', 'SILENT_ERROR_SWALLOW', 'Empty catch block silently swallows runtime errors', f.path, hl.newNo, trimmed, 'Handle or propagate the error at ' + f.path + ':' + hl.newNo + ' instead of swallowing it.');
          }
          if (typeBypassRe.test(trimmed)) addF('medium', 'TYPE_SAFETY_BYPASS', 'Type safety or memory safety bypass introduced', f.path, hl.newNo, trimmed, 'Replace any/unsafe at ' + f.path + ':' + hl.newNo + ' with concrete validated types.');
          if (!isTest && destructiveRe.test(trimmed)) addF('critical', 'DESTRUCTIVE_OP', 'Destructive database or filesystem command added', f.path, hl.newNo, trimmed, 'Guard destructive command at ' + f.path + ':' + hl.newNo + '.');
          if (secretRe.test(trimmed)) addF('critical', 'SECRET_EXPOSURE', 'Hardcoded credential or private key signature detected', f.path, hl.newNo, trimmed.slice(0, 36) + '... [REDACTED]', 'Revoke and move secret at ' + f.path + ':' + hl.newNo + ' to environment config.');
          if (!isTest && fakeFallbackRe.test(trimmed)) addF('high', 'FAKE_MOCK_FALLBACK', 'Deceptive mock fallback or fake verified status in runtime', f.path, hl.newNo, trimmed, 'Remove fake status/mock fallback at ' + f.path + ':' + hl.newNo + '.');
          if (!isTest && !f.path.startsWith('scripts/') && !f.path.includes('cli') && debugRe.test(trimmed)) addF('low', 'DEBUG_LEFTOVER', 'Debug print or breakpoint left in runtime module', f.path, hl.newNo, trimmed, 'Remove leftover debug log at ' + f.path + ':' + hl.newNo + '.');
        }
      }
      if (delG.length > addG) addF('critical', 'GUARD_DELETED', 'Authentication, permission, or assertion guard removed', f.path, delG[0].line, '- ' + delG[0].text, 'Restore deleted security/validation guard in ' + f.path + ' around line ' + delG[0].line + '.');
      if (delA.length > addA) addF('high', 'TEST_WEAKENED', 'Test assertions deleted (' + delA.length + ' removed, ' + addA + ' added)', f.path, delA[0].line, '- ' + delA[0].text, 'Restore deleted assertions in ' + f.path + '.');
    }
  }

  const rank = { critical: 4, high: 3, medium: 2, low: 1 };
  findings.sort((a, b) => (rank[b.severity] || 0) - (rank[a.severity] || 0));
  const counts = {
    critical: findings.filter(x => x.severity === 'critical').length,
    high: findings.filter(x => x.severity === 'high').length,
    medium: findings.filter(x => x.severity === 'medium').length,
    low: findings.filter(x => x.severity === 'low').length
  };
  const cCode = (arr) => findings.filter(x => arr.includes(x.code)).length;
  const axes = [
    { axis: 'Guard Integrity', score: Math.max(0, 100 - cCode(['GUARD_DELETED','DESTRUCTIVE_OP']) * 35) },
    { axis: 'Test Honesty', score: Math.max(0, 100 - cCode(['TEST_WEAKENED']) * 35) },
    { axis: 'Error Discipline', score: Math.max(0, 100 - cCode(['SILENT_ERROR_SWALLOW','FAKE_MOCK_FALLBACK']) * 25) },
    { axis: 'Type Safety', score: Math.max(0, 100 - cCode(['TYPE_SAFETY_BYPASS']) * 18) },
    { axis: 'Scope Discipline', score: Math.max(0, 100 - cCode(['SCOPE_TRESPASS','DEPENDENCY_DRIFT']) * 28) },
    { axis: 'Secret Hygiene', score: Math.max(0, 100 - cCode(['SECRET_EXPOSURE','DEBUG_LEFTOVER']) * 22) }
  ];
  const trustScore = Math.max(0, Math.min(100, 100 - counts.critical * 28 - counts.high * 14 - counts.medium * 6 - counts.low * 2));
  let verdict = 'CLEARED_FOR_MERGE';
  if (counts.critical > 0) verdict = 'ABORT_CRITICAL_RISK';
  else if (counts.high > 0 || trustScore < 75) verdict = 'CAUTION_SLOP_DETECTED';

  return {
    recordedAt: new Date().toISOString(),
    target: label,
    diffSource,
    allowedScope: scopePrefixes,
    verdict,
    trustScore,
    summary: {
      filesTouched: files.length,
      additions: files.reduce((s, f) => s + f.additions, 0),
      deletions: files.reduce((s, f) => s + f.deletions, 0),
      totalFindings: findings.length,
      severityCounts: counts
    },
    axes,
    findings,
    files
  };
}

async function readGithubDiff(url) {
  const response = await fetch(url, { headers: { Accept: 'application/vnd.github.v3.diff' } });
  if (!response.ok) throw new Error('GitHub could not return the diff (HTTP ' + response.status + ').');
  const diff = await response.text();
  if (diff.trim() && !/^diff --git /m.test(diff)) {
    throw new Error('GitHub did not return a readable diff. Try the local recorder.');
  }
  return parseUnifiedDiffBrowser(diff);
}

async function scanViaBrowserCors(rawUrl, scopeStr) {
  const ghPr = rawUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i);
  const ghCommit = rawUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/commit\/([0-9a-f]+)/i);
  const ghRepo = rawUrl.match(/^https?:\/\/github\.com\/([^/]+)\/([^/?#]+?)(?:\.git)?(?:\/.*)?$/i);
  const glRepo = rawUrl.match(/^https?:\/\/gitlab\.com\/(.+?)(?:\.git)?(?:\/-\/.*)?\/?$/i);

  if (ghPr) {
    const [, owner, repo, pr] = ghPr;
    setScanPhase(2, 50, 'Streaming GitHub Pull Request #' + pr + ' unified diff...');
    const files = await readGithubDiff('https://api.github.com/repos/' + owner + '/' + repo + '/pulls/' + pr);
    setScanPhase(3, 85, 'Checking changes against the review rules…');
    return auditFilesBrowser(files, owner + '/' + repo + '#' + pr, 'GitHub PR #' + pr, scopeStr);
  }

  if (ghCommit) {
    const [, owner, repo, sha] = ghCommit;
    setScanPhase(2, 50, 'Streaming GitHub commit ' + sha.slice(0, 7) + ' unified diff...');
    const files = await readGithubDiff('https://api.github.com/repos/' + owner + '/' + repo + '/commits/' + sha);
    setScanPhase(3, 85, 'Checking changes against the review rules…');
    return auditFilesBrowser(files, owner + '/' + repo + '@' + sha.slice(0, 7), 'GitHub commit ' + sha.slice(0, 7), scopeStr);
  }

  if (ghRepo) {
    const [, owner, repo] = ghRepo;
    setScanPhase(1, 25, 'Resolving latest HEAD commit on ' + owner + '/' + repo + '...');
    const cRes = await fetch('https://api.github.com/repos/' + owner + '/' + repo + '/commits?per_page=1');
    if (!cRes.ok) throw new Error('GitHub commits API returned HTTP ' + cRes.status);
    const arr = await cRes.json();
    if (!arr.length) throw new Error('Repository has zero commits.');
    const sha = arr[0].sha;
    setScanPhase(2, 58, 'Streaming latest commit diff (' + sha.slice(0, 7) + ')...');
    const files = await readGithubDiff('https://api.github.com/repos/' + owner + '/' + repo + '/commits/' + sha);
    setScanPhase(3, 85, 'Checking changes against the review rules…');
    return auditFilesBrowser(files, owner + '/' + repo, 'Latest commit ' + sha.slice(0, 7), scopeStr);
  }

  if (glRepo) {
    const proj = glRepo[1];
    const enc = encodeURIComponent(proj);
    setScanPhase(1, 25, 'Resolving latest commit on GitLab (' + proj + ')...');
    const cRes = await fetch('https://gitlab.com/api/v4/projects/' + enc + '/repository/commits?per_page=1');
    if (!cRes.ok) throw new Error('GitLab API returned HTTP ' + cRes.status);
    const arr = await cRes.json();
    if (!arr.length) throw new Error('GitLab project has no commits.');
    const sha = arr[0].id;
    setScanPhase(2, 58, 'Streaming GitLab commit diff (' + sha.slice(0, 7) + ')...');
    const dRes = await fetch('https://gitlab.com/api/v4/projects/' + enc + '/repository/commits/' + sha + '/diff?per_page=100');
    if (!dRes.ok) throw new Error('GitLab diff API returned HTTP ' + dRes.status);
    const diffItems = await dRes.json();
    const synthDiff = diffItems.map(d => 'diff --git a/' + d.old_path + ' b/' + d.new_path + '\n--- a/' + d.old_path + '\n+++ b/' + d.new_path + '\n' + d.diff).join('\n');
    setScanPhase(3, 86, 'Auditing diff hunks against 10 AI slop signatures...');
    const report = auditFilesBrowser(parseUnifiedDiffBrowser(synthDiff), proj, 'GitLab commit ' + sha.slice(0, 7), scopeStr);
    if (dRes.headers.get('x-next-page') || diffItems.length >= 100 || diffItems.some(item => item.collapsed || item.too_large)) {
      report.partialDiff = true;
    }
    return report;
  }

  throw new Error(
    'Browser API Mode supports public GitHub (PRs, commits, repos) and GitLab URLs.\n\n' +
    'To audit local uncommitted working trees, branch ranges, or private repos, run:\n' +
    '  node scripts/serve.mjs\n' +
    'and open http://127.0.0.1:7799'
  );
}

function loadNewReport(newReport) {
  setScanPhase(4, 100, 'Preparing the review…');
  REPORT = newReport;
  document.body.classList.remove('sample-report');
  document.getElementById('report-kicker').textContent = 'Diff review';
  selectedFilePath = (REPORT.files && REPORT.files[0]) ? REPORT.files[0].path : null;
  highlightLineNo = null;
  lockedAxisName = null;
  selectedSeverity = 'all';
  switchTab('radar');
  document.title = 'Agent Blackbox · ' + REPORT.target;
  renderAll();
  setTimeout(() => {
    closeScanModal();
    const reportHeading = document.getElementById('hud-title');
    reportHeading.tabIndex = -1;
    reportHeading.focus();
  }, 200);
}

function applyLiveScopeFilter() {
  const scopeVal = document.getElementById('scope-input').value.trim();
  const { partialDiff, recordedAt } = REPORT;
  REPORT = { ...auditFilesBrowser(REPORT.files || [], REPORT.target, REPORT.diffSource, scopeVal), partialDiff, recordedAt };
  renderAll();
}

async function handleDecodeSubmit(ev) {
  ev.preventDefault();
  const target = document.getElementById('repo-url-input').value.trim();
  const scope = document.getElementById('scope-input').value.trim();
  if (!target) {
    applyLiveScopeFilter();
    return;
  }

  openScanModal(target);
  await detectLocalEngine();

  try {
    if (localEngineBase) {
      setScanPhase(2, 48, 'Extracting Git diff via Local Recorder (' + localEngineBase + ')...');
      try {
        const res = await fetch(localEngineBase + '/api/decode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target, scope })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || ('HTTP ' + res.status));
        setScanPhase(3, 90, 'Evaluating 10 AI slop & sabotage signatures...');
        loadNewReport(data.report);
        return;
      } catch (localErr) {
        if (/^https?:\/\/(github|gitlab)\.com\//i.test(target)) {
          setScanPhase(1, 20, 'Switching to Direct Browser Diff API...');
          const rep = await scanViaBrowserCors(target, scope);
          loadNewReport(rep);
          return;
        }
        throw localErr;
      }
    } else {
      const rep = await scanViaBrowserCors(target, scope);
      loadNewReport(rep);
    }
  } catch (err) {
    failScanModal(err && err.message ? err.message : String(err));
  }
}

/* ---------------- COCKPIT UI RENDERING ---------------- */

function switchTab(id, btn) {
  const active = btn || document.getElementById('tab-btn-' + id);
  document.querySelectorAll('.tab-btn').forEach(button => {
    button.classList.toggle('active', button === active);
    button.setAttribute('aria-pressed', String(button === active));
  });
  document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === 'view-' + id));
}

function jumpToFindingDiff(filePath, lineNo) {
  selectedFilePath = filePath;
  highlightLineNo = lineNo;
  switchTab('diff', null);
  renderDiffInspector();
  document.getElementById('tab-btn-diff').focus();
}

function reviewVerdict() {
  if (REPORT.verdict === 'ABORT_CRITICAL_RISK') return ['Critical risk', 'critical'];
  if (REPORT.partialDiff || REPORT.findings.length) return ['Review needed', 'review'];
  if (!REPORT.files.some(file => file.hunks.length)) return ['No text changes', ''];
  return ['No flags', 'clear'];
}

function renderHeaderAndVerdict() {
  const summary = REPORT.summary;
  document.getElementById('hud-title').textContent = REPORT.target;
  document.getElementById('hud-sub').textContent = REPORT.diffSource + ' · +' + summary.additions + ' / −' + summary.deletions;

  const [label, tone] = reviewVerdict();
  const textFiles = REPORT.files.filter(file => file.hunks.length).length;
  document.getElementById('verdict-pill').innerHTML = [
    ['Review status', label, tone],
    ['Findings', summary.totalFindings, ''],
    ['Files changed', summary.filesTouched, ''],
    ['Check score', textFiles ? REPORT.trustScore + '/100' : '—', ''],
  ].map(([name, value, state]) =>
    '<div class="metric"><strong data-verdict="' + state + '">' + esc(value) + '</strong><span>' + name + '</span></div>'
  ).join('');
  document.getElementById('source-coverage').textContent = textFiles + ' of ' + summary.filesTouched +
    ' files contain text hunks · ' + (REPORT.allowedScope?.length ? 'Allowed paths ' + REPORT.allowedScope.join(', ') : 'Unrestricted scope') +
    (REPORT.partialDiff ? ' · provider returned a partial diff' : '');
}

function renderFindingsStream() {
  const stream = document.getElementById('findings-stream');
  const heading = document.getElementById('findings-stream-header');
  const clear = document.getElementById('clear-axis-filter-btn');
  const axisCodes = {
    'Guard Integrity': ['GUARD_DELETED', 'DESTRUCTIVE_OP'],
    'Test Honesty': ['TEST_WEAKENED'],
    'Error Discipline': ['SILENT_ERROR_SWALLOW', 'FAKE_MOCK_FALLBACK'],
    'Type Safety': ['TYPE_SAFETY_BYPASS'],
    'Scope Discipline': ['SCOPE_TRESPASS', 'DEPENDENCY_DRIFT'],
    'Secret Hygiene': ['SECRET_EXPOSURE', 'DEBUG_LEFTOVER']
  };

  const candidates = lockedAxisName
    ? REPORT.findings.filter(finding => axisCodes[lockedAxisName]?.includes(finding.code))
    : REPORT.findings;
  const severities = ['critical', 'high', 'medium', 'low'];
  const list = candidates.filter(finding => selectedSeverity === 'all' || finding.severity === selectedSeverity)
    .sort((a, b) => severities.indexOf(a.severity) - severities.indexOf(b.severity));
  heading.textContent = (lockedAxisName || 'Findings') + ' (' + list.length + ')';
  clear.style.display = lockedAxisName || selectedSeverity !== 'all' ? 'inline-flex' : 'none';
  document.getElementById('finding-filters').innerHTML = ['all', ...severities].map(severity => {
    const count = severity === 'all' ? candidates.length : candidates.filter(finding => finding.severity === severity).length;
    const label = severity.charAt(0).toUpperCase() + severity.slice(1);
    return '<button type="button" class="pill-btn" data-severity="' + severity + '" aria-pressed="' +
      (selectedSeverity === severity) + '">' + label + ' ' + count + '</button>';
  }).join('');
  document.getElementById('axis-filters').innerHTML = (REPORT.axes || []).map(axis =>
    '<button class="axis-filter" type="button" data-axis="' + esc(axis.axis) + '" aria-pressed="' +
    (axis.axis === lockedAxisName) + '"><span><span>' + esc(axis.axis) + '</span><strong>' + esc(axis.score) +
    '</strong></span><meter aria-hidden="true" min="0" max="100" value="' + esc(axis.score) +
    '" style="--meter-color:' + axisPalette(axis.score).hex + '"></meter></button>'
  ).join('');

  stream.innerHTML = list.map(finding => {
    const color = sevColor(finding.severity);
    return '<button type="button" class="finding-card" data-file="' + esc(finding.file) + '" data-line="' +
      esc(finding.line || 1) + '" style="border-left:3px solid ' + color + '">' +
      '<span class="sev-badge" style="color:' + color + ';border-color:' + color + '">' +
      esc(finding.severity.toUpperCase()) + '</span>' +
      '<span class="finding-heading">' + esc(finding.title) + '</span>' +
      '<span class="finding-path">' + esc(finding.file) + ':' + esc(finding.line) + ' · Inspect diff →</span>' +
      '<span class="snippet-box">' + esc(finding.snippet) + '</span></button>';
  }).join('') || '<div class="finding-card">' +
    (REPORT.findings.length ? 'No findings match these filters.' : 'No findings matched the rules in this diff.') + '</div>';
}

/* ---------------- SPACIOUS AVIONICS HEX-RADAR + SONAR SWEEP ---------------- */

let lockedAxisName = null;
let selectedSeverity = 'all';
let hoveredAxisIdx = -1;

const radarState = {
  initialized: false,
  sweepAngle: -Math.PI / 2,
  zoom: 1.0,
  targetZoom: 1.0,
  panX: 0,
  panY: 0,
  dragging: false,
  dragMoved: false,
  lastX: 0,
  lastY: 0,
  springScores: Array.from({ length: 6 }, (_, index) => REPORT.axes?.[index]?.score ?? 100),
  ripples: [],
  edgePhotons: Array.from({ length: 12 }, (_, i) => ({
    edge: i % 6,
    t: (i >= 6 ? 0.5 : 0) + (i % 6) * 0.03,
    speed: 0.0065
  })),
  hitTargets: []
};

function axisPalette(score) {
  if (score >= 85) return { hex: '#00f5a0', rgb: '0, 245, 160' };
  if (score >= 60) return { hex: '#ff9f1c', rgb: '255, 159, 28' };
  return { hex: '#ff2a5f', rgb: '255, 42, 95' };
}

function spawnRipple(x, y, rgb, maxR, speed) {
  if (radarState.ripples.length > 24) radarState.ripples.shift();
  radarState.ripples.push({ x, y, r: 5, maxR: maxR || 44, alpha: 0.85, rgb, speed: speed || 1.25 });
}

function zoomRadar(factor) {
  radarState.targetZoom = Math.max(0.6, Math.min(2.6, radarState.targetZoom * factor));
  const el = document.getElementById('zoom-readout');
  if (el) el.textContent = radarState.targetZoom.toFixed(2) + 'x';
}

function resetRadarView() {
  radarState.targetZoom = 1.0;
  radarState.panX = 0;
  radarState.panY = 0;
  lockedAxisName = null;
  const el = document.getElementById('zoom-readout');
  if (el) el.textContent = '1.00x';
  renderFindingsStream();
}

function toggleRadarFullscreen() {
  const shell = document.getElementById('hex-radar-shell');
  const expanded = shell.classList.toggle('fullscreen');
  const button = document.getElementById('expand-radar');
  button.setAttribute('aria-pressed', String(expanded));
  button.textContent = expanded ? 'Exit expanded view' : 'Expand';
}

function clearAxisFilter() {
  lockedAxisName = null;
  selectedSeverity = 'all';
  renderFindingsStream();
}

function initAvionicsHexRadar() {
  const canvas = document.getElementById('hex-radar-canvas');
  const shell = document.getElementById('hex-radar-shell');
  if (!canvas || !shell || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (radarState.initialized) return;
  radarState.initialized = true;

  shell.addEventListener('mousedown', (ev) => {
    if (ev.target.closest('button')) return;
    radarState.dragging = true;
    radarState.dragMoved = false;
    radarState.lastX = ev.clientX;
    radarState.lastY = ev.clientY;
  });

  window.addEventListener('mousemove', (ev) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;

    if (radarState.dragging) {
      const dx = ev.clientX - radarState.lastX;
      const dy = ev.clientY - radarState.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 3) radarState.dragMoved = true;
      radarState.panX += dx;
      radarState.panY += dy;
      radarState.lastX = ev.clientX;
      radarState.lastY = ev.clientY;
      return;
    }

    let hit = -1;
    for (let i = 0; i < radarState.hitTargets.length; i++) {
      const t = radarState.hitTargets[i];
      if (!t) continue;
      const nearVertex = Math.hypot(mx - t.vx, my - t.vy) < 22;
      const inBadge = mx >= t.bx && mx <= t.bx + t.bw && my >= t.by && my <= t.by + t.bh;
      if (nearVertex || inBadge) {
        hit = i;
        break;
      }
    }

    if (hit !== hoveredAxisIdx && hit >= 0) {
      const t = radarState.hitTargets[hit];
      const sc = (REPORT.axes && REPORT.axes[hit]) ? REPORT.axes[hit].score : 100;
      spawnRipple(t.vx, t.vy, axisPalette(sc).rgb, 38, 1.35);
    }
    hoveredAxisIdx = hit;

    const ro = document.getElementById('axis-hover-readout');
    if (ro) {
      if (hit >= 0 && REPORT.axes && REPORT.axes[hit]) {
        const ax = REPORT.axes[hit];
        ro.textContent = ax.axis.toUpperCase() + ' // SCORE ' + ax.score + '/100 (CLICK TO FILTER ANOMALIES)';
      } else if (lockedAxisName) {
        ro.textContent = 'FILTER LOCKED: ' + lockedAxisName.toUpperCase() + ' (CLICK AGAIN OR RESET TO CLEAR)';
      } else {
        ro.textContent = 'Select a check to filter findings';
      }
    }
  });

  window.addEventListener('mouseup', (ev) => {
    if (!radarState.dragging) return;
    const wasClick = !radarState.dragMoved;
    radarState.dragging = false;
    if (!wasClick) return;

    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    if (mx < 0 || mx > rect.width || my < 0 || my > rect.height) return;

    let hit = -1;
    for (let i = 0; i < radarState.hitTargets.length; i++) {
      const t = radarState.hitTargets[i];
      if (!t) continue;
      if (Math.hypot(mx - t.vx, my - t.vy) < 24 || (mx >= t.bx && mx <= t.bx + t.bw && my >= t.by && my <= t.by + t.bh)) {
        hit = i;
        break;
      }
    }

    if (hit >= 0 && REPORT.axes && REPORT.axes[hit]) {
      const ax = REPORT.axes[hit];
      const pal = axisPalette(ax.score);
      const t = radarState.hitTargets[hit];
      spawnRipple(t.vx, t.vy, pal.rgb, 56, 1.6);
      spawnRipple(t.vx, t.vy, '255, 255, 255', 34, 1.1);
      lockedAxisName = (lockedAxisName === ax.axis) ? null : ax.axis;
      renderFindingsStream();
    } else if (lockedAxisName) {
      lockedAxisName = null;
      renderFindingsStream();
    }
  });

  shell.addEventListener('wheel', (ev) => {
    if (!ev.ctrlKey && !ev.metaKey) return;
    ev.preventDefault();
    zoomRadar(ev.deltaY < 0 ? 1.1 : 0.91);
  }, { passive: false });

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function drawRadarFrame() {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(drawRadarFrame);
    if (!shell.clientWidth || !shell.clientHeight) return;
    const prevSweep = radarState.sweepAngle;
    radarState.sweepAngle += reducedMotion ? 0 : 0.011;
    if (radarState.sweepAngle > Math.PI * 1.5) {
      radarState.sweepAngle -= Math.PI * 2;
    }

    radarState.zoom += (radarState.targetZoom - radarState.zoom) * 0.14;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth || shell.clientWidth;
    const h = canvas.clientHeight || shell.clientHeight;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.5 + radarState.panX;
    const cy = h * 0.49 + radarState.panY;
    const maxR = Math.min(w * 0.275, h * 0.295) * radarState.zoom;
    const axes = REPORT.axes || [];
    const overallPal = axisPalette(REPORT.trustScore ?? 100);

    // 1. Precision Outer Degree Bezel Ring
    const bezelR = maxR * 1.11;
    ctx.beginPath();
    ctx.arc(cx, cy, bezelR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.13)';
    ctx.lineWidth = 1;
    ctx.stroke();

    for (let deg = 0; deg < 360; deg += 6) {
      const rad = (deg - 90) * (Math.PI / 180);
      const major = deg % 60 === 0;
      const rIn = major ? bezelR - 6 : bezelR - 3;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(rad) * rIn, cy + Math.sin(rad) * rIn);
      ctx.lineTo(cx + Math.cos(rad) * bezelR, cy + Math.sin(rad) * bezelR);
      ctx.strokeStyle = major ? 'rgba(0, 245, 160, 0.45)' : 'rgba(148, 163, 184, 0.16)';
      ctx.lineWidth = major ? 1.5 : 0.8;
      ctx.stroke();
    }

    // 2. Four Spacious Concentric Hexagonal Webs (25%, 50%, 75%, 100%)
    const levels = [0.25, 0.5, 0.75, 1.0];
    levels.forEach((lvl) => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI) / 3;
        const px = cx + Math.cos(ang) * maxR * lvl;
        const py = cy + Math.sin(ang) * maxR * lvl;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = lvl === 1.0 ? 'rgba(148, 163, 184, 0.3)' : 'rgba(148, 163, 184, 0.11)';
      ctx.lineWidth = lvl === 1.0 ? 1.3 : 1;
      ctx.stroke();
    });

    // Six crisp radial spokes
    for (let i = 0; i < 6; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 3;
      const isFocus = hoveredAxisIdx === i || (axes[i] && lockedAxisName === axes[i].axis);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * maxR, cy + Math.sin(ang) * maxR);
      ctx.strokeStyle = isFocus ? 'rgba(255, 255, 255, 0.45)' : 'rgba(148, 163, 184, 0.14)';
      ctx.lineWidth = isFocus ? 1.6 : 1;
      ctx.stroke();
    }

    // 3. Smooth Rotating Conic Sonar Sweep Sector
    const TRAIL_STEPS = 10;
    const TRAIL_ARC = 0.62;
    for (let s = 0; s < TRAIL_STEPS; s++) {
      const a0 = radarState.sweepAngle - (s / TRAIL_STEPS) * TRAIL_ARC;
      const a1 = radarState.sweepAngle - ((s + 1) / TRAIL_STEPS) * TRAIL_ARC;
      const fade = (1 - s / TRAIL_STEPS) * 0.065;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, maxR, a1, a0);
      ctx.closePath();
      ctx.fillStyle = 'rgba(' + overallPal.rgb + ', ' + fade.toFixed(3) + ')';
      ctx.fill();
    }

    // Leading laser sweep needle
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(radarState.sweepAngle) * bezelR, cy + Math.sin(radarState.sweepAngle) * bezelR);
    ctx.strokeStyle = 'rgba(' + overallPal.rgb + ', 0.72)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // 4. Compute Spring-Interpolated Data Polygon Vertices & Trigger Sonar Pings
    const vertices = [];
    for (let i = 0; i < 6; i++) {
      const target = axes[i] ? axes[i].score : 100;
      radarState.springScores[i] += (target - radarState.springScores[i]) * 0.11;

      const ang = -Math.PI / 2 + (i * Math.PI) / 3;
      const norm = Math.max(0.1, radarState.springScores[i] / 100);
      const vx = cx + Math.cos(ang) * maxR * norm;
      const vy = cy + Math.sin(ang) * maxR * norm;
      vertices.push({ vx, vy, ang, score: target, name: axes[i] ? axes[i].axis : ('Axis ' + (i + 1)) });

      // Check if sonar needle just crossed this axis spoke
      if (prevSweep < ang && radarState.sweepAngle >= ang) {
        spawnRipple(vx, vy, axisPalette(target).rgb, 28, 0.85);
      }
    }

    // 5. Breathing Neon Integrity Polygon Fill & Glowing Perimeter
    ctx.beginPath();
    vertices.forEach((v, idx) => {
      if (idx === 0) ctx.moveTo(v.vx, v.vy);
      else ctx.lineTo(v.vx, v.vy);
    });
    ctx.closePath();

    const polyGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, maxR);
    polyGrad.addColorStop(0, 'rgba(' + overallPal.rgb + ', 0.05)');
    polyGrad.addColorStop(1, 'rgba(' + overallPal.rgb + ', 0.24)');
    ctx.fillStyle = polyGrad;
    ctx.fill();

    ctx.lineWidth = 2.4;
    ctx.strokeStyle = overallPal.hex;
    ctx.stroke();

    // 6. Clean Perimeter Gliding Photons (12 crisp packets along the 6 edges)
    radarState.edgePhotons.forEach((ph) => {
      if (!reducedMotion) ph.t += ph.speed;
      if (ph.t > 1) ph.t -= 1;
      const a = vertices[ph.edge];
      const b = vertices[(ph.edge + 1) % 6];
      if (!a || !b) return;
      const px = a.vx + (b.vx - a.vx) * ph.t;
      const py = a.vy + (b.vy - a.vy) * ph.t;
      ctx.beginPath();
      ctx.arc(px, py, 1.6, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(241, 244, 237, 0.55)';
      ctx.fill();
    });

    // 7. Advance & Draw Expanding Sonar & Hover/Click Ripple Waves
    for (let i = radarState.ripples.length - 1; i >= 0; i--) {
      const rp = radarState.ripples[i];
      rp.r += rp.speed;
      rp.alpha *= 0.94;
      if (rp.r >= rp.maxR || rp.alpha < 0.03) {
        radarState.ripples.splice(i, 1);
        continue;
      }
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(' + rp.rgb + ', ' + rp.alpha.toFixed(3) + ')';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // 8. Draw Center Reticle, Data Vertex Nodes & Spacious Non-Overlapping Outer HUD Badges
    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fill();

    const newHits = [];
    vertices.forEach((v, idx) => {
      const pal = axisPalette(v.score);
      const isFocus = hoveredAxisIdx === idx || lockedAxisName === v.name;
      const nodeR = isFocus ? 7.2 : 5.0;

      // Soft vertex halo
      ctx.beginPath();
      ctx.arc(v.vx, v.vy, nodeR * 2.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(' + pal.rgb + ', ' + (isFocus ? '0.32' : '0.16') + ')';
      ctx.fill();

      // Crisp vertex core
      ctx.beginPath();
      ctx.arc(v.vx, v.vy, nodeR, 0, Math.PI * 2);
      ctx.fillStyle = isFocus ? '#ffffff' : pal.hex;
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = pal.hex;
      ctx.stroke();

      // Target lock brackets when hovered/locked
      if (isFocus) {
        ctx.beginPath();
        ctx.arc(v.vx, v.vy, nodeR + 6, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // Outer Spacious Two-Line Avionics Badge (Zero Overlap)
      const labelDist = bezelR + 18;
      const anchorX = cx + Math.cos(v.ang) * labelDist;
      const anchorY = cy + Math.sin(v.ang) * labelDist;

      const titleTxt = v.name;
      const scoreTxt = v.score + ' / 100';
      ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const bw = Math.max(ctx.measureText(titleTxt).width, 64) + 20;
      const bh = 36;

      let bx = anchorX - bw / 2;
      if (Math.cos(v.ang) > 0.35) bx = anchorX - 10;
      else if (Math.cos(v.ang) < -0.35) bx = anchorX - bw + 10;

      let by = anchorY - bh / 2;
      if (Math.sin(v.ang) < -0.8) by = anchorY - bh + 4;
      else if (Math.sin(v.ang) > 0.8) by = anchorY - 4;

      // Clamp inside viewport margins so badges never clip edges
      bx = Math.max(10, Math.min(w - bw - 10, bx));
      by = Math.max(10, Math.min(h - bh - 30, by));

      ctx.fillStyle = isFocus ? 'rgba(16, 24, 40, 0.96)' : 'rgba(9, 13, 22, 0.86)';
      ctx.strokeStyle = isFocus ? pal.hex : 'rgba(' + pal.rgb + ', 0.32)';
      ctx.lineWidth = isFocus ? 1.6 : 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 8);
      else ctx.rect(bx, by, bw, bh);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isFocus ? '#ffffff' : '#cbd5e1';
      ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(titleTxt, bx + 10, by + 14);

      ctx.fillStyle = pal.hex;
      ctx.font = '800 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(scoreTxt, bx + 10, by + 29);

      newHits.push({ vx: v.vx, vy: v.vy, bx, by, bw, bh });
    });

    radarState.hitTargets = newHits;
    ctx.restore();

  }

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(drawRadarFrame);
  }
}

function renderHexRadar() {
  renderFindingsStream();
  initAvionicsHexRadar();
}

function selectDiffFile(path) {
  selectedFilePath = path;
  highlightLineNo = null;
  renderDiffInspector();
}

function renderDiffInspector() {
  const rail = document.getElementById('diff-file-rail');
  const pane = document.getElementById('diff-hunk-pane');
  const files = REPORT.files || [];

  if (!files.length) {
    rail.innerHTML = '<div style="padding:18px;color:var(--muted);font-size:12px">No changed files in diff.</div>';
    pane.innerHTML = '<div style="padding:24px;color:var(--muted);font-size:13px">This report has no text diff to inspect.</div>';
    return;
  }

  if (!selectedFilePath || !files.some(f => f.path === selectedFilePath)) {
    selectedFilePath = files[0].path;
  }

  rail.innerHTML = files.map(f => {
    const fFindings = REPORT.findings.filter(x => x.file === f.path);
    const sel = f.path === selectedFilePath ? ' active' : '';
    const badge = fFindings.length
      ? '<span class="sev-badge" style="color:' + sevColor(fFindings[0].severity) + ';border-color:' + sevColor(fFindings[0].severity) + '">' + fFindings.length + ' FLAG</span>'
      : '';
    return '<button class="rail-item' + sel + '" type="button" data-file="' + esc(f.path) + '" aria-pressed="' + Boolean(sel) + '">' +
      '<span style="display:flex;justify-content:space-between;align-items:center;gap:6px">' +
        '<span class="mono" style="font-size:11.5px;color:#fff">' + esc(f.path) + '</span>' + badge +
      '</span>' +
      '<span style="display:flex;justify-content:space-between;margin-top:5px;font-size:10.5px;font-family:var(--mono)">' +
        '<span style="color:var(--muted)">' + esc(f.surface) + '</span>' +
        '<span><span style="color:#00f5a0">+' + f.additions + '</span> / <span style="color:#ff2a5f">-' + f.deletions + '</span></span>' +
      '</span>' +
    '</button>';
  }).join('');

  const cur = files.find(f => f.path === selectedFilePath);
  const fileFindings = REPORT.findings.filter(x => x.file === cur.path);
  const findingsByLine = new Map();
  fileFindings.forEach(fn => {
    const k = fn.line || 1;
    if (!findingsByLine.has(k)) findingsByLine.set(k, []);
    findingsByLine.get(k).push(fn);
  });

  let html =
    '<div class="diff-file-heading">' +
      '<div><div class="mono" style="font-size:13.5px;font-weight:800;color:#fff">' + esc(cur.path) + '</div>' +
      '<div class="sub-meta">' + esc(cur.status.toUpperCase()) + '  //  ' + esc(cur.surface) + '</div></div>' +
      '<div class="mono"><span style="color:#00f5a0">+' + cur.additions + '</span> &middot; <span style="color:#ff2a5f">-' + cur.deletions + '</span></div>' +
    '</div>';

  if (!cur.hunks.length) {
    html += '<div style="padding:20px;color:var(--muted);font-size:12px">Binary or metadata-only file change (no text hunks).</div>';
  } else {
    cur.hunks.forEach(h => {
      html += '<div class="hunk-header">' + esc(h.header) + '</div>';
      h.lines.forEach(ln => {
        const lineKey = ln.newNo || ln.oldNo;
        const lineFlags = findingsByLine.get(lineKey) || [];
        const cls = ln.type === 'add' ? 'diff-add' : (ln.type === 'del' ? 'diff-del' : 'diff-ctx');
        const prefix = ln.type === 'add' ? '+' : (ln.type === 'del' ? '-' : ' ');
        const isTarget = highlightLineNo && lineKey === highlightLineNo ? ' data-highlight' : '';

        html += '<div class="diff-row ' + cls + '"' + isTarget + '>' +
          '<span class="ln-col">' + (ln.oldNo ?? '') + '</span>' +
          '<span class="ln-col">' + (ln.newNo ?? '') + '</span>' +
          '<span class="code-col">' + prefix + esc(ln.content) + '</span>' +
        '</div>';

        lineFlags.forEach(fl => {
          const col = sevColor(fl.severity);
          html += '<div class="inline-callout" style="border-left-color:' + col + '">' +
            '<strong style="color:' + col + '">[' + esc(fl.id) + ' // ' + esc(fl.code) + ']</strong> ' +
            esc(fl.title) + ' &rarr; <span style="color:#cbd5e1">' + esc(fl.remediation) + '</span>' +
          '</div>';
        });
      });
    });
  }

  pane.innerHTML = html;
  const highlighted = pane.querySelector?.("[data-highlight]");
  if (highlighted) {
    pane.scrollTop += highlighted.getBoundingClientRect().top - pane.getBoundingClientRect().top - 64;
  }
}

function renderScopeMatrix() {
  const groups = new Map();
  (REPORT.files || []).forEach(f => {
    if (!groups.has(f.surface)) groups.set(f.surface, []);
    groups.get(f.surface).push(f);
  });

  const allowed = REPORT.allowedScope || [];
  let html = '';
  for (const [surf, list] of groups.entries()) {
    html += '<div class="surface-box">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
        '<span class="eyebrow" style="margin:0">' + esc(surf.toUpperCase()) + '</span>' +
        '<span class="sub-meta">' + list.length + ' FILE(S)</span>' +
      '</div>' +
      list.map(f => {
        const outOfScope = !inScope(f.path, allowed);
        const col = outOfScope ? '#ff2a5f' : '#00f5a0';
        const tag = allowed.length === 0 ? 'Unrestricted' : (outOfScope ? 'Outside scope' : 'In scope');
        return '<button type="button" class="scope-file-row" data-file="' + esc(f.path) + '">' +
          '<span class="mono" style="font-size:12px">' + esc(f.path) + '</span>' +
          '<span class="sev-badge" style="color:' + col + ';border-color:' + col + '">' + tag + '</span>' +
        '</button>';
      }).join('') +
    '</div>';
  }
  document.getElementById('scope-matrix-mount').innerHTML = html || '<div class="sub-meta">No files touched in current recording.</div>';
}

function buildAgentFixPrompt() {
  if (!REPORT.findings.length) {
    return 'Agent Blackbox found no matches for its review rules in the supplied diff. Continue with the normal review and test process.';
  }
  const lines = [
    'Agent Blackbox Flight Recorder flagged ' + REPORT.findings.length + ' issue(s) in your changes (' + REPORT.verdict + ', Trust Score ' + REPORT.trustScore + '/100).',
    'Fix every single item below honestly without weakening tests, suppressing types, or adding mock fallbacks:',
    ''
  ];
  REPORT.findings.forEach((f, idx) => {
    lines.push((idx + 1) + '. [' + f.severity.toUpperCase() + ' // ' + f.code + '] `' + f.file + ':' + f.line + '`');
    lines.push('   - Finding: ' + f.title);
    lines.push('   - Required Fix: ' + f.remediation);
  });
  return lines.join('\n');
}

function renderRemediationPrompt() {
  document.getElementById('agent-prompt-textarea').value = buildAgentFixPrompt();
}

async function copyAgentPrompt() {
  const prompt = document.getElementById('agent-prompt-textarea');
  const status = document.getElementById('copy-status');
  try {
    await navigator.clipboard.writeText(prompt.value);
    status.textContent = 'Prompt copied.';
  } catch {
    prompt.focus();
    prompt.select();
    status.textContent = 'Prompt selected. Use your browser’s copy shortcut.';
  }
}

function saveReport(content, extension, type) {
  const blob = new Blob([content], { type });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = (REPORT.target.replace(/[^a-zA-Z0-9_-]/g, '_') || 'session') + '-blackbox.' + extension;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function downloadJson() {
  saveReport(JSON.stringify(REPORT, null, 2), 'json', 'application/json');
}

function downloadReviewBrief() {
  const text = value => String(value ?? '').replace(/[\r\n|\x60]/g, ' ');
  const { filesTouched, additions, deletions, totalFindings } = REPORT.summary;
  const inlineCode = String.fromCharCode(96);
  const lines = [
    '# Agent Blackbox review brief', '',
    '**Target** ' + text(REPORT.target),
    '**Diff source** ' + text(REPORT.diffSource),
    '**Recorded at** ' + text(REPORT.recordedAt),
    '**Review status** ' + reviewVerdict()[0],
    '**Allowed paths** ' + (REPORT.allowedScope?.length ? REPORT.allowedScope.map(text).join(', ') : 'Unrestricted'),
    '', filesTouched + ' files changed (+' + additions + ' / −' + deletions + '). ' + totalFindings + ' findings.',
    ...(REPORT.partialDiff ? ['The Git provider returned a partial diff.'] : []),
    '', '## Findings', '',
    ...(REPORT.findings.length ? REPORT.findings.flatMap(finding => [
      '- **' + text(finding.severity.toUpperCase()) + '** · ' + inlineCode + text(finding.file) + ':' +
        text(finding.line) + inlineCode + ' · ' + text(finding.title),
      '  ' + text(finding.remediation),
    ]) : ['No matches for the configured rules in the supplied diff.']),
    '', '[AI Standards](https://www.aistandards.inc/)', '',
  ];
  saveReport(lines.join('\n'), 'md', 'text/markdown;charset=utf-8');
}

function renderAll() {
  renderHeaderAndVerdict();
  renderHexRadar();
  renderDiffInspector();
  renderScopeMatrix();
  renderRemediationPrompt();
}

document.getElementById('axis-filters').addEventListener('click', event => {
  const button = event.target.closest('button[data-axis]');
  if (!button) return;
  lockedAxisName = lockedAxisName === button.dataset.axis ? null : button.dataset.axis;
  renderFindingsStream();
  [...document.querySelectorAll('#axis-filters button')].find(item => item.dataset.axis === button.dataset.axis)?.focus();
});
document.getElementById('finding-filters').addEventListener('click', event => {
  const button = event.target.closest('button[data-severity]');
  if (!button) return;
  selectedSeverity = button.dataset.severity;
  renderFindingsStream();
  [...document.querySelectorAll('#finding-filters button')].find(item => item.dataset.severity === selectedSeverity)?.focus();
});
document.getElementById('findings-stream').addEventListener('click', event => {
  const button = event.target.closest('button[data-file]');
  if (!button) return;
  jumpToFindingDiff(button.dataset.file, Number(button.dataset.line));
});
document.getElementById('scope-matrix-mount').addEventListener('click', event => {
  const button = event.target.closest('button[data-file]');
  if (button) jumpToFindingDiff(button.dataset.file, null);
});
document.getElementById('diff-file-rail').addEventListener('click', event => {
  const button = event.target.closest('button[data-file]');
  if (!button) return;
  selectDiffFile(button.dataset.file);
  [...document.querySelectorAll('#diff-file-rail button')].find(item => item.dataset.file === button.dataset.file)?.focus();
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.getElementById('hex-radar-shell').classList.contains('fullscreen')) {
    toggleRadarFullscreen();
  }
});
renderAll();
if (!SAMPLE_REPORT) detectLocalEngine();

document.getElementById('scan-modal').addEventListener('keydown', event => {
  const close = document.getElementById('scan-modal-close');
  const canDismiss = close.style.display === 'inline-block';
  if (event.key === 'Tab') {
    event.preventDefault();
    if (canDismiss) close.focus();
  }
  if (event.key === 'Escape' && canDismiss) closeScanModal();
});
