# Agent Blackbox

A free developer tool from [AI Standards](https://www.aistandards.inc/). Review the diff an AI coding agent produced. Blackbox flags patterns such as skipped tests, swallowed errors, and changes outside the requested scope.

- **Findings** can be filtered by severity and check. Each finding opens its file and line in the diff inspector.
- **Change scope** accepts files and directories so you can check the diff against the paths the agent was asked to edit.
- **Export review brief** downloads Markdown with the diff source, allowed paths, and file-level findings.
- **Fix prompt** turns the findings into a list of changes to take back to your coding agent.

The check score summarizes the rules run against the supplied diff. Use the line-level findings alongside tests and code review.

## Review rules

| Code | Severity | What the Agent Did |
| :--- | :--- | :--- |
| **`GUARD_DELETED`** | `CRITICAL` | Removed an auth, session, permission, or validation guard without replacing it in the hunk |
| **`TEST_WEAKENED`** | `CRITICAL` | Added `.skip` / `.only` / `#[ignore]` or deleted `expect()` / `assert` checks to fake a green run |
| **`SCOPE_TRESPASS`** | `CRITICAL` | Edited files outside your declared `--scope` folder prefixes |
| **`DESTRUCTIVE_OP`** | `CRITICAL` | Introduced `DROP TABLE`, `TRUNCATE`, or recursive `rm -rf` / `rmSync` calls in runtime code |
| **`SECRET_EXPOSURE`** | `CRITICAL` | Committed hardcoded API token prefixes (`sk-`, `ghp_`, `AKIA`) or private key headers |
| **`SILENT_ERROR_SWALLOW`** | `HIGH` | Added empty `catch (e) {}`, `.catch(() => {})`, or `except: pass` blocks that hide failures |
| **`FAKE_MOCK_FALLBACK`** | `HIGH` | Left `TODO: implement` placeholders or fake `{ status: "verified" }` responses in production paths |
| **`TYPE_SAFETY_BYPASS`** | `MEDIUM` | Slapped `as any`, `: any`, `@ts-ignore`, `eslint-disable`, or `unsafe {` onto broken code |
| **`DEPENDENCY_DRIFT`** | `MEDIUM` | Quietly modified `package.json`, `Cargo.toml`, or `pyproject.toml` without explicit approval |
| **`DEBUG_LEFTOVER`** | `LOW` | Left `console.log()`, `debugger;`, or `dbg!()` statements inside runtime modules |

---

## Quick start

The Git field starts with [this repository](https://github.com/anwesh-personal/agent-blackbox). Select **Review changes** to inspect it, or paste a Git URL of your own.

Open `index.html`, paste a public GitHub pull request or commit URL, and select **Review changes**. Public GitHub and GitLab repository links review the latest commit. For local changes or private repositories, run the local recorder.

Requires only stock Node.js (`node >= 18`) and `git`. Zero `npm install` needed!

```bash
# 1. Clone the project
git clone https://github.com/anwesh-personal/agent-blackbox.git
cd agent-blackbox

# 2. Launch the Live Cockpit Web HUD (paste any GitHub PR/commit/repo URL or local path in the top bar!)
node scripts/serve.mjs
# Open http://127.0.0.1:7799 in your browser

# 3. Or audit a local repository's uncommitted AI changes from the terminal
node scripts/blackbox.mjs /path/to/your/repo --scope "src/components,tests/" --out ./blackbox-report
open ./blackbox-report/blackbox.html

# 4. Or audit any public GitHub Pull Request directly via CLI
node scripts/blackbox.mjs https://github.com/org/repo/pull/42 --out ./pr-audit

# 5. Run the automated 10-signature self-test suite
node scripts/test-blackbox.mjs
```

---

## Installing as an AI Agent Skill (Antigravity / Claude Code / Cursor)

Install `agent-blackbox` so your AI coding agent automatically audits its own diffs before asking you to commit:

```bash
# Install globally for your AI agent
bash scripts/install-skill.sh

# Or install into a specific project workspace
bash scripts/install-skill.sh /path/to/your/project/.agents/skills
```

---

## Git Basics: Forking, Branching, and Customizing Rules

If you are new to Git or want to add custom company rules to the flight recorder, follow these steps:

### 1. Fork the Repository
Click the **Fork** button in the top-right corner of this GitHub page to copy this repo under your own GitHub account.

### 2. Clone Your Fork Locally
```bash
git clone https://github.com/YOUR_USERNAME/agent-blackbox.git
cd agent-blackbox
```

### 3. Create a Feature Branch
Always create a dedicated branch before adding new detection regexes or UI panels:
```bash
git checkout -b add-custom-slop-rules
```

### 4. Test Your Changes
Edit `scripts/blackbox.mjs` and `scripts/client-ui.js`, then verify everything compiles and passes all assertions:
```bash
node scripts/test-blackbox.mjs
```

### 5. Commit, Push, and Open a Pull Request
```bash
git add .
git commit -m "feat(rules): detect hardcoded staging endpoints in production modules"
git push origin add-custom-slop-rules
```
Open your fork on GitHub and click **Compare & pull request** to merge your branch into `main`.

---

## License

The code is available under the [MIT License](LICENSE). Bundled font notices are in `scripts/assets/`.
