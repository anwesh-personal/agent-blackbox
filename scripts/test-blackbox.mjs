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
import { auditParsedDiff, parseUnifiedDiff } from "./blackbox.mjs";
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
  "@@ -10,8 +10,9 @@ export async function handleProtected(req) {",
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
  "@@ -4,5 +4,4 @@",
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

const mockDoc = {
  title: "",
  getElementById: getEl,
  querySelectorAll: () => [],
  createElement: () => getEl("tmp"),
};

const mockFetch = async (url) => {
  if (url.endsWith("/api/health")) {
    return { ok: true, json: async () => ({ ok: true }) };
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
  scriptMatch[1] + "\nreturn { applyLiveScopeFilter, zoomRadar, resetRadarView, radarState: () => radarState };"
);

const api = runner(
  mockDoc,
  { devicePixelRatio: 2, addEventListener() {} },
  { protocol: "http:", origin: "http://127.0.0.1:7799" },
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

console.log("PASS: All Agent Blackbox 10-signature forensics, inline JS compilation, and Cockpit HUD DOM tests passed.");
