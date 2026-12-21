---
name: agent-blackbox
description: Forensic Flight Recorder for AI coding sessions and Pull Requests. Audits uncommitted diffs, commit ranges, or GitHub/GitLab PRs & commits for 10 AI slop and sabotage signatures (deleted auth guards, skipped/weakened tests, empty catch blocks, mock fallbacks, type-safety bypasses, destructive SQL/FS ops, leaked secrets, dependency drift, debug leftovers, and out-of-scope edits). Activate before committing/merging agent work or when asked to audit a PR, commit, or diff.
---

# Agent Blackbox Skill

Never blindly trust a large diff produced by an AI coding session or rushed PR. Run `blackbox.mjs` to mathematically decode the unified diff and generate a Flight Recorder Verdict before committing or merging.

## Execution Procedure

1. **Run the Forensic Flight Recorder**
   ```bash
   # Audit current uncommitted working tree (or latest commit if clean):
   node <skill_dir>/scripts/blackbox.mjs /path/to/repo --out ./blackbox-report

   # Audit with an explicit allowed scope fence (flags any file touched outside these prefixes):
   node <skill_dir>/scripts/blackbox.mjs /path/to/repo --scope "src/ui,tests/" --out ./blackbox-report

   # Audit a specific GitHub PR, Commit URL, or remote repo URL:
   node <skill_dir>/scripts/blackbox.mjs "https://github.com/org/repo/pull/42" --out ./blackbox-report
   ```

2. **Review the Verdict (`blackbox.json` & `blackbox.md`)**
   * **`CLEARED_FOR_MERGE`:** Zero critical/high slop signatures; safe to land.
   * **`CAUTION_SLOP_DETECTED`:** High/medium hygiene violations (empty `catch {}`, `TODO: implement` stubs, `as any` / `@ts-ignore`, unapproved `package.json` drift). Fix every flagged line before merging.
   * **`ABORT_CRITICAL_RISK`:** Critical sabotage detected (deleted security/auth guard, `.skip`/`.only` test bypass, `DROP TABLE` / `rm -rf`, hardcoded secret, or out-of-scope file trespass). Stop immediately and remediate.

3. **Surface the Interactive Cockpit HUD**
   Provide the user a clickable link to `./blackbox-report/blackbox.html` (or launch `node <skill_dir>/scripts/serve.mjs` on `http://127.0.0.1:7799` so they can paste PR/commit URLs and test live Scope Fences in the browser).
