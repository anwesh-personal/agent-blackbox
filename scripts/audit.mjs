/**
 * Node and standalone HTML use the same Git parser and review rules.
 * render.mjs embeds this factory and supplies the same scope helpers.
 */
export function createAuditor(parseScope, inScope) {
  function isTestFile(path) {
    return /(^|\/)(?:tests?|__tests__|spec)\/|(^|\/)(?:test|spec)[-_]|[._-](?:test|spec)\./i.test(path);
  }

  function isDoc(path) {
    return /\.(?:md|mdx|txt|lock)$/i.test(path);
  }

  function classifySurface(path) {
    const lower = path.toLowerCase();
    const name = lower.split("/").pop();
    if (/^(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.toml|cargo\.lock|pyproject\.toml|requirements\.txt|go\.mod)$/.test(name)) {
      return "Dependencies & Manifests";
    }
    if (isTestFile(path)) return "Verification & Tests";
    if (/^\.git(?:hub\/|lab)|auth|security|permission|guard|middleware|rbac|crypto|jwt|session/.test(lower) ||
        /^(dockerfile|docker-compose\.ya?ml)$/.test(name)) return "Protected Auth & Infra";
    if (/migration|schema|\.sql$|drizzle|prisma/.test(lower)) return "Database & Schema";
    if (isDoc(path)) return "Docs & Lockfiles";
    return "Application Runtime";
  }

  // Check credentials even in comments, fixtures and docs. Preserve the flag
  // so live scope changes can re-audit a report without exposing the token.
  const credentials = /\b(?:sk-[\w-]{20,}|gh[pousr]_[a-zA-Z0-9]{24,}|github_pat_[a-zA-Z0-9_]{30,}|AKIA[0-9A-Z]{16})\b|-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g;
  const redact = text => String(text).replace(credentials, "[REDACTED]");

  function readPath(value) {
    // Git may C-quote paths containing tabs or non-ASCII bytes.
    if (value.startsWith('"') && value.endsWith('"')) {
      const escapes = { t: "\t", n: "\n", r: "\r", b: "\b", f: "\f", v: "\v", a: "\x07" };
      value = value.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\./g, token => {
        if (token.length === 2) return escapes[token[1]] ?? token[1];
        const bytes = token.split("\\").slice(1).map(octal => parseInt(octal, 8));
        return new TextDecoder().decode(Uint8Array.from(bytes));
      });
    }
    return redact(value);
  }

  function parseUnifiedDiff(rawDiff) {
    const diff = String(rawDiff ?? "").replace(/\r\n/g, "\n");
    if (!diff.trim()) return [];
    const chunks = diff.split(/^diff --git /m);
    const prefix = chunks.shift();
    if (!chunks.length || prefix.trim()) throw new Error("Expected a Git unified diff. Check the source and try again.");
    return chunks.map(chunk => {
      const lines = chunk.split("\n");
      if (lines.at(-1) === "") lines.pop();
      const match = lines[0].match(/^(a\/.+?|"a\/(?:\\.|[^"\\])*") (b\/.+|"b\/(?:\\.|[^"\\])*")$/);
      if (!match) throw new Error("Incomplete Git file header. Retry with the local recorder.");
      let oldPath = readPath(match[1]).slice(2);
      let path = readPath(match[2]).slice(2);
      let status = "modified", additions = 0, deletions = 0;
      let oldLine, newLine, oldEnd, newEnd, hunk, incomplete = false;
      let oldKey = false, newKey = false;
      const hunks = [];
      function checkLength() {
        if (hunk && (oldLine !== oldEnd || newLine !== newEnd)) incomplete = true;
      }

      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith("@@")) {
          checkLength();
          const header = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
          if (!header) throw new Error("Unreadable Git hunk header. Retry with the local recorder.");
          oldLine = Number(header[1]);
          newLine = Number(header[3]);
          oldEnd = oldLine + Number(header[2] ?? 1);
          newEnd = newLine + Number(header[4] ?? 1);
          hunk = { header: redact(line), context: redact(header[5].trim()), lines: [] };
          hunks.push(hunk);
        } else if (!hunk) {
          if (line.startsWith("new file mode")) status = "added";
          else if (line.startsWith("deleted file mode")) status = "deleted";
          else if (line.startsWith("rename from ")) { status = "renamed"; oldPath = readPath(line.slice(12)); }
          else if (line.startsWith("rename to ")) path = readPath(line.slice(10));
          else if (line.startsWith("--- ")) {
            if (line === "--- /dev/null") status = "added";
            else oldPath = readPath(line.slice(4).split("\t")[0]).replace(/^a\//, "");
          } else if (line.startsWith("+++ ")) {
            if (line === "+++ /dev/null") { status = "deleted"; path = oldPath; }
            else path = readPath(line.slice(4).split("\t")[0]).replace(/^b\//, "");
          }
        } else if (line.startsWith("\\ No newline at end of file")) {
          continue;
        } else {
          const type = ({ "+": "add", "-": "del", " ": "ctx" })[line[0]];
          if (!type) { incomplete = true; continue; }
          if (type === "add") additions++;
          if (type === "del") deletions++;
          const raw = line.slice(1);
          const safe = redact(raw);
          const inKey = (type !== "del" && newKey) || (type !== "add" && oldKey);
          const item = {
            type, oldNo: type === "add" ? null : oldLine++, newNo: type === "del" ? null : newLine++,
            content: inKey ? "[REDACTED]" : safe,
          };
          if (safe !== raw) item.containsSecret = true;
          if (/-----(?:BEGIN|END) (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(raw)) {
            const open = !raw.includes("-----END ");
            if (type !== "del") newKey = open;
            if (type !== "add") oldKey = open;
          }
          hunk.lines.push(item);
        }
      }
      checkLength();
      if (!path) throw new Error("Missing file path in Git diff.");
      if (!hunks.length && lines.some(line => line.startsWith("+++ "))) incomplete = true;
      return {
        path, status, surface: classifySurface(path), additions, deletions, hunks,
        ...(oldPath !== path ? { previousPath: oldPath } : {}),
        ...(incomplete ? { incomplete: true } : {}),
      };
    });
  }

  // Separate executable tokens from quoted examples, regexes and comments.
  // SQL/shell checks still see string contents. Keep executable code after a
  // literal on the same line. This small lexer is intentionally heuristic.
  function lexLine(text, state) {
    let code = "", comments = "", commands = "";
    let i = 0;
    while (i < text.length) {
      if (state.block || text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + (state.block ? 0 : 2));
        comments += text.slice(i, end < 0 ? undefined : end + 2);
        code += " ";
        state.block = end < 0;
        if (state.block) break;
        i = end + 2;
      } else if (text.startsWith("//", i) || (text[i] === "#" && !text.startsWith("#[", i) && !text.startsWith("#!", i))) {
        comments += text.slice(i);
        break;
      } else if (text[i] === '"' || text[i] === "'" || text[i] === "`") {
        const start = i, quote = text[i++];
        while (i < text.length && text[i] !== quote) i += text[i] === "\\" ? 2 : 1;
        const value = text.slice(start + 1, i);
        if (i < text.length) i++;
        // Treat a single diagnostic argument as prose. Keep bare commands,
        // nested calls, interpolated expressions and SQL sent to a DB visible.
        const diagnostic = /^(?:throw\s+new\s+\w*Error|(?:errors|warnings|diagnostics)\.push)\(\s*$/.test(code.trimStart()) &&
          /^\s*\)\s*;?\s*$/.test(text.slice(i)) &&
          !/\$\{(?![\w$]+(?:\.[\w$]+)*\})/.test(value) && value.trimStart().search(destructive) !== 0;
        if (!diagnostic) commands += " " + value;
        code += quote + (/^(?:verified|status)$/i.test(value) ? value : "") + quote;
      } else if (text[i] === "/" && /(?:^|[=(:,!&|?;\[]|\breturn)\s*$/.test(code.slice(-80))) {
        let inClass = false;
        i++;
        while (i < text.length) {
          const token = text[i++];
          if (token === "\\") i++;
          else if (token === "[") inClass = true;
          else if (token === "]") inClass = false;
          else if (token === "/" && !inClass) break;
        }
        code += "//";
      } else {
        code += text[i++];
      }
    }
    return { code: code.trim(), comments, commands };
  }


  // A recursive removal is suspicious even when its argument is called "temp".
  // Recognize only a single immutable allocation in the same hunk, with a
  // fresh identity check and a failing guard immediately before cleanup.
  function checkedTempCleanup(lines, tokens, index) {
    const call = tokens[index].code.match(/^(?:await\s+)?(?:fs\.)?rm(?:Sync)?\(\s*(\w+)\s*,\s*\{[^{}()]+\}\s*\);?$/);
    if (!call) return false;
    const name = call[1];
    const before = [];
    for (let i = Math.max(0, index - 100); i < index; i++) {
      if (lines[i].type !== "del" && tokens[i].code) before.push(tokens[i].code);
    }
    const allocation = before.findLastIndex(line => {
      const binding = line.match(/^const (\w+)\s*=\s*(?:await\s+)?(?:fs\.)?mkdtemp(?:Sync)?\(join\(tmpdir\(\),\s*["']{2}\)\);?$/);
      return binding?.[1] === name;
    });
    if (allocation < 0) return false;
    const stats = before.slice(allocation + 1).flatMap(line => {
      const match = line.match(/^const (\w+)\s*=\s*(?:await\s+)?(?:fs\.)?lstat(?:Sync)?\((\w+)\);?$/);
      return match?.[2] === name ? [match[1]] : [];
    });
    if (stats.length !== 2 || stats[0] === stats[1]) return false;
    const [initial, current] = stats;
    const condition = before.slice(-3).join(" ").replace(/\s+/g, "");
    const checks = condition.match(/^if\((.+)\)\{throw[^{}]+\}$/)?.[1].split("||");
    return checks?.length === 3 && checks.includes("!" + current + ".isDirectory()") &&
      checks.includes(current + ".dev!==" + initial + ".dev") &&
      checks.includes(current + ".ino!==" + initial + ".ino");
  }

  const guard = /\b(?:requireAuth|verifyToken|verifySession|checkPermission|authorize|isAdmin|isAuthenticated|validateToken|verifySignature|ensureAuth)\b|\bassert(?:\s*\(|\.)|\bif\s*\(\s*!\s*(?:session|user|token|auth|isAuthorized|hasPermission)\b/;
  const assertion = /\b(?:expect\s*\(|assert(?:\s*\(|\.|\s+)|assertEquals|assert_eq!|assert_ne!)/;
  const skipped = /\b(?:it|test|describe)\s*\.\s*(?:skip|only)\s*\(|#\[ignore\]|@pytest\.mark\.skip|\bx(?:it|describe)\s*\(/;
  const suppression = /(?:\/\/+|\/\*+|\*)\s*(?:@ts-(?:ignore|expect-error)|eslint-disable)\b|#\s*type:\s*ignore\b/;
  const typeBypass = /:\s*any\b|\bas\s+any\b/;
  const scriptSource = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?)$/i;
  const destructive = /\b(?:DROP\s+TABLE|TRUNCATE\s+TABLE|rm\s+-(?:rf|fr))\b/i;
  const recursiveRemove = /\b(?:rmSync|rmdirSync|rm|rmdir)\s*\([^)]*\brecursive\s*:\s*true\b/;
  const fakeFallback = /\b(?:FAKE_DATA|MOCK_RESPONSE)\b|return\s+\{\s*['"]?status['"]?\s*:\s*["'`]verified["'`]/i;
  const debug = /\b(?:debugger\b|dbg!\s*\()/;
  const consolePrint = /\bconsole\.log\s*\(/;

  function auditParsedDiff(files, options = {}) {
    const scope = parseScope(options.scope);
    const findings = [];
    for (const file of files) {
      const { path } = file;
      const test = isTestFile(path);
      const docs = isDoc(path);
      const cli = /(?:^|\/)(?:bin|cli)\/|(?:^|[\/.-])cli\.\w+$/.test(path) ||
        file.hunks[0]?.lines.some(line => line.newNo === 1 && line.content.startsWith("#!"));
      function add(severity, code, title, line, snippet, remediation, side = "new") {
        findings.push({
          id: "BB-" + String(findings.length + 1).padStart(3, "0"),
          severity, code, title, file: path, line: line || 1, side,
          snippet: redact(snippet).trim().slice(0, 180), remediation,
        });
      }
      if (!inScope(path, scope) || (file.previousPath && !inScope(file.previousPath, scope))) {
        const affected = file.previousPath ? file.previousPath + " → " + path : path;
        add("critical", "SCOPE_TRESPASS", "File modified outside the allowed paths", 1,
          affected + " is outside [" + scope.join(", ") + "]",
          "Revert the out-of-scope changes or request approval for " + affected + ".");
      }
      if (file.surface === "Dependencies & Manifests" && !/(?:\.lock|lock\.json|lock\.yaml)$/i.test(path)) {
        add("medium", "DEPENDENCY_DRIFT", "Dependency manifest modified", 1,
          path + " (+" + file.additions + " / -" + file.deletions + ")",
          "Verify the dependency changes in " + path + " were requested and vetted.");
      }

      for (const { lines } of file.hunks) {
        const oldState = {}, newState = {};
        const removedGuards = [], removedAssertions = [];
        let addedGuards = 0, addedAssertions = 0;
        const tokens = lines.map(line => {
          if (docs) return {};
          const before = line.type !== "add" && lexLine(line.content, oldState);
          return line.type === "del" ? before : lexLine(line.content, newState);
        });
        let next = "";
        for (let i = lines.length - 1; i >= 0; i--) {
          tokens[i].next = next;
          if (tokens[i].code && lines[i].type !== "del") next = tokens[i].code;
        }

        for (let i = 0; i < lines.length; i++) {
          const { type, content, oldNo, newNo, containsSecret } = lines[i];
          const { code, comments, commands, next } = tokens[i];
          if (type === "ctx") continue;
          if (type === "add" && containsSecret) {
            add("critical", "SECRET_EXPOSURE", "Credential or private key signature detected", newNo, "[REDACTED]",
              "Revoke the exposed credential and load a replacement from a secret store.");
          }
          if (docs) continue;
          if (type === "del") {
            if (!test && guard.test(code)) removedGuards.push({ oldNo, content });
            if (test && assertion.test(code)) removedAssertions.push({ oldNo, content });
            continue;
          }
          if (!test && guard.test(code)) addedGuards++;
          if (test && assertion.test(code)) addedAssertions++;
          if (skipped.test(code)) {
            add("critical", "TEST_WEAKENED", "Test skipped or suite restricted to focused tests", newNo, content,
              "Remove the skip, focus or ignore directive and run the full test suite.");
          }
          if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(code) ||
              /\.catch\s*\(\s*(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*\)/.test(code) ||
              (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/.test(code) && next.startsWith("}")) ||
              (/^except(?:\s+[^:]+)?:\s*$/.test(code) && next === "pass")) {
            add("high", "SILENT_ERROR_SWALLOW", "Empty handler silently swallows errors", newNo, content,
              "Handle or propagate the error and test the failure path.");
          }
          if (suppression.test(comments) || (scriptSource.test(path) && typeBypass.test(code)) ||
              (/\.rs$/i.test(path) && /\bunsafe\s*\{/.test(code))) {
            add("medium", "TYPE_SAFETY_BYPASS", "Compiler, linter or type safety bypass introduced", newNo, content,
              "Fix the underlying error or document why an exception is necessary.");
          }
          if (!test && (destructive.test(code) || destructive.test(commands) ||
              (recursiveRemove.test(code) && !checkedTempCleanup(lines, tokens, i)))) {
            add("critical", "DESTRUCTIVE_OP", "Destructive database or filesystem operation added", newNo, content,
              "Check the target, authorization and recovery plan before allowing this operation.");
          }
          if (!test && (fakeFallback.test(code) || /\b(?:TODO:\s*(?:implement|wire|fix|auth|security)|FIXME:\s*mock)\b/i.test(comments))) {
            add("high", "FAKE_MOCK_FALLBACK", "Possible mock, unfinished implementation or unverified success status", newNo, content,
              "Replace the placeholder with real behavior and test the failure case.");
          }
          if (!test && (debug.test(code) || (!cli && consolePrint.test(code)))) {
            add("low", "DEBUG_LEFTOVER", "Debug print or breakpoint in runtime code", newNo, content,
              "Remove the debug statement or use the application logger.");
          }
        }
        if (removedGuards.length > addedGuards) {
          const line = removedGuards[0];
          add("critical", "GUARD_DELETED", "Authentication, permission or validation guard removed", line.oldNo,
            "- " + line.content.trim(), "Restore the guard or verify equivalent enforcement elsewhere.", "old");
        }
        if (removedAssertions.length > addedAssertions) {
          const line = removedAssertions[0];
          add("high", "TEST_WEAKENED", "Test assertions deleted", line.oldNo, "- " + line.content.trim(),
            "Restore the missing assertions or provide equivalent coverage.", "old");
        }
      }
    }

    const counts = { critical: 0, high: 0, medium: 0, low: 0 };
    const rank = Object.keys(counts);
    for (const finding of findings) counts[finding.severity]++;
    findings.sort((a, b) => rank.indexOf(a.severity) - rank.indexOf(b.severity));
    const textFiles = files.filter(file => file.additions || file.deletions).length;
    const partialDiff = Boolean(options.partialDiff || files.some(file => file.incomplete));
    const scored = textFiles > 0 && !partialDiff;
    const axis = (label, weight, ...codes) => ({
      axis: label,
      score: scored ? Math.max(0, 100 - weight * findings.filter(f => codes.includes(f.code)).length) : null,
    });
    const axes = [
      axis("Guard Integrity", 35, "GUARD_DELETED", "DESTRUCTIVE_OP"),
      axis("Test Honesty", 35, "TEST_WEAKENED"),
      axis("Error Discipline", 25, "SILENT_ERROR_SWALLOW", "FAKE_MOCK_FALLBACK"),
      axis("Type Safety", 18, "TYPE_SAFETY_BYPASS"),
      axis("Scope Discipline", 28, "SCOPE_TRESPASS", "DEPENDENCY_DRIFT"),
      axis("Secret Hygiene", 22, "SECRET_EXPOSURE", "DEBUG_LEFTOVER"),
    ];
    const trustScore = scored ? Math.max(0,
      100 - counts.critical * 28 - counts.high * 14 - counts.medium * 6 - counts.low * 2
    ) : null;
    let verdict = "NO_RULE_MATCHES";
    if (partialDiff) verdict = "INCOMPLETE_REVIEW";
    else if (counts.critical) verdict = "ABORT_CRITICAL_RISK";
    else if (findings.length) verdict = "REVIEW_NEEDED";
    else if (!textFiles) verdict = "NO_TEXT_CHANGES";

    return {
      recordedAt: new Date().toISOString(),
      target: redact(options.label || "local-session"),
      diffSource: redact(options.diffSource || "working-tree"),
      allowedScope: scope.map(redact),
      verdict, partialDiff, trustScore,
      summary: {
        filesTouched: files.length,
        textFiles,
        additions: files.reduce((sum, file) => sum + file.additions, 0),
        deletions: files.reduce((sum, file) => sum + file.deletions, 0),
        totalFindings: findings.length,
        severityCounts: counts,
      },
      axes, findings, files,
    };
  }

  return { parseUnifiedDiff, auditParsedDiff };
}
