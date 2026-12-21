import { readFileSync, writeFileSync } from "node:fs";
import { renderHtmlReport } from "./render.mjs";

const report = JSON.parse(readFileSync(new URL("./example-report.json", import.meta.url), "utf8"));
const html = renderHtmlReport(report, { sample: true });
writeFileSync(new URL("../index.html", import.meta.url), html);
writeFileSync(new URL("../sample.html", import.meta.url), html);
