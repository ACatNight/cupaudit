import { PKG_VERSION } from "../version.mjs";

function escapeCell(value) {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

export function formatGithubSummary({
  findings = [],
  errors = [],
  warnings = [],
  testCount = 0,
  sourceCount = 0,
  mode = "working",
  warnOnly = false,
  elapsedMs = null,
  version = PKG_VERSION,
} = {}) {
  const blockCount = warnOnly ? 0 : errors.length;
  const warnCount = warnOnly ? errors.length + warnings.length : warnings.length;
  const statusBadge = blockCount > 0
    ? "BLOCKED"
    : warnCount > 0
      ? "WARNINGS"
      : "PASSED";

  const lines = [
    `## cupaudit v${version} — ${statusBadge}`,
    "",
    `| Metric | Value |`,
    `| --- | --- |`,
    `| Mode | \`${mode}\` |`,
    `| Scanned | ${testCount} test file(s), ${sourceCount} source/manifest file(s) |`,
    `| Blocked | **${blockCount}** |`,
    `| Warnings | **${warnCount}** |`,
  ];

  if (typeof elapsedMs === "number") {
    lines.push(`| Duration | ${elapsedMs}ms |`);
  }

  lines.push("");

  if (findings.length === 0) {
    lines.push("No silent test, source, or governance regressions detected.");
    lines.push("");
    return lines.join("\n");
  }

  lines.push("| Severity | Location | Rule | Detail |");
  lines.push("| :---: | --- | --- | --- |");
  for (const f of findings) {
    const sev = f.severity === "error" && !warnOnly ? "`BLOCK`" : "`WARN`";
    const loc = f.line ? `\`${escapeCell(f.filePath)}:${f.line}\`` : `\`${escapeCell(f.filePath)}\``;
    lines.push(`| ${sev} | ${loc} | \`${escapeCell(f.rule)}\` | ${escapeCell(f.message)} |`);
  }
  lines.push("");
  return lines.join("\n");
}
