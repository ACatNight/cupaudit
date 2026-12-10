/**
 * The Third Cup — 3-Minute Rule ("cupaudit brief")
 * Captures the 3 pre-coding boundaries BEFORE an AI agent writes code:
 *   1. State Ownership & Concurrency (who owns the latest request/state)
 *   2. Failure & Unlock Path (how errors/timeouts unlock & clean up)
 *   3. Protected Tests & Forbidden Edits (verified automatically during `cupaudit` checks!)
 */
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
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

const DEFAULT_FAILURE = "Handle errors, timeouts and retries explicitly. Release locks and transient state on every exit path.";
const normalizePath = (name) => path.posix.normalize(name.replace(/\\/g, "/"));

function projectFile(cwd, rel) {
  if (rel === "." || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel) ||
      /^[a-z]:/i.test(rel)) return null;
  try {
    const file = fs.realpathSync(path.join(cwd, rel));
    const local = path.relative(fs.realpathSync(cwd), file);
    return (local && local !== ".." && !local.startsWith(".." + path.sep) &&
      !path.isAbsolute(local) && fs.statSync(file).isFile()) ? file : null;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
    throw error;
  }
}

function fileHash(cwd, rel, mode = "working") {
  let data;
  if (mode === "working") {
    const file = projectFile(cwd, rel);
    if (!file) return null;
    data = fs.readFileSync(file);
  } else {
    try {
      data = execFileSync("git", ["show", (mode === "staged" ? ":" : "HEAD:") + rel], {
        cwd, stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      if (error.status === 128) return null;
      throw error;
    }
  }
  return createHash("sha256").update(data).digest("hex");
}

function parseMaxFiles(value) {
  if (value === undefined || value === null || value === "") return null;
  const count = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(count) || count < 1) {
    throw new Error("--max-files requires a positive integer");
  }
  return count;
}

export function formatBriefPrompt(brief) {
  const { protectedTests, forbiddenChanges, maxFiles, failurePath, stateOwnership } = brief.boundaries;
  return [
    "## 3-Minute Boundary Brief (enforced by cupaudit)",
    "Task: " + brief.task,
    "",
    "1. Lock the Judge. Preserve " + (protectedTests.join(", ") || "existing regression tests") + ".",
    "2. Lock the Blast Radius. Forbidden paths: " + (forbiddenChanges.join(", ") || "none") +
      ". Changed file limit: " + (maxFiles ?? "none") + ".",
    "3. Lock the Failure Path. " + failurePath,
    "State & Concurrency: " + stateOwnership,
    "",
    "When finished, run npx cupaudit --check-source and resolve findings before merging.",
  ].join("\n");
}

function writeBrief(cwd, brief) {
  const { dir, jsonPath, mdPath } = getBriefPaths(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const prompt = formatBriefPrompt(brief);
  fs.writeFileSync(mdPath, prompt + "\n", "utf8");
  const temporary = jsonPath + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(brief, null, 2) + "\n", "utf8");
    fs.renameSync(temporary, jsonPath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return prompt;
}

export function saveBrief({
  cwd = process.cwd(),
  task = "Untitled task",
  stateOwnership = "Guard concurrent actions and ignore stale responses.",
  failurePath = DEFAULT_FAILURE,
  protectedTests = [],
  forbiddenChanges = [],
  maxFiles,
} = {}) {
  const selectors = parseCsvList(protectedTests);
  const protectedFileHashes = Object.create(null);
  for (const selector of selectors) {
    const rel = normalizePath(selector);
    if (!isTestOrSnapFile(rel)) continue;
    const hash = fileHash(cwd, rel);
    if (hash) protectedFileHashes[rel] = hash;
  }
  const brief = {
    version: 2,
    task: String(task).trim() || "Untitled task",
    createdAt: new Date().toISOString(),
    boundaries: {
      stateOwnership: String(stateOwnership).trim(),
      failurePath: String(failurePath).trim(),
      protectedTests: selectors,
      protectedFileHashes,
      maxFiles: parseMaxFiles(maxFiles),
      forbiddenChanges: parseCsvList(forbiddenChanges),
    },
  };

  const prompt = writeBrief(cwd, brief);

  return {
    brief,
    prompt,
    files: [path.join(BRIEF_DIR, BRIEF_JSON), path.join(BRIEF_DIR, BRIEF_MD)],
  };
}

export function loadActiveBrief(cwd = process.cwd()) {
  const { jsonPath } = getBriefPaths(cwd);
  try {
    const brief = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const boundaries = brief?.boundaries;
    const hashes = boundaries?.protectedFileHashes;
    const validList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
    if (![1, 2].includes(brief?.version) || typeof brief.task !== "string" ||
        !validList(boundaries?.protectedTests) || !validList(boundaries?.forbiddenChanges) ||
        (brief.version === 2 && (!hashes || typeof hashes !== "object" || Array.isArray(hashes) ||
          !Object.values(hashes).every((hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)) ||
          (boundaries.maxFiles !== null &&
            (!Number.isSafeInteger(boundaries.maxFiles) || boundaries.maxFiles < 1))))) {
      throw new Error("Invalid Brief version or boundaries");
    }
    return brief;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error("Invalid .cupaudit/brief.json: " + error.message);
  }
}

export function approveProtectedFile(cwd, target, mode) {
  const brief = loadActiveBrief(cwd);
  const file = normalizePath(target);
  const hashes = brief?.boundaries?.protectedFileHashes;
  if (!hashes || !Object.hasOwn(hashes, file)) throw new Error("File is not SHA-256 locked: " + file);
  const hash = fileHash(cwd, file, mode);
  if (!hash) throw new Error("Protected file is missing: " + file);
  hashes[file] = hash;
  writeBrief(cwd, brief);
  return file;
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
export function evaluateBriefContract({ cwd = process.cwd(), mode, brief, allChangedPaths = [], testFindings = [] }) {
  const findings = [];
  if (!brief || !brief.boundaries) return findings;

  const hashes = brief.boundaries.protectedFileHashes ?? {};
  for (const [filePath, hash] of Object.entries(hashes)) {
    if (fileHash(cwd, filePath, mode) === hash) continue;
    findings.push({
      rule: "BRIEF_PROTECTED_FILE_TAMPERED",
      severity: "error",
      filePath,
      message: "Protected test content changed or is missing. Restore it or approve its fingerprint after review.",
    });
  }
  const changed = new Set(allChangedPaths.map(normalizePath));
  const count = [...changed].filter((file) => !file.startsWith(BRIEF_DIR + "/")).length;
  if (brief.boundaries.maxFiles && count > brief.boundaries.maxFiles) {
    findings.push({
      rule: "BRIEF_BLAST_RADIUS_EXCEEDED",
      severity: "error",
      filePath: BRIEF_DIR + "/" + BRIEF_JSON,
      message: count + " files changed. The Brief permits " + brief.boundaries.maxFiles + ".",
    });
  }

  // 1. Forbidden paths touched
  const forbidden = brief.boundaries.forbiddenChanges || [];
  for (const changedPath of changed) {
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
    if (Object.hasOwn(hashes, filePath)) continue;
    if (/[\\/]/.test(selector) || isTestOrSnapFile(filePath)) {
      protectedPaths.add(filePath);
    } else {
      protectedNames.push(selector.toLowerCase());
    }
  }

  const blockedPaths = new Set();
  for (const changedPath of changed) {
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
      (await ask("State & concurrency rule [Enter for default]: ")) ||
      "Guard concurrent actions and ignore stale responses.";
    const failurePath =
      (await ask("Lock the Failure Path. Failure & cleanup path [Enter for default]: ")) ||
      DEFAULT_FAILURE;
    const protectRaw = await ask("Lock the Judge. Protected test file/name(s) (comma-separated, optional): ");
    const forbidRaw = await ask("Lock the Blast Radius. Forbidden file/folder(s) AI must NOT touch (comma-separated, optional): ");

    const maxFiles = await ask("Maximum changed files [Enter for no limit]: ");
    return saveBrief({
      cwd,
      task: task || "Untitled task",
      stateOwnership,
      failurePath,
      protectedTests: protectRaw,
      forbiddenChanges: forbidRaw,
      maxFiles,
    });
  } finally {
    rl.close();
  }
}
