#!/usr/bin/env node
/**
 * serve.mjs
 *
 * Zero-dependency local HTTP server for Agent Blackbox (binds 127.0.0.1:7799).
 * Powers the live top URL / PR / Commit / Local-Repo Command Bar inside the
 * Flight Recorder Cockpit HUD.
 *
 * Usage:
 *   node scripts/serve.mjs [--port 7799]
 */

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { analyzeTarget } from "./blackbox.mjs";
import { renderHtmlReport } from "./render.mjs";

const exampleReport = JSON.parse(readFileSync(new URL("./example-report.json", import.meta.url), "utf8"));
const entryHtml = renderHtmlReport(exampleReport, { sample: true });

let port = Number(process.env.PORT || 7799);
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port" && args[i + 1]) port = Number(args[++i]);
}

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(res, status, obj) {
  setCors(res);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

const server = createServer(async (req, res) => {
  setCors(res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && (req.url === "/" || req.url?.startsWith("/?"))) {
    try {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(entryHtml);
    } catch (e) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(String(e));
    }
    return;
  }

  if (req.method === "GET" && req.url === "/api/health") {
    sendJson(res, 200, { ok: true, mode: "local-git-recorder", port });
    return;
  }

  if (req.method === "POST" && req.url === "/api/decode") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 65536) req.destroy();
    });
    req.on("end", async () => {
      try {
        const parsed = JSON.parse(body || "{}");
        const target = String(parsed.target || "").trim();
        const scope = String(parsed.scope || "").trim();
        const range = String(parsed.range || "").trim();
        if (!target || target.startsWith("-")) {
          sendJson(res, 400, { ok: false, error: "Invalid target repository, PR, or path." });
          return;
        }
        const report = await analyzeTarget(target, { scope, range });
        sendJson(res, 200, { ok: true, report });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: (err && err.message ? err.message : String(err)).slice(0, 1200),
        });
      }
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Agent Blackbox Cockpit HUD running at: http://127.0.0.1:${port}`);
});
