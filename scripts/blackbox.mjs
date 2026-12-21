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
  lstatSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { renderHtmlReport, renderMarkdownReport } from "./render.mjs";
import { parseScope, inScope } from "./scope.mjs";
import { createAuditor } from "./audit.mjs";

export const { parseUnifiedDiff, auditParsedDiff } = createAuditor(parseScope, inScope);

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

const MAX_BYTES = 25 * 1024 * 1024;
const diffFlags = [
  "--no-color", "--no-ext-diff", "--no-textconv", "--unified=3",
  "--src-prefix=a/", "--dst-prefix=b/",
];

function git(directory, args, { allowUnborn = false } = {}) {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: MAX_BYTES, timeout: 45000, killSignal: "SIGKILL",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (err) {
    // Only rev-parse --verify --quiet returning 1 means a missing revision.
    // Never fall back to the last commit after a failed working-tree diff.
    if (allowUnborn && err.status === 1) return "";
    if (err.code === "ENOBUFS") throw Object.assign(new Error("The diff exceeded 25 MiB. Try a smaller range."), { status: 413 });
    if (err.code === "ETIMEDOUT") throw Object.assign(new Error("Git timed out. Try a smaller local checkout."), { code: err.code });
    if (err.code === "ENOENT") throw Object.assign(new Error("Git or the selected directory was not found."), { code: err.code });
    throw new Error("Git could not " + args[0] + ". Check the repository, credentials and revision.");
  }
}

export function extractGitDiffFromRepo(repoDir, range = "", { committedOnly = false } = {}) {
  if (range) {
    if (/^-|[\s\x00-\x1f\x7f]/.test(range)) throw new Error("Invalid Git range.");
    if (committedOnly && !range.includes("..")) {
      throw new Error("Use two commits for a remote range, such as HEAD~1..HEAD.");
    }
    const diff = git(repoDir, ["diff", ...diffFlags, range, "--"]);
    return { diff, diffSource: "range (" + range + ")" };
  }

  const head = git(repoDir, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowUnborn: true }).trim();
  if (!committedOnly) {
    const args = head ? [head] : ["--cached"];
    const diff = git(repoDir, ["diff", ...diffFlags, ...args, "--"]);
    // Untracked files are outside Git's diff. Never silently review the
    // previous commit or assign a score to an incomplete working tree.
    const names = git(repoDir, ["ls-files", "--others", "--exclude-standard", "-z", "--"]);
    const untrackedCount = names.split("\0").length - 1;
    if (!head || diff.trim() || untrackedCount) {
      return {
        diff, untrackedCount,
        diffSource: head ? "uncommitted tracked changes vs HEAD" : "staged changes before first commit",
      };
    }
  }
  if (!head) return { diff: "", diffSource: "empty repository" };
  // Pin the diff to the exact revision that we display, including merge commits.
  const diff = git(repoDir, ["show", ...diffFlags, "--diff-merges=first-parent", "--format=", head, "--"]);
  return { diff, diffSource: "latest commit (" + head.slice(0, 7) + ")", revision: head };
}

async function githubDiff(endpoint) {
  const response = await fetch("https://api.github.com/repos/" + endpoint, {
    headers: { Accept: "application/vnd.github.v3.diff", "User-Agent": "agent-blackbox" },
    signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error("GitHub diff fetch failed with HTTP " + response.status);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Object.assign(new Error("GitHub diff exceeds 25 MiB."), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function remoteTarget(target) {
  if (/[\s\\\x00-\x1f\x7f]/.test(target)) throw new Error("Invalid Git URL.");
  if (target.startsWith("git@")) {
    if (!/^git@[\w.-]+:[^?#]+$/.test(target)) throw new Error("Invalid Git SSH address.");
    return target;
  }
  const url = new URL(target);
  if (!url.hostname || url.pathname.length < 2 || url.password || (url.username && url.protocol !== "ssh:")) {
    throw new Error("Use a Git URL without embedded credentials.");
  }
  url.search = url.hash = "";
  return url.href;
}

export async function analyzeTarget(target, opts = {}) {
  const remote = isRemoteUrl(target);
  if (remote) target = remoteTarget(target);
  const github = target.match(/^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|commit)\/([\da-f]+)(?:\/files)?\/?$/i);
  if (github) {
    const [, repository, type, revision] = github;
    const pull = type.toLowerCase() === "pull";
    if (opts.range || (pull && !/^\d+$/.test(revision))) throw new Error("Choose one pull request, commit or range.");
    const endpoint = repository + (pull ? "/pulls/" : "/commits/") + revision;
    const label = repository + (pull ? "#" + revision : "@" + revision.slice(0, 7));
    const diffSource = pull ? "GitHub Pull Request #" + revision : "GitHub Commit " + revision.slice(0, 7);
    const diff = await githubDiff(endpoint);
    const report = auditParsedDiff(parseUnifiedDiff(diff), { label, diffSource, scope: opts.scope });
    if (!pull) report.revision = revision;
    return report;
  }

  function review(directory, label) {
    const result = extractGitDiffFromRepo(directory, opts.range, { committedOnly: remote });
    const report = auditParsedDiff(parseUnifiedDiff(result.diff), {
      label, diffSource: result.diffSource, scope: opts.scope, partialDiff: result.untrackedCount > 0,
    });
    if (result.untrackedCount) report.untrackedCount = result.untrackedCount;
    if (result.revision) report.revision = result.revision;
    return report;
  }
  if (!remote) {
    const directory = resolve(target);
    if (!existsSync(directory)) throw new Error("Local directory does not exist.");
    return review(directory, basename(directory));
  }

  const temporary = mkdtempSync(join(tmpdir(), "agent-blackbox-"));
  const original = lstatSync(temporary);
  try {
    // Read Git objects directly. No worktree, checkout filters or repository scripts.
    git(temporary, ["clone", "--bare", "--depth", "15", "--no-tags", "--", target, "."]);
    const label = target.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).slice(-2).join("/");
    return review(temporary, label);
  } finally {
    const current = lstatSync(temporary);
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) {
      throw new Error("Temporary directory changed during review. Cleanup was cancelled.");
    }
    rmSync(temporary, { recursive: true, maxRetries: 3 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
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

      if (report.untrackedCount) {
        process.stderr.write(report.untrackedCount + " untracked file(s) omitted. Stage intended changes and run again.\n");
      }
      const score = report.trustScore === null ? "unscored" : report.trustScore + "/100";
      process.stdout.write("Review verdict: " + report.verdict + " (" + score + ")\n");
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
