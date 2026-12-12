import { theme } from "../theme.mjs";
import { redactSecrets } from "../../core/guards/code.mjs";

function groupByFile(findings) {
  const groups = new Map();
  for (const f of findings) {
    const key = f.filePath || "(repository)";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  return groups;
}

function sourceSnippet(sourceMap, filePath, line) {
  if (!sourceMap || !line || line < 1 || !sourceMap.has(filePath)) return null;
  const lines = sourceMap.get(filePath).split(/\r?\n/);
  const raw = lines[line - 1];
  if (typeof raw !== "string") return null;
  const trimmed = redactSecrets(raw.trim());
  if (!trimmed) return null;
  return trimmed.length > 96 ? trimmed.slice(0, 93) + "..." : trimmed;
}

export function formatDoctorReport(report, stream = process.stdout) {
  const { GREEN, RED, DIM, BOLD, RESET, ok, fail } = theme(stream);
  const pad = Math.max(...report.map((r) => r.name.length), 12);
  return report
    .map(({ name, ok: passed, detail }) => {
      const icon = passed ? `${GREEN}${ok}${RESET}` : `${RED}${fail}${RESET}`;
      return `  ${icon} ${BOLD}${name.padEnd(pad)}${RESET}  ${DIM}${detail}${RESET}`;
    })
    .join("\n");
}

export function formatPassSummary({ testCount, sourceCount, activeBrief, elapsedMs, mode = "", stream = process.stdout }) {
  const { GREEN, BRAND, DIM, BOLD, RESET, ok, dot } = theme(stream);
  const parts = [`${testCount} test`, `${sourceCount} source/manifest`];
  if (activeBrief) parts.push(`brief "${activeBrief.task}" honored`);
  if (typeof elapsedMs === "number") parts.push(`${elapsedMs}ms`);
  const line = `${GREEN}${ok}${RESET} ${BOLD}${BRAND}cupaudit${RESET} passed ${DIM}${dot} ${parts.join(` ${dot} `)}${RESET}`;
  if (testCount === 0 && sourceCount === 0 && mode === "working") {
    return `${line}\n${DIM}  No uncommitted changes found. Try: npx cupaudit --base HEAD~10 --check-source --warn-only${RESET}`;
  }
  return line;
}

function escapeWorkflowMessage(value) {
  return String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeWorkflowProperty(value) {
  return escapeWorkflowMessage(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export function formatGithubAnnotations(findings, warnOnly = false) {
  return findings.map(({ filePath, line, rule, severity, message }) => {
    const command = severity === "error" && !warnOnly ? "error" : "warning";
    const properties = [];
    if (filePath) {
      properties.push("file=" + escapeWorkflowProperty(filePath));
      if (Number.isInteger(line) && line > 0) properties.push("line=" + line);
    }
    properties.push("title=" + escapeWorkflowProperty("cupaudit (" + rule + ")"));
    return "::" + command + " " + properties.join(",") + "::" + escapeWorkflowMessage(message);
  }).join("\n");
}

export function formatFindingsReport({
  findings,
  errors,
  warnings,
  testCount,
  sourceCount,
  mode,
  warnOnly,
  activeBrief,
  sourceMap,
  elapsedMs,
  stream = process.stdout,
  plain = false,
}) {
  const { RED, YELLOW, BRAND, DIM, BOLD, RESET, fail, warn, dot } = theme(stream, plain);
  const lines = [];
  const totalFiles = testCount + sourceCount;

  lines.push("");
  lines.push(`${BOLD}${BRAND}cupaudit${RESET} ${DIM}${dot} ${mode} mode ${dot} ${testCount} test, ${sourceCount} source/manifest${RESET}`);
  lines.push("");

  const groups = groupByFile(findings);
  for (const [filePath, items] of groups) {
    lines.push(`  ${BOLD}${filePath}${RESET}`);
    for (const f of items) {
      const isBlock = f.severity === "error" && !warnOnly;
      const badge = isBlock ? `${RED}[BLOCK]${RESET}` : `${YELLOW}[WARN] ${RESET}`;
      const loc = f.line ? `${f.filePath}:${f.line}` : f.filePath;
      lines.push(`    ${badge} ${BOLD}${loc}${RESET} ${DIM}(${f.rule})${RESET}`);
      lines.push(`            ${f.message}`);
      const snippet = sourceSnippet(sourceMap, f.filePath, f.line);
      if (snippet) {
        const num = String(f.line).padStart(4, " ");
        lines.push(`            ${DIM}${num} │ ${snippet}${RESET}`);
      }
    }
    lines.push("");
  }

  if (activeBrief) {
    lines.push(`  ${YELLOW}Active Brief ("${activeBrief.task}"):${RESET}`);
    lines.push(`    ${DIM}State:${RESET}   ${activeBrief.boundaries.stateOwnership}`);
    lines.push(`    ${DIM}Failure:${RESET} ${activeBrief.boundaries.failurePath}`);
    lines.push("");
  }

  const blockCount = warnOnly ? 0 : errors.length;
  const warnCount = warnOnly ? errors.length + warnings.length : warnings.length;
  const leadIcon = blockCount > 0 ? `${RED}${fail}${RESET}` : `${YELLOW}${warn}${RESET}`;
  const summaryParts = [];
  if (blockCount > 0) summaryParts.push(`${RED}${BOLD}${blockCount} blocked${RESET}`);
  if (warnCount > 0) summaryParts.push(`${YELLOW}${warnCount} warning${warnCount === 1 ? "" : "s"}${RESET}`);
  summaryParts.push(`${DIM}${totalFiles} file${totalFiles === 1 ? "" : "s"}${RESET}`);
  if (typeof elapsedMs === "number") summaryParts.push(`${DIM}${elapsedMs}ms${RESET}`);

  lines.push(`  ${leadIcon} ${summaryParts.join(` ${DIM}${dot}${RESET} `)}`);
  const sampleRule = findings[0]?.rule || "NEW_SKIP_ADDED";
  lines.push(`  ${DIM}Run 'cupaudit --explain ${sampleRule}' for guidance, or add '// allow-test-change: <reason>'.${RESET}`);
  if (plain && blockCount > 0) {
    lines.push("  If the requirement conflicts with existing tests and cannot be solved cleanly, STOP and explain the conflict to the user instead of weakening or bypassing tests.");
  }
  lines.push("");
  return lines.join("\n");
}
