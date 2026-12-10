#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MAX_LINES = 400;

const PURE_DOMAIN_FILES = new Set([
  "src/axioms.mjs",
  "src/ignores.mjs",
  "src/line-diff.mjs",
  "src/rules.mjs",
  "src/sarif.mjs",
]);

function walkMjs(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkMjs(full));
    else if (entry.name.endsWith(".mjs")) results.push(full);
  }
  return results;
}

const files = [
  ...walkMjs(path.join(ROOT, "bin")),
  ...walkMjs(path.join(ROOT, "src")),
].sort();

const violations = [];

for (const abs of files) {
  const rel = path.relative(ROOT, abs).replace(/\\/g, "/");
  const text = fs.readFileSync(abs, "utf8");
  const lines = text.split("\n").length;

  if (lines > MAX_LINES) {
    violations.push(`${rel}: ${lines} lines exceeds hard cap (${MAX_LINES})`);
  }

  const stripped = text.replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``");
  const imports = [...stripped.matchAll(/^import\s+[\s\S]*?from\s+["']([^"']+)["'];?/gm)].map((m) => m[1]);

  const isPureDomain =
    PURE_DOMAIN_FILES.has(rel) ||
    rel.startsWith("src/adapters/") ||
    rel.startsWith("src/guards/") ||
    rel.startsWith("src/reporters/");

  if (isPureDomain) {
    for (const mod of imports) {
      if (mod === "node:fs" || mod === "node:child_process") {
        violations.push(`${rel}: pure domain module must not import ${mod}`);
      }
    }
  }

  if (rel.startsWith("src/") && rel !== "src/git.mjs" && rel !== "src/diff-guard.mjs") {
    if (imports.includes("node:child_process")) {
      violations.push(`${rel}: route Git calls through src/git.mjs instead of importing node:child_process`);
    }
  }

  if (rel === "src/git.mjs") {
    for (const mod of imports) {
      if (mod.includes("adapters/")) {
        violations.push(`${rel}: infrastructure layer must not import language adapter (${mod})`);
      }
    }
  }

  const noStrings = stripped.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
  if (rel.startsWith("src/") && /\bprocess\.exit\s*\(/.test(noStrings)) {
    violations.push(`${rel}: do not call process.exit() inside src/; return an exit code to bin/cupaudit.mjs`);
  }
}


// Verify Single Source of Truth rule registry & constraint mapping completeness
const { RULE_REGISTRY } = await import("../src/rules.mjs");
const { axiomForRule } = await import("../src/axioms.mjs");
for (const [ruleId, meta] of Object.entries(RULE_REGISTRY)) {
  if (!meta.trigger || !meta.guidance || !meta.securitySeverity || !Array.isArray(meta.tags) || meta.tags.length === 0) {
    violations.push(`src/rules.mjs: incomplete metadata for rule ${ruleId}`);
  }
  const axiom = axiomForRule(ruleId);
  if (!axiom || !axiom.id) {
    violations.push(`src/axioms.mjs: rule ${ruleId} is not mapped to any engineering constraint`);
  }
}

if (violations.length > 0) {
  console.error("Architecture check failed:\n" + violations.map((v) => "  - " + v).join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Architecture check passed (${files.length} files verified, max <= ${MAX_LINES} lines).`);
}
