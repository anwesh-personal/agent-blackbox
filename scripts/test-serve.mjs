// Offline integration tests. Only ephemeral loopback servers and a new temporary Git repository are used.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const work = await mkdtemp(join(tmpdir(), "blackbox-serve-test-"));
const temporary = join(work, "jobs");
const target = join(work, "Café repo");
const env = {
  ...process.env,
  TMPDIR: temporary, TMP: temporary, TEMP: temporary,
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(work, "empty.gitconfig"),
  NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost",
};
const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
  { cwd: target, env, stdio: "pipe" });
const fixture = createServer();
let engine;

try {
  await mkdir(temporary);
  await mkdir(target);
  await writeFile(join(target, "index.js"), "import './lib.js';\n");
  const file = join(target, "lib.js");
  await writeFile(file, "export const value = 1;\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "First version");
  await writeFile(file, "export const value = 2;\n");
  git("commit", "-qam", "Update library");
  await writeFile(file, "export const value = 3;\n");

  engine = spawn(process.execPath, [fileURLToPath(new URL("./serve.mjs", import.meta.url)), "--port", "0"],
    { env, stdio: ["ignore", "pipe", "inherit"] });
  const [line] = await once(engine.stdout, "data", { signal: AbortSignal.timeout(10_000) });
  const origin = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin, "Expected a bound loopback server");
  const get = path => fetch(origin + path, { signal: AbortSignal.timeout(5000) });
  const post = (data, headers = {}) => fetch(origin + "/api/decode", {
    method: "POST", signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/json; charset=utf-8", Origin: origin, ...headers },
    body: typeof data === "string" ? data : JSON.stringify(data),
  });
  const health = await get("/api/health");
  assert.equal(health.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await health.json(), { ok: true, mode: "local-git-recorder", port: Number(new URL(origin).port) });
  const page = await get("/");
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(await page.text(), /id="repo-url-input"/);

  assert.equal((await post({ target }, { Origin: "https://example.invalid" })).status, 403);
  assert.equal((await post({ target }, { Origin: "null" })).status, 403);
  assert.equal((await post({ target }, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await post("{")).status, 400);
  assert.equal((await post({ target: "x".repeat(65536) })).status, 413);
  for (const bad of ["", "-a", "x\ny", 7, {}, file, "file:///tmp", "https://user@example.invalid/repo"]) {
    assert.equal((await post({ target: bad })).status, 400, String(bad));
  }
  assert.equal((await post({ target: join(work, "missing") })).status, 404);
  assert.equal((await post({ target, range: "-a" })).status, 400);
  assert.equal((await post({ target, scope: [] })).status, 400);
  assert.equal((await post({ target: temporary })).status, 422);
  const range = await (await post({ target, range: "HEAD~1..HEAD", scope: "lib.js" })).json();
  assert.equal(range.ok, true);
  assert.match(range.report.diffSource, /HEAD~1\.\.HEAD/);
  assert.equal(range.report.summary.totalFindings, 0);

  // Hold a local Git HTTP response open. The engine must keep serving health
  // checks and refuse a concurrent job, then clean up the failed checkout.
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const pending = once(fixture, "request", { signal: AbortSignal.timeout(5000) });
  const failedScan = post({ target: "http://127.0.0.1:" + fixture.address().port + "/fixture.git" });
  const [, response] = await pending;
  assert.equal((await get("/api/health")).status, 200);
  assert.equal((await post({ target })).status, 409);
  response.writeHead(404);
  response.end("No repository here.");
  const failed = await failedScan;
  assert.equal(failed.status, 422);
  assert.doesNotMatch((await failed.json()).error, /fixture\.git|fatal:|Command failed/);
  assert.deepEqual(await readdir(temporary), []);

  const result = await post({ target, scope: "lib.js" });
  assert.equal(result.status, 200);
  const { ok, report } = await result.json();
  assert.equal(ok, true);
  assert.equal(report.target, "Café repo");
  assert.deepEqual(report.files.map(file => file.path), ["lib.js"]);
  assert.equal(report.summary.totalFindings, 0);
  assert.ok(report.files[0].hunks[0].lines.some(line => line.content.includes("value = 3")));
  assert.deepEqual(await readdir(temporary), []);
  process.stdout.write("blackbox local engine tests passed.\n");
} finally {
  fixture.close();
  fixture.closeAllConnections?.();
  if (engine && engine.exitCode === null && engine.signalCode === null) {
    const stopped = once(engine, "exit");
    engine.kill();
    await stopped;
  }
  await rm(work, { recursive: true, force: true });
}
