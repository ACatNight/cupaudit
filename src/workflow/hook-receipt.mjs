import fs from "node:fs";
import path from "node:path";
import { tryRunGit } from "../core/git.mjs";

export const RECEIPT_FILENAME = "cupaudit-last-hook.json";

export function resolveReceiptPath(cwd) {
  const abs = tryRunGit(["rev-parse", "--path-format=absolute", "--git-path", RECEIPT_FILENAME], cwd, { timeout: 3000 });
  if (abs) return abs.trim();
  const gitDir = tryRunGit(["rev-parse", "--git-dir"], cwd, { timeout: 3000 });
  if (!gitDir) return null;
  return path.resolve(cwd, gitDir.trim(), RECEIPT_FILENAME);
}

export function recordHookReceipt(cwd, entry) {
  try {
    const filePath = resolveReceiptPath(cwd);
    if (!filePath) return false;
    const payload = {
      version: 1,
      agent: entry.agent || null,
      event: entry.event || "hook",
      completed: Boolean(entry.completed),
      outcome: entry.outcome || "passed",
      errors: Number.isFinite(entry.errors) ? entry.errors : 0,
      warnings: Number.isFinite(entry.warnings) ? entry.warnings : 0,
      checkedTestFiles: Number.isFinite(entry.checkedTestFiles) ? entry.checkedTestFiles : 0,
      checkedSourceFiles: Number.isFinite(entry.checkedSourceFiles) ? entry.checkedSourceFiles : 0,
      elapsedMs: Number.isFinite(entry.elapsedMs) ? entry.elapsedMs : 0,
      detail: entry.detail || null,
      timestamp: entry.timestamp || new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

export function readHookReceipt(cwd) {
  try {
    const filePath = resolveReceiptPath(cwd);
    if (!filePath || !fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.event !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function formatHookReceiptDetail(receipt) {
  if (!receipt) {
    return "No hook run recorded yet (trust hooks in /hooks, trigger an edit, then re-run cupaudit doctor)";
  }
  const agent = receipt.agent ? `[${receipt.agent}] ` : "";
  const status = receipt.completed ? "completed" : "incomplete";
  const outcome = receipt.outcome || "unknown";
  let summary;
  if (!receipt.completed && receipt.detail) {
    summary = receipt.detail;
  } else {
    const errs = `${receipt.errors ?? 0} error${receipt.errors === 1 ? "" : "s"}`;
    const warns = `${receipt.warnings ?? 0} warning${receipt.warnings === 1 ? "" : "s"}`;
    const ms = typeof receipt.elapsedMs === "number" ? `, ${receipt.elapsedMs}ms` : "";
    summary = `${errs}, ${warns}${ms}`;
  }
  const ts = typeof receipt.timestamp === "string"
    ? ` at ${receipt.timestamp.replace(/\.\d{3}Z$/, "Z")}`
    : "";
  return `${agent}${receipt.event} ${status}: ${outcome} (${summary})${ts}`;
}
