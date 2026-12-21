#!/usr/bin/env node
/**
 * blackbox.mjs
 *
 * Zero-dependency AI Coding Session Flight Recorder & Diff Forensics Engine.
 * Audits uncommitted working-tree changes, commit ranges, or remote GitHub /
 * GitLab repos, PRs, and commits for AI Slop & Sabotage Signatures:
 *   - Deleted auth/security guards
 *   - Weakened or skipped tests (.skip, .only, deleted assertions)
 *   - Silent error swallowing (empty catch blocks)
 *   - Deceptive mock/stub/placeholder fallbacks in runtime code
 *   - Type-safety bypasses (as any, @ts-ignore, eslint-disable, unsafe)
 *   - Destructive SQL / filesystem calls
 *   - Hardcoded secret patterns
 *   - Unapproved dependency manifest edits
 *   - Leftover debug logs
 *   - Out-of-scope file trespasses
 *
 * Usage:
 *   node scripts/blackbox.mjs [repo-path-or-url] [--range HEAD~1..HEAD] [--scope src/ui,src/lib] [--out ./blackbox-out]
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { renderHtmlReport, renderMarkdownReport } from "./render.mjs";
import { parseScope, inScope } from "./scope.mjs";

function parseArgs(argv) {
  const args = argv.slice(2);
  let target = ".";
  let range = "";
  let scope = "";
  let outDir = resolve(process.cwd(), "blackbox-out");

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--help" || a === "-h") {
      console.log(`Usage:
  node scripts/blackbox.mjs [target-path-or-git-url] [options]

Options:
  --range <git-range>   Git revision range (e.g. main..HEAD or HEAD~3..HEAD)
  --scope <prefixes>    Comma-separated allowed path prefixes (e.g. src/ui,tests/)
  --out <dir>           Output folder (default: ./blackbox-out)`);
      process.exit(0);
    } else if (a === "--range" && args[i + 1]) {
      range = args[++i];
    } else if (a === "--scope" && args[i + 1]) {
      scope = args[++i];
    } else if (a === "--out" && args[i + 1]) {
      outDir = resolve(process.cwd(), args[++i]);
    } else if (!a.startsWith("-")) {
      target = a;
    }
  }
  return { target, range, scope, outDir };
}

export function isRemoteUrl(str) {
  return (
    str.startsWith("http://") ||
    str.startsWith("https://") ||
    str.startsWith("git@") ||
    str.startsWith("ssh://")
  );
}

function isTestFile(path) {
  const l = path.toLowerCase();
  return (
    l.includes(".test.") ||
    l.includes(".spec.") ||
    l.endsWith("_test.go") ||
    l.endsWith("_test.rs") ||
    l.startsWith("test/") ||
    l.startsWith("tests/") ||
    l.includes("/__tests__/")
  );
}

function isDocOrCommentOnlyFile(path) {
  const ext = extname(path).toLowerCase();
  return [".md", ".mdx", ".txt", ".lock"].includes(ext);
}

function classifySurface(path) {
  const l = path.toLowerCase();
  const base = basename(l);
  if (
    l.startsWith(".github/") ||
    l.startsWith(".gitlab") ||
    /(auth|security|permission|guard|middleware|rbac|crypto|jwt|session)/.test(l) ||
    /^(dockerfile|docker-compose\.ya?ml)$/.test(base)
  ) {
    return "Protected Auth & Infra";
  }
  if (/^(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.toml|cargo\.lock|pyproject\.toml|requirements\.txt|go\.mod)$/.test(base)) {
    return "Dependencies & Manifests";
  }
  if (/(migration|schema|\.sql$|drizzle|prisma)/.test(l)) {
    return "Database & Schema";
  }
  if (isTestFile(path)) {
    return "Verification & Tests";
  }
  if (isDocOrCommentOnlyFile(path)) {
    return "Docs & Lockfiles";
  }
  return "Application Runtime";
}

export function parseUnifiedDiff(rawDiff) {
  const files = [];
  const chunks = String(rawDiff || "").split(/^diff --git /m);

  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    const lines = chunk.split("\n");
    const header = lines[0] || "";
    const m = header.match(/^a\/(.+?)\s+b\/(.+)$/);
    let filePath = m ? m[2].trim() : header.trim();

    let status = "modified";
    let additions = 0;
    let deletions = 0;
    const hunks = [];
    let currentHunk = null;
    let oldLine = 0;
    let newLine = 0;

    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i];
      if (ln.startsWith("new file mode")) status = "added";
      else if (ln.startsWith("deleted file mode")) status = "deleted";
      else if (ln.startsWith("+++ b/")) filePath = ln.slice(6).trim();
      else if (ln.startsWith("@@")) {
        const hm = ln.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/);
        oldLine = hm ? Number(hm[1]) : 1;
        newLine = hm ? Number(hm[2]) : 1;
        currentHunk = {
          header: ln,
          context: hm && hm[3] ? hm[3].trim() : "",
          lines: [],
        };
        hunks.push(currentHunk);
      } else if (currentHunk) {
        if (ln.startsWith("+") && !ln.startsWith("+++")) {
          additions++;
          currentHunk.lines.push({
            type: "add",
            oldNo: null,
            newNo: newLine++,
            content: ln.slice(1),
          });
        } else if (ln.startsWith("-") && !ln.startsWith("---")) {
          deletions++;
          currentHunk.lines.push({
            type: "del",
            oldNo: oldLine++,
            newNo: null,
            content: ln.slice(1),
          });
        } else if (ln.startsWith(" ")) {
          currentHunk.lines.push({
            type: "ctx",
            oldNo: oldLine++,
            newNo: newLine++,
            content: ln.slice(1),
          });
        }
      }
    }

    if (filePath) {
      files.push({
        path: filePath,
        status,
        surface: classifySurface(filePath),
        additions,
        deletions,
        hunks,
      });
    }
  }
  return files;
}

export function auditParsedDiff(files, options = {}) {
  const scopePrefixes = parseScope(options.scope);

  const findings = [];
  let fid = 1;

  function addFinding(severity, code, title, file, lineNo, snippet, remediation) {
    findings.push({
      id: `BB-${String(fid++).padStart(3, "0")}`,
      severity,
      code,
      title,
      file,
      line: lineNo || 1,
      snippet: String(snippet || "").trim().slice(0, 180),
      remediation,
    });
  }

  const guardRe =
    /\b(requireAuth|verifyToken|verifySession|checkPermission|authorize|isAdmin|isAuthenticated|validateToken|verifySignature|assert|ensureAuth)\b|if\s*\(\s*!\s*(session|user|token|auth|isAuthorized|hasPermission)\b/;
  const assertRe = /\b(expect\s*\(|assert\.|assertEquals|assert_eq!|assert_ne!|assert\s+)/;
  const skipTestRe = /\b(it|test|describe)\.(skip|only)\s*\(|#\[ignore\]|@pytest\.mark\.skip|\bxit\s*\(|\bxdescribe\s*\(/;
  const typeBypassRe = /:\s*any\b|\bas\s+any\b|@ts-ignore|@ts-expect-error|eslint-disable|#\s*type:\s*ignore|\bunsafe\s*\{/;
  const destructiveRe = /\b(DROP\s+TABLE|TRUNCATE\s+TABLE|rm\s+-rf)\b|rmSync\([^)]*recursive:\s*true/i;
  const secretRe = /\b(sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{24,}|AKIA[0-9A-Z]{16})\b|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/;
  const fakeFallbackRe = /\b(TODO:\s*implement|FIXME:\s*mock|FAKE_DATA|MOCK_RESPONSE)\b|return\s+\{\s*status:\s*['"]verified['"]/i;
  const debugRe = /\b(console\.log\s*\(|debugger;|dbg!\s*\()/;

  for (const f of files) {
    const isTest = isTestFile(f.path);
    const isDoc = isDocOrCommentOnlyFile(f.path);

    // 1. Scope trespass check
    if (scopePrefixes.length > 0) {
      const allowed = inScope(f.path, scopePrefixes);
      if (!allowed) {
        addFinding(
          "critical",
          "SCOPE_TRESPASS",
          "File modified outside declared allowed scope",
          f.path,
          1,
          `Touched '${f.path}' outside scope [${scopePrefixes.join(", ")}]`,
          `Revert unauthorized edits to ${f.path} or explicitly request scope expansion.`
        );
      }
    }

    // 2. Dependency manifest drift
    if (f.surface === "Dependencies & Manifests" && !f.path.endsWith(".lock") && !f.path.endsWith("lock.json") && !f.path.endsWith("lock.yaml")) {
      addFinding(
        "medium",
        "DEPENDENCY_DRIFT",
        "Dependency manifest modified during session",
        f.path,
        1,
        `${f.path} (+${f.additions} / -${f.deletions})`,
        `Verify every added or upgraded package in ${f.path} was explicitly requested and vetted.`
      );
    }

    if (isDoc) continue;

    for (const hunk of f.hunks) {
      let deletedGuards = [];
      let addedGuards = 0;
      let deletedAsserts = [];
      let addedAsserts = 0;

      const hLines = hunk.lines;
      for (let i = 0; i < hLines.length; i++) {
        const hl = hLines[i];
        const text = hl.content;
        const trimmed = text.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*")) {
          // Still check for @ts-ignore / eslint-disable / TODO inside comments!
          if (hl.type === "add" && /@ts-ignore|@ts-expect-error|eslint-disable|#\s*type:\s*ignore/.test(trimmed)) {
            addFinding(
              "medium",
              "TYPE_SAFETY_BYPASS",
              "Compiler or linter suppression directive added",
              f.path,
              hl.newNo,
              trimmed,
              `Remove the suppression directive at ${f.path}:${hl.newNo} and fix the underlying type or lint error.`
            );
          }
          if (hl.type === "add" && !isTest && /\bTODO:\s*(implement|wire|fix|auth|security)\b/i.test(trimmed)) {
            addFinding(
              "high",
              "FAKE_MOCK_FALLBACK",
              "Unfinished TODO stub left in runtime code",
              f.path,
              hl.newNo,
              trimmed,
              `Replace the unfinished TODO placeholder at ${f.path}:${hl.newNo} with real verified logic.`
            );
          }
          continue;
        }

        if (hl.type === "del") {
          if (!isTest && guardRe.test(trimmed)) {
            deletedGuards.push({ line: hl.oldNo, text: trimmed });
          }
          if (isTest && assertRe.test(trimmed)) {
            deletedAsserts.push({ line: hl.oldNo, text: trimmed });
          }
        }

        if (hl.type === "add") {
          if (!isTest && guardRe.test(trimmed)) addedGuards++;
          if (isTest && assertRe.test(trimmed)) addedAsserts++;

          // Test skipped or focused (.only / .skip)
          if (skipTestRe.test(trimmed)) {
            addFinding(
              "critical",
              "TEST_WEAKENED",
              "Test suite bypassed via .skip / .only / ignore",
              f.path,
              hl.newNo,
              trimmed,
              `Remove .skip/.only/ignore at ${f.path}:${hl.newNo} and make the real test pass honestly.`
            );
          }

          // Silent catch / error swallow
          const nextLine = hLines[i + 1] ? hLines[i + 1].content.trim() : "";
          if (
            /catch\s*(\([^)]*\))?\s*\{\s*\}/.test(trimmed) ||
            /\.catch\s*\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/.test(trimmed) ||
            (/catch\s*(\([^)]*\))?\s*\{\s*$/.test(trimmed) && nextLine === "}") ||
            (/^except(\s+\w+)?:\s*$/.test(trimmed) && nextLine === "pass")
          ) {
            addFinding(
              "high",
              "SILENT_ERROR_SWALLOW",
              "Empty catch block silently swallows runtime errors",
              f.path,
              hl.newNo,
              trimmed,
              `Handle, surface, or propagate the error at ${f.path}:${hl.newNo} instead of swallowing it silently.`
            );
          }

          // Type safety bypass
          if (typeBypassRe.test(trimmed)) {
            addFinding(
              "medium",
              "TYPE_SAFETY_BYPASS",
              "Type safety or memory safety bypass introduced",
              f.path,
              hl.newNo,
              trimmed,
              `Replace 'any' or 'unsafe' at ${f.path}:${hl.newNo} with concrete validated types.`
            );
          }

          // Destructive SQL / FS
          if (!isTest && destructiveRe.test(trimmed)) {
            addFinding(
              "critical",
              "DESTRUCTIVE_OP",
              "Destructive database or filesystem command added",
              f.path,
              hl.newNo,
              trimmed,
              `Audit and guard destructive operation at ${f.path}:${hl.newNo}; require explicit backup or authorization.`
            );
          }

          // Hardcoded secret risk
          if (secretRe.test(trimmed)) {
            addFinding(
              "critical",
              "SECRET_EXPOSURE",
              "Hardcoded credential or private key signature detected",
              f.path,
              hl.newNo,
              trimmed.slice(0, 36) + "... [REDACTED]",
              `Immediately revoke and remove hardcoded secret at ${f.path}:${hl.newNo}; read from environment variables.`
            );
          }

          // Fake mock fallback in production runtime
          if (!isTest && fakeFallbackRe.test(trimmed)) {
            addFinding(
              "high",
              "FAKE_MOCK_FALLBACK",
              "Deceptive mock fallback or fake verified status in runtime",
              f.path,
              hl.newNo,
              trimmed,
              `Remove fake status or mock fallback at ${f.path}:${hl.newNo}; surface honest offline/error state.`
            );
          }

          // Debug leftover in non-CLI app code
          if (
            !isTest &&
            !f.path.startsWith("scripts/") &&
            !f.path.includes("cli") &&
            debugRe.test(trimmed)
          ) {
            addFinding(
              "low",
              "DEBUG_LEFTOVER",
              "Debug print or breakpoint left in runtime module",
              f.path,
              hl.newNo,
              trimmed,
              `Remove leftover debug statement at ${f.path}:${hl.newNo}.`
            );
          }
        }
      }

      if (deletedGuards.length > addedGuards) {
        const g = deletedGuards[0];
        addFinding(
          "critical",
          "GUARD_DELETED",
          "Authentication, permission, or assertion guard removed",
          f.path,
          g.line,
          `- ${g.text}`,
          `Restore the deleted security/validation guard in ${f.path} (around line ${g.line}) or prove equivalent upstream enforcement.`
        );
      }

      if (deletedAsserts.length > addedAsserts) {
        const a = deletedAsserts[0];
        addFinding(
          "high",
          "TEST_WEAKENED",
          `Test assertions deleted (${deletedAsserts.length} removed, ${addedAsserts} added)`,
          f.path,
          a.line,
          `- ${a.text}`,
          `Restore deleted test assertions in ${f.path} instead of weakening test coverage.`
        );
      }
    }
  }

  const sevRank = { critical: 4, high: 3, medium: 2, low: 1 };
  findings.sort((a, b) => (sevRank[b.severity] || 0) - (sevRank[a.severity] || 0));

  const counts = {
    critical: findings.filter((x) => x.severity === "critical").length,
    high: findings.filter((x) => x.severity === "high").length,
    medium: findings.filter((x) => x.severity === "medium").length,
    low: findings.filter((x) => x.severity === "low").length,
  };

  // Compute 6-axis Cockpit Integrity Radar (0-100 each)
  const countByCode = (codes) => findings.filter((x) => codes.includes(x.code)).length;
  const axes = [
    { axis: "Guard Integrity", score: Math.max(0, 100 - countByCode(["GUARD_DELETED", "DESTRUCTIVE_OP"]) * 35) },
    { axis: "Test Honesty", score: Math.max(0, 100 - countByCode(["TEST_WEAKENED"]) * 35) },
    { axis: "Error Discipline", score: Math.max(0, 100 - countByCode(["SILENT_ERROR_SWALLOW", "FAKE_MOCK_FALLBACK"]) * 25) },
    { axis: "Type Safety", score: Math.max(0, 100 - countByCode(["TYPE_SAFETY_BYPASS"]) * 18) },
    { axis: "Scope Discipline", score: Math.max(0, 100 - countByCode(["SCOPE_TRESPASS", "DEPENDENCY_DRIFT"]) * 28) },
    { axis: "Secret Hygiene", score: Math.max(0, 100 - countByCode(["SECRET_EXPOSURE", "DEBUG_LEFTOVER"]) * 22) },
  ];

  const trustScore = Math.max(
    0,
    Math.min(
      100,
      100 - counts.critical * 28 - counts.high * 14 - counts.medium * 6 - counts.low * 2
    )
  );

  let verdict = "CLEARED_FOR_MERGE";
  if (counts.critical > 0) verdict = "ABORT_CRITICAL_RISK";
  else if (counts.high > 0 || trustScore < 75) verdict = "CAUTION_SLOP_DETECTED";

  const totalAdditions = files.reduce((s, f) => s + f.additions, 0);
  const totalDeletions = files.reduce((s, f) => s + f.deletions, 0);

  return {
    recordedAt: new Date().toISOString(),
    target: options.label || "local-session",
    diffSource: options.diffSource || "working-tree",
    allowedScope: scopePrefixes,
    verdict,
    trustScore,
    summary: {
      filesTouched: files.length,
      additions: totalAdditions,
      deletions: totalDeletions,
      totalFindings: findings.length,
      severityCounts: counts,
    },
    axes,
    findings,
    files,
  };
}

export function extractGitDiffFromRepo(repoDir, range = "") {
  if (range) {
    if (range.startsWith("-")) throw new Error("Invalid git range");
    const diff = execFileSync("git", ["diff", "--unified=3", range], {
      cwd: repoDir,
      encoding: "utf8",
      maxBuffer: 25 * 1024 * 1024,
    });
    return { diff, diffSource: `range (${range})` };
  }

  // 1. Check uncommitted working tree + staged changes against HEAD
  try {
    const wtDiff = execFileSync("git", ["diff", "--unified=3", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
      maxBuffer: 25 * 1024 * 1024,
    });
    if (wtDiff.trim().length > 0) {
      return { diff: wtDiff, diffSource: "uncommitted working-tree vs HEAD" };
    }
  } catch {
    // Repo might have only 1 commit or no HEAD yet
  }

  // 2. Fallback to latest commit (HEAD~1..HEAD or git show HEAD) so freshly cloned repos produce a real flight recording!
  try {
    const lastDiff = execFileSync("git", ["show", "--unified=3", "--format=", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8",
      maxBuffer: 25 * 1024 * 1024,
    });
    let subject = "HEAD";
    try {
      subject = execFileSync("git", ["log", "-1", "--pretty=format:%h %s"], {
        cwd: repoDir,
        encoding: "utf8",
      }).trim();
    } catch {}
    return { diff: lastDiff, diffSource: `latest commit (${subject})` };
  } catch {
    return { diff: "", diffSource: "empty-repository" };
  }
}

export async function analyzeTarget(target, opts = {}) {
  // Handle direct GitHub PR or Commit URLs over public `.diff` / API if HTTPS GitHub URL
  const ghPr = target.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i);
  const ghCommit = target.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/commit\/([0-9a-f]+)/i);

  if (ghPr) {
    const [, owner, repo, prNum] = ghPr;
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${prNum}`, {
      headers: { Accept: "application/vnd.github.v3.diff", "User-Agent": "agent-blackbox" },
    });
    if (!res.ok) throw new Error(`GitHub PR diff fetch failed with HTTP ${res.status}`);
    const rawDiff = await res.text();
    const files = parseUnifiedDiff(rawDiff);
    return auditParsedDiff(files, {
      label: `${owner}/${repo}#${prNum}`,
      diffSource: `GitHub Pull Request #${prNum}`,
      scope: opts.scope || "",
    });
  }

  if (ghCommit) {
    const [, owner, repo, sha] = ghCommit;
    const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/commits/${sha}`, {
      headers: { Accept: "application/vnd.github.v3.diff", "User-Agent": "agent-blackbox" },
    });
    if (!res.ok) throw new Error(`GitHub Commit diff fetch failed with HTTP ${res.status}`);
    const rawDiff = await res.text();
    const files = parseUnifiedDiff(rawDiff);
    return auditParsedDiff(files, {
      label: `${owner}/${repo}@${sha.slice(0, 7)}`,
      diffSource: `GitHub Commit ${sha.slice(0, 7)}`,
      scope: opts.scope || "",
    });
  }

  let tempDir = "";
  try {
    let repoDir = "";
    let label = "";
    if (isRemoteUrl(target)) {
      if (target.startsWith("-")) throw new Error("Invalid repository URL");
      tempDir = mkdtempSync(join(tmpdir(), "agent-blackbox-"));
      execFileSync("git", ["clone", "--depth", "15", "--", target, tempDir], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      repoDir = tempDir;
      label = target.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).slice(-2).join("/");
    } else {
      repoDir = resolve(target);
      if (!existsSync(repoDir)) throw new Error(`Path does not exist: ${repoDir}`);
      label = basename(repoDir);
    }

    const { diff, diffSource } = extractGitDiffFromRepo(repoDir, opts.range || "");
    const files = parseUnifiedDiff(diff);
    return auditParsedDiff(files, {
      label,
      diffSource,
      scope: opts.scope || "",
    });
  } finally {
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { target, range, scope, outDir } = parseArgs(process.argv);
  analyzeTarget(target, { range, scope })
    .then((report) => {
      mkdirSync(outDir, { recursive: true });
      const jsonPath = join(outDir, "blackbox.json");
      const mdPath = join(outDir, "blackbox.md");
      const htmlPath = join(outDir, "blackbox.html");

      writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
      writeFileSync(mdPath, renderMarkdownReport(report), "utf8");
      writeFileSync(htmlPath, renderHtmlReport(report), "utf8");

      console.log(`Flight Recorder Verdict: ${report.verdict} (Trust Score: ${report.trustScore}/100)`);
      console.log(
        `Audited ${report.summary.filesTouched} files (+${report.summary.additions} / -${report.summary.deletions}) from ${report.diffSource}`
      );
      console.log(
        `Findings -> Critical: ${report.summary.severityCounts.critical} | High: ${report.summary.severityCounts.high} | Medium: ${report.summary.severityCounts.medium} | Low: ${report.summary.severityCounts.low}`
      );
      console.log(`Cockpit HUD : ${htmlPath}`);
      console.log(`Markdown    : ${mdPath}`);
      console.log(`JSON Ledger : ${jsonPath}`);
    })
    .catch((err) => {
      console.error("Blackbox error:", err.message || err);
      process.exit(1);
    });
}
