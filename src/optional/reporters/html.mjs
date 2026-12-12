import { axiomForRule } from "../axioms.mjs";
import { redactSecrets } from "../../core/guards/code.mjs";
import { RULE_REGISTRY } from "../../core/rules.mjs";
import { PKG_VERSION } from "../../workflow/version.mjs";

function escHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getSnippet(sourceMap, filePath, line) {
  if (!sourceMap || !line || line < 1 || !sourceMap.has(filePath)) return "";
  const lines = sourceMap.get(filePath).split(/\r?\n/);
  const raw = lines[line - 1];
  return typeof raw === "string" ? redactSecrets(raw.trim()) : "";
}

function groupFindings(findings) {
  const map = new Map();
  for (const f of findings) {
    const key = f.filePath || "(repository)";
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(f);
  }
  return map;
}

export function formatHtmlReport({
  findings = [],
  errors = [],
  warnings = [],
  testCount = 0,
  sourceCount = 0,
  mode = "working",
  warnOnly = false,
  activeBrief = null,
  sourceMap = null,
  elapsedMs = null,
  version = PKG_VERSION,
} = {}) {
  const blockCount = warnOnly ? 0 : errors.length;
  const warnCount = warnOnly ? errors.length + warnings.length : warnings.length;
  const status = blockCount > 0 ? "BLOCKED" : warnCount > 0 ? "WARNINGS" : "PASSED";
  const statusClass = blockCount > 0 ? "status-block" : warnCount > 0 ? "status-warn" : "status-pass";
  const groups = groupFindings(findings);

  const groupHtml = findings.length === 0
    ? `<section class="empty-card"><h2>All Clear</h2><p>No silent test, source, or governance regressions detected across ${testCount} test file(s) and ${sourceCount} source/manifest file(s).</p></section>`
    : [...groups.entries()].map(([filePath, items]) => {
      const cards = items.map((f) => {
        const isBlock = f.severity === "error" && !warnOnly;
        const badgeClass = isBlock ? "badge-block" : "badge-warn";
        const badgeLabel = isBlock ? "BLOCK" : "WARN";
        const meta = RULE_REGISTRY[f.rule];
        const axiom = axiomForRule(f.rule);
        const snippet = getSnippet(sourceMap, f.filePath, f.line);
        const codeHtml = snippet
          ? `<pre class="code-frame"><span class="ln">${escHtml(f.line)}</span><code>${escHtml(snippet)}</code></pre>`
          : "";
        const guidanceHtml = meta?.guidance
          ? `<p class="guidance"><strong>Guidance:</strong> ${escHtml(meta.guidance)}</p>`
          : "";
        return `<article class="finding">
  <div class="finding-head">
    <span class="badge ${badgeClass}">${badgeLabel}</span>
    <code class="rule-id">${escHtml(f.rule)}</code>
    ${f.line ? `<span class="loc">line ${escHtml(f.line)}</span>` : ""}
    ${axiom?.id ? `<span class="constraint">${escHtml(axiom.id)}</span>` : ""}
  </div>
  <p class="msg">${escHtml(f.message)}</p>
  ${codeHtml}
  ${guidanceHtml}
</article>`;
      }).join("\n");
      return `<details class="file-group" open>
  <summary><span class="file-name">${escHtml(filePath)}</span><span class="file-count">${items.length} finding${items.length === 1 ? "" : "s"}</span></summary>
  <div class="file-body">${cards}</div>
</details>`;
    }).join("\n");

  const briefHtml = activeBrief
    ? `<section class="brief-bar"><strong>Active 3-Minute Brief:</strong> ${escHtml(activeBrief.task)} · <span>State: ${escHtml(activeBrief.boundaries.stateOwnership)}</span></section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>cupaudit v${escHtml(version)} Audit Report</title>
<style>
  :root { --bg:#141414; --panel:#1d1d1d; --border:#2e2a26; --text:#ece7e1; --muted:#9b9288; --brand:#d4955e; --red:#ef6b6b; --yellow:#e6b450; --green:#57c785; }
  * { box-sizing:border-box; }
  body { margin:0; padding:32px 20px; background:var(--bg); color:var(--text); font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
  .wrap { max-width:960px; margin:0 auto; }
  header { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; padding-bottom:20px; border-bottom:1px solid var(--border); }
  h1 { margin:0; font-size:22px; letter-spacing:-0.02em; }
  h1 span { color:var(--brand); }
  .meta { color:var(--muted); font-size:13px; }
  .pill { padding:4px 12px; border-radius:999px; font-weight:700; font-size:12px; letter-spacing:0.06em; }
  .status-pass { background:rgba(87,199,133,.15); color:var(--green); border:1px solid rgba(87,199,133,.4); }
  .status-warn { background:rgba(230,180,80,.15); color:var(--yellow); border:1px solid rgba(230,180,80,.4); }
  .status-block { background:rgba(239,107,107,.15); color:var(--red); border:1px solid rgba(239,107,107,.4); }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin:20px 0 24px; }
  .kpi { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:14px 16px; }
  .kpi .label { color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:0.05em; }
  .kpi .val { font-size:24px; font-weight:700; margin-top:4px; }
  .kpi.block .val { color:var(--red); } .kpi.warn .val { color:var(--yellow); } .kpi.brand .val { color:var(--brand); }
  .brief-bar { background:rgba(212,149,94,.08); border:1px solid rgba(212,149,94,.3); border-radius:8px; padding:10px 14px; margin-bottom:18px; font-size:13px; }
  .file-group { background:var(--panel); border:1px solid var(--border); border-radius:10px; margin-bottom:14px; overflow:hidden; }
  .file-group summary { cursor:pointer; padding:12px 16px; display:flex; justify-content:space-between; align-items:center; font-weight:600; background:#23201d; }
  .file-count { color:var(--muted); font-size:12px; font-weight:500; }
  .file-body { padding:12px 16px; display:flex; flex-direction:column; gap:12px; }
  .finding { padding:12px; border:1px solid var(--border); border-radius:8px; background:#181715; }
  .finding-head { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
  .badge { font-size:11px; font-weight:700; padding:2px 7px; border-radius:4px; }
  .badge-block { background:rgba(239,107,107,.18); color:var(--red); }
  .badge-warn { background:rgba(230,180,80,.18); color:var(--yellow); }
  .rule-id { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--brand); font-weight:600; }
  .loc, .constraint { font-size:12px; color:var(--muted); background:#25221f; padding:1px 6px; border-radius:4px; }
  .msg { margin:8px 0 6px; }
  .code-frame { margin:6px 0; padding:8px 10px; background:#111; border-left:3px solid var(--brand); border-radius:4px; overflow-x:auto; font:12.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; }
  .code-frame .ln { color:var(--muted); margin-right:12px; user-select:none; }
  .guidance { margin:6px 0 0; font-size:12.5px; color:var(--muted); }
  .empty-card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:28px; text-align:center; }
  .empty-card h2 { margin:0 0 8px; color:var(--green); }
  footer { margin-top:28px; color:var(--muted); font-size:12px; text-align:center; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1><span>cupaudit</span> Audit Report</h1>
      <div class="meta">v${escHtml(version)} · mode: ${escHtml(mode)}${typeof elapsedMs === "number" ? ` · ${elapsedMs}ms` : ""}</div>
    </div>
    <span class="pill ${statusClass}">${status}</span>
  </header>
  <section class="kpis">
    <div class="kpi block"><div class="label">Blocked</div><div class="val">${blockCount}</div></div>
    <div class="kpi warn"><div class="label">Warnings</div><div class="val">${warnCount}</div></div>
    <div class="kpi brand"><div class="label">Test Files</div><div class="val">${testCount}</div></div>
    <div class="kpi"><div class="label">Source / Manifest</div><div class="val">${sourceCount}</div></div>
  </section>
  ${briefHtml}
  ${groupHtml}
  <footer>Generated locally by cupaudit v${escHtml(version)} · zero dependencies · zero tokens</footer>
</div>
</body>
</html>
`;
}
