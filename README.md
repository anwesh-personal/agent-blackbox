# Agent Blackbox

Review the changes an AI coding agent made. Trace a finding back to the exact addition or deletion, check the allowed paths and export a review brief. A free tool from [AI Standards](https://www.aistandards.inc/).

**[Download the ZIP](https://github.com/anwesh-personal/agent-blackbox/archive/refs/heads/main.zip)**, unzip it and open `index.html`. Select **Review changes** to check [Blackbox’s latest commit](https://github.com/anwesh-personal/agent-blackbox) or paste a GitHub pull request, commit or repository link. Public GitLab repository links also review the latest commit.

The Fieldnotes example below contains four deliberately introduced findings. The live report replaces it after a review.

![Agent Blackbox showing the Fieldnotes training example with four deliberate findings](docs/preview.png)

## Choose what to review

| Input | Scope |
| --- | --- |
| Public repository URL | The latest commit on its default branch |
| GitHub pull request or commit | The change represented by that link |
| **Open local diff** | A Git unified diff up to 8 MiB, read in the browser without uploading it |
| Local checkout | Tracked changes against HEAD, or the latest commit when the checkout is clean |
| CLI with `--range` | The supplied Git range |

To create a local diff, run `git diff HEAD > ../review.diff` in a checkout. Git excludes untracked files from this command. The local recorder reports the number of untracked files and withholds the score until you address them. A standalone diff has no knowledge of the rest of the checkout.

## Understand the findings

Filter by severity or select an axis on the radar. Open a finding to inspect its evidence. **Change scope** accepts comma-separated files and directories. **Fix prompt** prepares a review checklist for your coding agent. Export a Markdown brief for a reviewer or JSON for further analysis.

| Check | What to review |
| --- | --- |
| `GUARD_DELETED` | Removed authorization or validation checks |
| `TEST_WEAKENED` | Skipped tests, focused suites or removed assertions |
| `SCOPE_TRESPASS` | Changes beyond the declared paths, including renames |
| `DESTRUCTIVE_OP` | Destructive SQL and recursive deletion patterns |
| `SECRET_EXPOSURE` | Recognized key and token patterns |
| `SILENT_ERROR_SWALLOW` | Empty error handlers |
| `FAKE_MOCK_FALLBACK` | Placeholder logic or unverified success responses |
| `TYPE_SAFETY_BYPASS` | Type escapes and compiler or linter suppressions |
| `DEPENDENCY_DRIFT` | Changed dependency manifests |
| `DEBUG_LEFTOVER` | Debug statements in application code |

A changed manifest prompts a dependency review. A maintainer still needs to check the lockfile and run the package manager’s advisory scan. The rule does not establish that a dependency is vulnerable.

The score summarizes heuristic matches in the supplied diff. It cannot establish repository security or merge readiness. Check the file count, review binary and metadata-only changes separately, and run the project tests. Incomplete reviews and diffs without text changes are unscored. Redaction covers recognized credential patterns only. Keep private diffs, reports and prompts confidential.

## Local and private repositories

Use Node.js 18 or later and Git. Run the following from this source folder.

```bash
node scripts/serve.mjs
# Open http://127.0.0.1:7799 and enter a local path or a Git URL.

# Or review a range and generate HTML, Markdown and JSON.
node scripts/blackbox.mjs . --range HEAD~1..HEAD --scope scripts,tests --out ../blackbox-review
```

Use Git’s credential manager or SSH for private access. A public browser review contacts the Git provider. The standalone HTML does not send local diffs to a service.

## Verify the build

```bash
node scripts/test-blackbox.mjs
node scripts/test-serve.mjs
node scripts/build-example.mjs
```

## Installing as an AI Agent Skill (Antigravity / Claude Code / Cursor)

Install the skill and ask your coding agent to review its diff before committing.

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
The CLI and browser share `scripts/audit.mjs`. Rebuild the HTML and run the tests after changing a rule.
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
