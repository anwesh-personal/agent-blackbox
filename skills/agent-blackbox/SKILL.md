---
name: agent-blackbox
description: Review Git changes, commits, and pull requests for suspicious edits, weakened checks, scope drift and exposed credentials. Use when asked to review an agent's diff or to check a change before merge.
---

# Agent Blackbox

Use stock Node.js 18 or later and Git. Prefer a local checkout for private changes. Use existing Git credentials or the user's SSH agent. Keep credentials out of command arguments and reports.

## Choose the diff

Use a fresh output directory outside the repository. Add `--scope` only when the user has supplied the permitted files or directories.

```bash
node "<skill_dir>/scripts/blackbox.mjs" "<local-repository>" --out "<output-directory>"
node "<skill_dir>/scripts/blackbox.mjs" "<local-repository>" --range "HEAD~1..HEAD" --scope "src/ui,tests" --out "<output-directory>"
node "<skill_dir>/scripts/blackbox.mjs" "https://github.com/owner/repo/pull/42" --out "<output-directory>"
```

Inspect `target`, `diffSource`, `allowedScope` and the changed files in `blackbox.json`. A repository URL reviews its latest commit. For a local checkout, confirm whether the selected diff represents tracked working changes or a committed revision. A positive `untrackedCount` means the referenced files are outside the diff. Identify that gap and ask for their contents or a diff that includes them. Never infer full repository coverage from a single diff. If the command fails, report the failure and do not reuse older output.

## Interpret the findings

- **INCOMPLETE_REVIEW** indicates missing or partial evidence. Identify the gap and retrieve a complete diff before drawing conclusions.
- **NO_TEXT_CHANGES** means there was no text to evaluate. Review binary, metadata or other changes separately.
- **ABORT_CRITICAL_RISK** indicates at least one critical finding. Inspect the surrounding code and verify the impact before proceeding.
- **REVIEW_NEEDED** calls for review of each finding against the intended change.
- **NO_RULE_MATCHES** means no configured pattern matched the reviewed diff. Tests, code review and applicable security checks still matter.

## Deliver

Report the actual diff source and coverage, then cite file and line evidence for confirmed issues. Distinguish suspected issues from verified behavior. Avoid reproducing secrets. Link to `blackbox.html` for the interactive diff, and include `blackbox.md` or `blackbox.json` where useful. These reports can contain private source excerpts. Keep them local unless the user requests sharing.

For the local interface, start `node "<skill_dir>/scripts/serve.mjs"` and open the loopback address it prints. Enter the repository there.
