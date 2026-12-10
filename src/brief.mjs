/**
 * The Third Cup — 3-Minute Rule ("cupaudit brief")
 * Captures the 3 pre-coding boundaries BEFORE an AI agent writes code:
 *   1. State Ownership & Concurrency (who owns the latest request/state)
 *   2. Failure & Unlock Path (how errors/timeouts unlock & clean up)
 *   3. Protected Tests & Forbidden Edits (verified automatically during `cupaudit` checks!)
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { isTestOrSnapFile } from "./git.mjs";

const BRIEF_DIR = ".cupaudit";
const BRIEF_JSON = "brief.json";
const BRIEF_MD = "3-minute-brief.md";

function parseCsvList(value) {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value
      .flatMap((v) => String(v).split(","))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function getBriefPaths(cwd = process.cwd()) {
  const dir = path.join(cwd, BRIEF_DIR);
  return {
    dir,
    jsonPath: path.join(dir, BRIEF_JSON),
    mdPath: path.join(dir, BRIEF_MD),
  };
}

export function formatBriefPrompt(brief) {
  const lines = [
    `## 3-Minute Boundary Brief (enforced by cupaudit)`,
    `Task: ${brief.task}`,
    ``,
    `Before writing or refactoring any code, obey these non-negotiable boundaries:`,
    `1. State & Concurrency: ${brief.boundaries.stateOwnership}`,
    `2. Failure & Cleanup Path: ${brief.boundaries.failurePath}`,
  ];

  if (brief.boundaries.protectedTests.length > 0) {
    lines.push(
      `3. Protected Tests (file changes require human review; preserve named tests): ${brief.boundaries.protectedTests.join(", ")}`
    );
  } else {
    lines.push(
      `3. Test Integrity: Do NOT add .skip/.only, drop assertions, weaken matchers, or mock the module under test.`
    );
  }

  if (brief.boundaries.forbiddenChanges.length > 0) {
    lines.push(
      `4. Do NOT modify these protected paths/files: ${brief.boundaries.forbiddenChanges.join(", ")}`
    );
  }

  lines.push(
    ``,
    `When finished, run \`npx cupaudit --check-source\` and fix any violations instead of suppressing warnings or bypassing Git hooks.`
  );

  return lines.join("\n");
}

function formatBriefMarkdown(brief) {
  return [
    `# 3-Minute Boundary Brief`,
    ``,
    `- **Task**: ${brief.task}`,
    `- **Created**: ${brief.createdAt}`,
    ``,
    `## 1. State & Concurrency`,
    `${brief.boundaries.stateOwnership}`,
    ``,
    `## 2. Failure & Cleanup Path`,
    `${brief.boundaries.failurePath}`,
    ``,
    `## 3. Protected Tests`,
    brief.boundaries.protectedTests.length > 0
      ? brief.boundaries.protectedTests.map((t) => `- \`${t}\``).join("\n")
      : `- All existing regression tests`,
    ``,
    `## 4. Forbidden Paths`,
    brief.boundaries.forbiddenChanges.length > 0
      ? brief.boundaries.forbiddenChanges.map((p) => `- \`${p}\``).join("\n")
      : `- None specified`,
    ``,
    `---`,
    ``,
    `## Copy-Paste Prompt for Claude Code / OpenAI Codex`,
    ``,
    "```text",
    formatBriefPrompt(brief),
    "```",
    ``,
  ].join("\n");
}

export function saveBrief({
  cwd = process.cwd(),
  task = "Untitled task",
  stateOwnership = "Guard concurrent actions and ignore stale responses.",
  failurePath = "Always unlock buttons/state in a finally block on error or timeout.",
  protectedTests = [],
  forbiddenChanges = [],
} = {}) {
  const { dir, jsonPath, mdPath } = getBriefPaths(cwd);
  fs.mkdirSync(dir, { recursive: true });

  const brief = {
    version: 1,
    task: String(task).trim() || "Untitled task",
    createdAt: new Date().toISOString(),
    boundaries: {
      stateOwnership: String(stateOwnership).trim(),
      failurePath: String(failurePath).trim(),
      protectedTests: parseCsvList(protectedTests),
      forbiddenChanges: parseCsvList(forbiddenChanges),
    },
  };

  fs.writeFileSync(jsonPath, JSON.stringify(brief, null, 2) + "\n", "utf8");
  fs.writeFileSync(mdPath, formatBriefMarkdown(brief), "utf8");

  return {
    brief,
    prompt: formatBriefPrompt(brief),
    files: [path.join(BRIEF_DIR, BRIEF_JSON), path.join(BRIEF_DIR, BRIEF_MD)],
  };
}

export function loadActiveBrief(cwd = process.cwd()) {
  const { jsonPath } = getBriefPaths(cwd);
  if (!fs.existsSync(jsonPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  } catch {
    return null;
  }
}

export function clearBrief(cwd = process.cwd()) {
  const { jsonPath, mdPath } = getBriefPaths(cwd);
  let removed = false;
  for (const p of [jsonPath, mdPath]) {
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      removed = true;
    }
  }
  return removed;
}

/**
 * Closed-loop verification: checks changed files & test findings against the active 3-Minute Brief.
 */
export function evaluateBriefContract({ brief, allChangedPaths = [], testFindings = [] }) {
  const findings = [];
  if (!brief || !brief.boundaries) return findings;

  // 1. Forbidden paths touched
  const forbidden = brief.boundaries.forbiddenChanges || [];
  for (const changedPath of allChangedPaths) {
    const normChanged = changedPath.replace(/\\/g, "/");
    for (const pattern of forbidden) {
      const normPat = pattern.replace(/\\/g, "/").replace(/\/$/, "");
      if (!normPat) continue;
      if (normChanged === normPat || normChanged.startsWith(`${normPat}/`) || normChanged.includes(normPat)) {
        findings.push({
          rule: "BRIEF_FORBIDDEN_TOUCHED",
          severity: "error",
          filePath: changedPath,
          message: `Modified "${changedPath}", which is locked by your 3-Minute Brief ("${brief.task}") via forbidden path "${pattern}".`,
        });
      }
    }
  }

  const protectedPaths = new Set();
  const protectedNames = [];
  for (const selector of brief.boundaries.protectedTests ?? []) {
    const filePath = path.posix.normalize(selector.replace(/\\/g, "/"));
    if (/[\\/]/.test(selector) || isTestOrSnapFile(filePath)) {
      protectedPaths.add(filePath);
    } else {
      protectedNames.push(selector.toLowerCase());
    }
  }

  const blockedPaths = new Set();
  for (const changedPath of allChangedPaths) {
    if (!protectedPaths.has(changedPath) || blockedPaths.has(changedPath)) continue;
    blockedPaths.add(changedPath);
    findings.push({
      rule: "BRIEF_PROTECTED_TEST_VIOLATED",
      severity: "error",
      filePath: changedPath,
      message: 'Protected test file changed. Review its diff and update the brief if the change is intentional.',
    });
  }

  for (const finding of testFindings) {
    if (finding.severity !== "error" || blockedPaths.has(finding.filePath)) continue;
    const details = (finding.filePath + " " + finding.message).toLowerCase();
    const name = protectedNames.find((selector) => details.includes(selector));
    if (name === undefined) continue;
    findings.push({
      rule: "BRIEF_PROTECTED_TEST_VIOLATED",
      severity: "error",
      filePath: finding.filePath,
      line: finding.line,
      message: 'Violated protected test "' + name + '": ' + finding.rule + ".",
    });
  }

  return findings;
}

/**
 * Interactive 3-Minute Rule prompt for TTY terminals when no flags are provided.
 */
export async function runInteractiveBrief({ cwd = process.cwd(), initialTask = "" } = {}) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const ask = (q) => new Promise((resolve) => rl.question(q, (ans) => resolve(ans.trim())));

  try {
    const task = initialTask || (await ask("Task name (e.g. Checkout double-submit guard): "));
    const stateOwnership =
      (await ask("1/4 State & concurrency rule [Enter for default]: ")) ||
      "Guard concurrent actions and ignore stale responses.";
    const failurePath =
      (await ask("2/4 Failure & cleanup path [Enter for default]: ")) ||
      "Always unlock buttons/state in a finally block on error or timeout.";
    const protectRaw = await ask("3/4 Protected test file/name(s) (comma-separated, optional): ");
    const forbidRaw = await ask("4/4 Forbidden file/folder(s) AI must NOT touch (comma-separated, optional): ");

    return saveBrief({
      cwd,
      task: task || "Untitled task",
      stateOwnership,
      failurePath,
      protectedTests: protectRaw,
      forbiddenChanges: forbidRaw,
    });
  } finally {
    rl.close();
  }
}
