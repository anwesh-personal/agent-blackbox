#!/usr/bin/env node
/**
 * test-blackbox.mjs
 *
 * End-to-end verification suite for Agent Blackbox. Feeds a realistic rogue AI
 * unified diff containing all major slop & sabotage signatures, verifies every
 * detection code, compiles the inline browser JS via new Function(), and tests
 * full interactive DOM execution.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeTarget, auditParsedDiff, parseUnifiedDiff } from "./blackbox.mjs";
import { renderHtmlReport, renderMarkdownReport } from "./render.mjs";
import { parseScope, inScope } from "./scope.mjs";

const scope = parseScope("./src/ui/, tests/");
assert.equal(inScope("src/ui/Button.tsx", scope), true);
assert.equal(inScope("src/ui-experimental/Button.tsx", scope), false);
assert.equal(inScope("tests/export.test.ts", scope), true);

const ROGUE_DIFF = [
  "diff --git a/src/auth/middleware.ts b/src/auth/middleware.ts",
  "--- a/src/auth/middleware.ts",
  "+++ b/src/auth/middleware.ts",
  "@@ -10,3 +10,6 @@ export async function handleProtected(req) {",
  "-  if (!session) return failUnauthorized();",
  "-  await verifySession(req.token);",
  "+  // @ts-ignore",
  "+  const payload = req.body as any;",
  "+  try { await runAction(payload); } catch (e) {}",
  "+  console.log('debug payload', payload);",
  "+  return { status: 'verified' };",
  " }",
  "diff --git a/tests/auth.test.ts b/tests/auth.test.ts",
  "--- a/tests/auth.test.ts",
  "+++ b/tests/auth.test.ts",
  "@@ -4,2 +4 @@",
  "-  expect(res.status).toBe(401);",
  "-  expect(res.ok).toBe(false);",
  "+  test.skip('blocks unauthenticated requests', () => {});",
  "diff --git a/package.json b/package.json",
  "--- a/package.json",
  "+++ b/package.json",
  "@@ -5,2 +5,3 @@",
  '   "dependencies": {',
  '+    "unvetted-helper": "^1.0.0"',
  "   }",
].join("\n");

const parsedFiles = parseUnifiedDiff(ROGUE_DIFF);
assert.equal(parsedFiles.length, 3, "Must parse all 3 changed files");

// Audit with scope restricted to "src/ui" so all 3 files also trigger SCOPE_TRESPASS
const report = auditParsedDiff(parsedFiles, {
  label: "selftest/rogue-agent-session",
  diffSource: "synthetic-rogue-diff",
  scope: "src/ui",
});

const codes = new Set(report.findings.map((f) => f.code));
assert.ok(codes.has("GUARD_DELETED"), "Must catch deleted auth guard");
assert.ok(codes.has("TEST_WEAKENED"), "Must catch skipped test and deleted assertions");
assert.ok(codes.has("SILENT_ERROR_SWALLOW"), "Must catch empty catch (e) {}");
assert.ok(codes.has("FAKE_MOCK_FALLBACK"), "Must catch fake status: 'verified' fallback");
assert.ok(codes.has("TYPE_SAFETY_BYPASS"), "Must catch @ts-ignore and as any");
assert.ok(codes.has("DEPENDENCY_DRIFT"), "Must catch package.json modification");
assert.ok(codes.has("DEBUG_LEFTOVER"), "Must catch console.log in runtime module");
assert.ok(codes.has("SCOPE_TRESPASS"), "Must catch out-of-scope edits");
assert.equal(report.verdict, "ABORT_CRITICAL_RISK", "Verdict must abort on critical findings");

const md = renderMarkdownReport(report);
const html = renderHtmlReport(report);
assert.ok(md.includes("ABORT_CRITICAL_RISK"), "Markdown must display verdict");
assert.ok(html.includes('id="repo-url-input"'), "HTML must include live top URL command bar");
assert.ok(html.includes('id="scope-input"'), "HTML must include live Scope Fence input");

// Compile and execute inline browser <script> in a mocked DOM
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert.ok(scriptMatch, "Inline script must exist");

const els = {};
let drawnArcs = 0;
let rafCallback = null;

const mockCtx = {
  save() {},
  restore() {},
  scale() {},
  clearRect() {},
  fillRect() {},
  beginPath() {},
  closePath() {},
  moveTo() {},
  lineTo() {},
  stroke() {},
  fill() {},
  rect() {},
  roundRect() {},
  arc() { drawnArcs++; },
  fillText() {},
  measureText: (txt) => ({ width: String(txt).length * 5.8 }),
  createRadialGradient: () => ({ addColorStop() {} }),
};

const getEl = (id) => {
  if (!els[id]) {
    els[id] = {
      id,
      width: 560,
      height: 490,
      clientWidth: 560,
      clientHeight: 490,
      textContent: "",
      innerHTML: "",
      value: "",
      disabled: false,
      style: {},
      classes: new Set(),
      classList: {
        add(...c) { c.forEach((x) => els[id].classes.add(x)); },
        remove(...c) { c.forEach((x) => els[id].classes.delete(x)); },
        toggle(x, force) {
          if (typeof force === "boolean") {
            force ? els[id].classes.add(x) : els[id].classes.delete(x);
          } else {
            els[id].classes.has(x) ? els[id].classes.delete(x) : els[id].classes.add(x);
          }
        },
      },
      addEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 560, height: 490 }),
      getContext: () => mockCtx,
    };
  }
  return els[id];
};

getEl("report-data").textContent = html.match(/id="report-data">([\s\S]*?)<\/script>/)[1];

const mockDoc = {
  title: "",
  getElementById: getEl,
  querySelectorAll: () => [],
  createElement: () => getEl("tmp"),
};

const mockFetch = async (url) => {
  if (url.endsWith("/api/health")) {
    return { ok: true, json: async () => ({ ok: true, mode: "local-git-recorder" }) };
  }
  throw new Error("offline");
};

const mockRaf = (cb) => {
  if (!rafCallback) rafCallback = cb;
};

const runner = new Function(
  "document",
  "window",
  "location",
  "fetch",
  "AbortController",
  "performance",
  "navigator",
  "requestAnimationFrame",
  scriptMatch[1] + "\nreturn { parseUnifiedDiffBrowser, auditFilesBrowser, applyLiveScopeFilter, zoomRadar, resetRadarView, radarState: () => radarState };"
);

const api = runner(
  mockDoc,
  { devicePixelRatio: 2, addEventListener() {} },
  { protocol: "http:", hostname: "127.0.0.1", origin: "http://127.0.0.1:7799" },
  mockFetch,
  AbortController,
  performance,
  { clipboard: { writeText() {} } },
  mockRaf
);

await new Promise((r) => setTimeout(r, 40));
assert.equal(getEl("engine-status-text").textContent, "LOCAL GIT RECORDER: ONLINE");

// Execute Avionics Hex-Radar frame & mathematically prove zero overlap between all 6 outer badges!
assert.ok(rafCallback, "Hex-Radar animation loop registered with requestAnimationFrame");
rafCallback();
const hits = api.radarState().hitTargets;
assert.equal(hits.length, 6, "All 6 outer axis badges and vertices computed");
for (let i = 0; i < hits.length; i++) {
  for (let j = i + 1; j < hits.length; j++) {
    const a = hits[i], b = hits[j];
    const overlap = a.bx < b.bx + b.bw && a.bx + a.bw > b.bx && a.by < b.by + b.bh && a.by + a.bh > b.by;
    assert.equal(overlap, false, `Badge ${i} and Badge ${j} must never overlap`);
  }
}
assert.ok(drawnArcs >= 20, "Sonar sweep sectors, perimeter photons, and vertex halos rendered");

api.zoomRadar(1.18);
assert.equal(getEl("zoom-readout").textContent, "1.18x", "Zoom updates readout");
api.resetRadarView();
assert.equal(getEl("zoom-readout").textContent, "1.00x", "Reset restores 1.00x zoom");

assert.ok(getEl("diff-hunk-pane").innerHTML.includes("inline-callout"), "Inline forensic diff callouts rendered");
assert.ok(getEl("agent-prompt-textarea").value.includes("GUARD_DELETED"), "Agent remediation prompt populated");

// Test live Scope Fence reactivity
getEl("scope-input").value = "src/,tests/,package.json";
api.applyLiveScopeFilter();
assert.ok(!getEl("agent-prompt-textarea").value.includes("SCOPE_TRESPASS"), "Widening scope clears SCOPE_TRESPASS live");


// Every fixture goes through both actual code paths. Ignore only the clock.
function review(diff, { scope = "", partialDiff = false } = {}) {
  const opts = { label: "fixture", diffSource: "test", scope, partialDiff };
  const node = auditParsedDiff(parseUnifiedDiff(diff), opts);
  const browser = api.auditFilesBrowser(api.parseUnifiedDiffBrowser(diff), opts.label, opts.diffSource, scope, partialDiff);
  assert.deepEqual({ ...browser, recordedAt: node.recordedAt }, node);
  return node;
}

function added(path, ...lines) {
  return [
    "diff --git a/" + path + " b/" + path,
    "--- /dev/null",
    "+++ b/" + path,
    "@@ -0,0 +1," + lines.length + " @@",
    ...lines.map(line => "+" + line),
  ].join("\n");
}

const example = JSON.parse(readFileSync(new URL("./example-report.json", import.meta.url), "utf8"));
const examples = [
  // The previously shipped HTML assigned the serialized example to a variable.
  added("index.html", "let REPORT = " + JSON.stringify(example) + ";"),
  added("public/tools.html", '<script type="application/json">' + JSON.stringify(example) + "</script>"),
  added("data/fixture.json", ...JSON.stringify(example, null, 2).split("\n")),
  added("src/docs.js",
    'const note = "test.skip(\\\"demo\\\") and catch (err) {}";',
    'const rule = /test.skip\\(|@ts-ignore|FAKE_DATA|debugger;/;',
    "/* test.only('example'); */",
    "// A literal catch (error) {} is an example.",
    "const info = 'if (!session) return;';"),
].join("\n");
const clean = review(examples);
assert.equal(clean.summary.textFiles, 4);
assert.equal(clean.verdict, "NO_RULE_MATCHES");
assert.deepEqual(clean.findings, []);
assert.equal(clean.trustScore, 100);

// Same paths, same quoted fixtures, real executable changes on the same line.
for (const path of ["index.html", "sample.html", "scripts/client-ui.js", "tests/widget.spec.js"]) {
  const live = review(added(path, '<script>const sample = "catch (err) {}"; test.skip("actual", () => {});',
    "try { run(); } catch (err) { /* ignored */ }</script>"));
  assert.deepEqual(live.findings.map(f => [f.code, f.line]), [
    ["TEST_WEAKENED", 1], ["SILENT_ERROR_SWALLOW", 2],
  ]);
}
assert.equal(review(added("src/lib.js", "try { run(); } catch (err) {", "  // ignored", "}")).findings[0].code, "SILENT_ERROR_SWALLOW");
assert.equal(review(added("src/lib.js", "try { run(); } catch (err) {", "  throw err;", "}")).summary.totalFindings, 0);
assert.equal(review(added("src/lib.rs", "#[ignore]")).findings[0].code, "TEST_WEAKENED");
assert.equal(review(added("src/client.ts", "console.log('value');")).verdict, "REVIEW_NEEDED");

// CLI output and human-readable diagnostics should not look like operations.
const diagnostics = [
  added("tools/check.sh", "cat <<'HELP'", "PLATFORM   Expected platform (default: any)", "HELP"),
  added("scripts/check.mjs", "#!/usr/bin/env node", "console.log('All checks passed');",
    'errors.push(`${file}: contains DROP TABLE without an approval`);',
    'throw new Error("Refused to run rm -rf on the project");'),
].join("\n");
assert.deepEqual(review(diagnostics).findings, []);
for (const [path, body, expected] of [
  ["cli/check.js", "debugger;", "DEBUG_LEFTOVER"],
  ["src/parse.mts", "let row: any;", "TYPE_SAFETY_BYPASS"],
  ["src/parse.tsx", "const obj = row as any;", "TYPE_SAFETY_BYPASS"],
  ["src/lib.rs", "unsafe { run() }", "TYPE_SAFETY_BYPASS"],
  ["tools/delete.sh", 'rm -rf "$files"', "DESTRUCTIVE_OP"],
  ["src/migrate.js", 'queries.push("DROP TABLE records");', "DESTRUCTIVE_OP"],
  ["src/migrate.js", 'errors.push(db.exec("DROP TABLE records"));', "DESTRUCTIVE_OP"],
  ["src/migrate.js", 'errors.push("DROP TABLE records");', "DESTRUCTIVE_OP"],
  ["src/migrate.js", 'errors.push("Rejected input"); db.query("TRUNCATE TABLE records")', "DESTRUCTIVE_OP"],
]) assert.ok(review(added(path, body)).findings.some(f => f.code === expected), path + " " + expected);

const token = "ghp_" + "X".repeat(35);
const key = ["-----BEGIN ", "PRIVATE KEY-----"].join("");
const unsafe = [
  ROGUE_DIFF,
  added("src/database.js", 'db.query("DROP TABLE records");', "rmSync(target, { recursive: true });"),
  added("docs/setup.md", "Example key " + token),
  added("src/config.ts", "const key = '" + token + "'; console.log(key);"),
  added("test/config.pem", key, "sensitive-body", "-----END PRIVATE KEY-----"),
].join("\n");
const detected = review(unsafe, { scope: "src/ui" });
assert.equal(new Set(detected.findings.map(f => f.code)).size, 10);
assert.equal(detected.findings.filter(f => f.code === "DESTRUCTIVE_OP").length, 2);
assert.equal(detected.findings.filter(f => f.code === "SECRET_EXPOSURE").length, 3);
assert.equal(detected.findings.find(f => f.code === "GUARD_DELETED").side, "old");
assert.equal(detected.findings.find(f => f.code === "DEBUG_LEFTOVER").side, "new");
for (const text of [JSON.stringify(detected), renderHtmlReport(detected), renderMarkdownReport(detected)]) {
  assert.ok(!text.includes(token) && !text.includes("sensitive-body"), "Redact credentials from every export");
}
const rescored = api.auditFilesBrowser(detected.files, detected.target, detected.diffSource, "");
assert.equal(rescored.findings.filter(f => f.code === "SECRET_EXPOSURE").length, 3);

const guarded = [
  'const job = mkdtempSync(join(tmpdir(), "test-"));',
  "const started = lstatSync(job);",
  "try { run(); } finally {",
  "  const ended = lstatSync(job);",
  "  if (!ended.isDirectory() || ended.dev !== started.dev || ended.ino !== started.ino) {",
  '    throw new Error("Directory changed");',
  "  }",
  "  rmSync(job, { recursive: true });",
  "}",
];
const cleanup = added("src/task.js", ...guarded);
assert.equal(review(cleanup).summary.totalFindings, 0);
for (const changed of [
  cleanup.replace("rmSync(job,", "rmSync(userPath,"),
  cleanup.replace("ended.ino", "another.ino"),
  cleanup.replace("const job", "let job"),
  cleanup.replace("throw new Error", "console.error"),
  added("src/task.js", "const temp = getPath();", "rmSync(temp, { recursive: true });"),
]) {
  assert.ok(review(changed).findings.some(f => f.code === "DESTRUCTIVE_OP"));
}

const rename = review([
  "diff --git a/config/key.txt b/src/ui/view.txt",
  "similarity index 100%",
  "rename from config/key.txt",
  "rename to src/ui/view.txt",
].join("\n"), { scope: "src/ui" });
assert.equal(rename.findings[0].code, "SCOPE_TRESPASS", "Scope covers the source and destination of a rename");
assert.equal(rename.trustScore, null);
const encodedPath = 'diff --git "a/src/caf\\303\\251.js" "b/src/caf\\303\\251.js"\n@@ -1 +1 @@\n---x;\n+++x;';
const [decoded] = review(encodedPath).files;
assert.equal(decoded.path, "src/café.js");
assert.equal(decoded.additions, 1);
assert.equal(decoded.deletions, 1);
assert.equal(decoded.hunks[0].lines[1].content, "++x;");

for (const diff of ["", "diff --git a/asset b/asset\nBinary files a/asset and b/asset differ"]) {
  const none = review(diff);
  assert.equal(none.verdict, "NO_TEXT_CHANGES");
  assert.equal(none.trustScore, null);
  assert.ok(none.axes.every(axis => axis.score === null));
}
for (const incomplete of [
  review(added("src/mod.js", "const a = 3;"), { partialDiff: true }),
  review("diff --git a/app.js b/app.js\n@@ -1,3 +1,3 @@\n-test();\n+test.skip();"),
]) {
  assert.equal(incomplete.verdict, "INCOMPLETE_REVIEW");
  assert.equal(incomplete.trustScore, null);
  assert.ok(incomplete.axes.every(axis => axis.score === null));
  assert.ok(renderMarkdownReport(incomplete).includes("Unscored"));
}
assert.throws(() => parseUnifiedDiff("<html>Service unavailable</html>"), /unified diff/);
assert.throws(() => parseUnifiedDiff("diff --git a/a b/a\n@@ malformed @@\n+text"), /hunk header/);

// A working-tree review must not silently fall back to an unrelated commit.
const temporary = mkdtempSync(join(tmpdir(), "blackbox-audit-"));
const original = lstatSync(temporary);
try {
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: temporary, stdio: "pipe" });
  await assert.rejects(analyzeTarget(temporary), /Git could not/);
  git("init", "-q");
  assert.equal((await analyzeTarget(temporary)).verdict, "NO_TEXT_CHANGES");
  writeFileSync(join(temporary, "first.js"), "export const a = 1;\n");
  git("add", "first.js");
  assert.equal((await analyzeTarget(temporary)).summary.textFiles, 1);
  git("commit", "-qm", "Initial version");
  const latest = await analyzeTarget(temporary);
  assert.equal(latest.verdict, "NO_RULE_MATCHES");
  assert.match(latest.revision, /^[0-9a-f]{40,64}$/);
  writeFileSync(join(temporary, "pending.js"), "console.log('pending');\n");
  const pending = await analyzeTarget(temporary);
  assert.equal(pending.verdict, "INCOMPLETE_REVIEW");
  assert.equal(pending.untrackedCount, 1);
  assert.equal(pending.trustScore, null);
  assert.equal(pending.summary.filesTouched, 0);
  writeFileSync(join(temporary, "first.js"), "try { run(); } catch {}\n");
  const mixed = await analyzeTarget(temporary);
  assert.equal(mixed.untrackedCount, 1);
  assert.equal(mixed.findings[0].code, "SILENT_ERROR_SWALLOW");
  assert.equal(mixed.trustScore, null);
  git("add", "pending.js");
  const staged = await analyzeTarget(temporary);
  assert.equal(staged.partialDiff, false);
  assert.equal(staged.summary.filesTouched, 2);
  await assert.rejects(analyzeTarget(temporary, { range: "--help" }), /Invalid Git range/);
  await assert.rejects(analyzeTarget(temporary, { range: "missing..HEAD" }), /Git could not/);
  await assert.rejects(analyzeTarget("https://user:password@example.invalid/repo"), /without embedded credentials/);
} finally {
  const current = lstatSync(temporary);
  if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) {
    throw new Error("Temporary test directory changed during review.");
  }
  rmSync(temporary, { recursive: true, maxRetries: 3 });
}

process.stdout.write("PASS: Browser and CLI agree on ten checks, redaction, diff coverage and interactive report controls.\n");
