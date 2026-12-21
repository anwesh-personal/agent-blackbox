#!/usr/bin/env node
// Run node scripts/serve.mjs [--port 7799] and open the printed loopback URL.
import { constants } from "node:fs";
import { access, lstat, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { analyzeTarget } from "./blackbox.mjs";
import { renderHtmlReport } from "./render.mjs";

const maxBytes = 64 * 1024;
const invalid = (status, error) => Object.assign(new Error(error), { status });
const controls = /[\x00-\x1f\x7f]/;

function send(res, status, body, type = "application/json") {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": type + "; charset=utf-8" });
  res.end(body);
}

function fail(res, status, error) {
  send(res, status, JSON.stringify({ ok: false, error }));
}

async function readInput(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw invalid(415, "Send an application/json request.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw invalid(413, "Request exceeds 64 KiB.");
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw invalid(400, "Request must contain valid UTF-8 JSON.");
  }
  if (!data || typeof data.target !== "string" || controls.test(data.target)) {
    throw invalid(400, "Enter a Git URL or a local directory.");
  }
  const target = await validateTarget(data.target.trim());
  const { scope = "", range = "" } = data;
  if (typeof scope !== "string" || typeof range !== "string" || controls.test(scope)
      || /^-|[\s\x00-\x1f\x7f]/.test(range)) {
    throw invalid(400, "Use comma-separated scope paths and a Git revision such as HEAD~1..HEAD.");
  }
  return { target, scope: scope.trim(), range };
}

async function validateTarget(input) {
  const badTarget = () => invalid(400, "Enter a local directory or an HTTP(S) or SSH Git URL without credentials.");
  if (!input || input.startsWith("-")) throw badTarget();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    let url;
    try {
      url = new URL(input);
    } catch {
      throw badTarget();
    }
    if (!["https:", "http:", "ssh:"].includes(url.protocol) || !url.hostname || url.pathname.length < 2
        || url.password || (url.username && url.protocol !== "ssh:") || /[\s\\]/.test(input)) throw badTarget();
    // A copied web link can carry tracking parameters or a fragment. Never pass those to Git.
    url.search = url.hash = "";
    return url.href;
  }
  if (input.startsWith("git@")) {
    if (!/^git@(?:[a-zA-Z0-9][a-zA-Z0-9.-]*|\[[0-9a-fA-F:]+\]):[^\s?#]+$/.test(input)) throw badTarget();
    return input;
  }
  const path = resolve(input.startsWith("~/") ? join(homedir(), input.slice(2)) : input);
  let info;
  try {
    info = await stat(path);
    if (info.isDirectory()) await access(path, constants.R_OK | constants.X_OK);
  } catch (error) {
    if (error.code === "ENOENT") throw invalid(404, "Local directory not found. Check the path and try again.");
    throw invalid(403, "Cannot read that local directory. Check its permissions.");
  }
  if (!info.isDirectory()) throw invalid(400, "The selected path must be a directory.");
  return path;
}

// Git and the analysis routines are synchronous. Keep the HTTP event loop free,
// isolate each job's temporary checkout, and cap concurrent memory use.
async function runJob(input, res) {
  const scratch = await mkdtemp(join(tmpdir(), "agent-blackbox-job-"));
  const original = await lstat(scratch);
  try {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: input,
      resourceLimits: { maxOldGenerationSizeMb: 512 },
      env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch, GIT_TERMINAL_PROMPT: "0" },
    });
    const cancel = () => worker.terminate();
    const timer = setTimeout(() => {
      fail(res, 504, "Analysis timed out. Try a smaller local checkout.");
      cancel();
    }, 150_000);
    res.once("close", cancel);
    if (res.destroyed) cancel();
    try {
      let result;
      const code = await new Promise(done => {
        worker.once("message", message => { result = message; });
        worker.once("error", () => fail(res, 500, "Analysis stopped. Check repository size and local resources."));
        worker.once("exit", done);
      });
      if (code !== 0 || !result) throw invalid(500, "Analysis stopped before a report was ready.");
      return result;
    } finally {
      clearTimeout(timer);
      res.removeListener("close", cancel);
    }
  } finally {
    const current = await lstat(scratch);
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) {
      throw invalid(500, "Temporary directory changed. Cleanup was cancelled.");
    }
    await rm(scratch, { recursive: true, maxRetries: 3 });
  }
}

async function serve() {
  const flag = process.argv.indexOf("--port");
  const port = Number(flag < 0 ? process.env.PORT || 7799 : process.argv[flag + 1]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write("Use --port with an integer between 0 and 65535.\n");
    process.exitCode = 1;
    return;
  }
  const example = JSON.parse(await readFile(new URL("./example-report.json", import.meta.url), "utf8"));
  const html = renderHtmlReport(example, { sample: true });
  let busy = false;
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'; connect-src 'self' https://api.github.com https://gitlab.com");
    const actual = server.address().port;
    const suffix = actual === 80 ? "" : ":" + actual;
    const { host, origin, "sec-fetch-site": site } = req.headers;
    // Loopback binding alone does not keep an unrelated web page out of a local Git checkout.
    if (!["127.0.0.1" + suffix, "localhost" + suffix].includes(host)
        || (origin !== undefined && origin !== "http://" + host)
        || (req.method === "POST" && site && site !== "same-origin")) {
      return fail(res, 403, "Use the local page opened from this server.");
    }
    if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
      return send(res, 200, html, "text/html");
    }
    if (req.method === "GET" && req.url === "/api/health") {
      return send(res, 200, JSON.stringify({ ok: true, mode: "local-git-recorder", port: actual }));
    }
    if (req.method !== "POST" || req.url !== "/api/decode") return fail(res, 404, "Not found.");
    try {
      const input = await readInput(req);
      if (busy) return fail(res, 409, "Analysis is already running. Wait for it to finish and retry.");
      busy = true;
      try {
        const result = await runJob(input, res);
        send(res, result.status, result.body);
      } finally {
        busy = false;
      }
    } catch (error) {
      req.resume();
      if (error.status) return fail(res, error.status, error.message);
      fail(res, 500, "Local analysis failed. Check available disk space and permissions.");
    }
  });
  server.on("error", error => {
    process.stderr.write(`Cannot open local port ${port} (${error.code}). Try another --port.\n`);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(`Agent Blackbox running at http://127.0.0.1:${server.address().port}\n`);
  });
}

if (isMainThread) {
  await serve();
} else {
  try {
    const { target, scope, range } = workerData;
    const report = await analyzeTarget(target, { scope, range });
    const body = JSON.stringify({ ok: true, report });
    if (Buffer.byteLength(body) > 64 * 1024 * 1024) throw invalid(413, "Report exceeds 64 MiB. Use the CLI for this repository.");
    parentPort.postMessage({ status: 200, body });
  } catch (error) {
    // Do not return raw stderr, command lines or Git credential diagnostics to the browser.
    const timeout = error.code === "ETIMEDOUT" || error.name === "TimeoutError";
    const status = timeout ? 504 : error.status === 413 ? 413 : 422;
    let message = "Cannot analyze this Git repository. Check the path, revision and Git credentials.";
    if (timeout) message = "Git timed out. Try a local checkout.";
    if (status === 413) message = error.message;
    if (error.code === "ENOENT") message = "Git or the selected directory could not be found.";
    parentPort.postMessage({ status, body: JSON.stringify({ ok: false, error: message }) });
  }
}
