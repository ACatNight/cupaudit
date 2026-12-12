#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const PINNED_PKG = "cupaudit@1.2.5";
const cwd = fileURLToPath(new URL("../../", import.meta.url));
const [event, ...options] = process.argv.slice(2);
const startedAt = Date.now();
const deadline = startedAt + 24_000;
const warnOnly = options.includes("--warn-only") || options.includes("--no-fail");
const args = ["--hook", "--check-source"];
if (warnOnly) args.push("--warn-only");
const env = {
  ...process.env,
  CUPAUDIT_STOP_ACTIVE: "",
  CUPAUDIT_HOOK_EVENT: event === "Stop" ? "Stop" : "PostToolUse",
  CUPAUDIT_HOOK_AGENT: path.basename(path.dirname(path.dirname(fileURLToPath(import.meta.url)))).slice(1),
};
if (!process.stdin.isTTY) {
  try {
    if (JSON.parse(fs.readFileSync(0, "utf8")).stop_hook_active) env.CUPAUDIT_STOP_ACTIVE = "1";
  } catch {
    if (env.CUPAUDIT_DEBUG) console.error("[cupaudit] No valid hook payload.");
  }
}
let completed = false;
let lastFailure = "";
function run(command, argv, shim = false) {
  const result = spawnSync(command, argv, {
    cwd, env, encoding: "utf8", windowsHide: true,
    shell: shim && process.platform === "win32",
    timeout: Math.max(1, deadline - Date.now()),
  });
  if (result.status === 0 || result.status === 2) {
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.status;
    completed = true;
    return true;
  }
  const reason = result.error?.code ?? (result.signal ? "signal " + result.signal : "exit " + result.status);
  if (result.error?.code !== "ENOENT" && result.status !== 127 && result.status !== 9009) {
    lastFailure = reason;
    if (env.CUPAUDIT_DEBUG) console.error("[cupaudit] Hook runner failed:", reason);
  } else if (!lastFailure) {
    lastFailure = reason;
  }
  return false;
}
const installed = path.join(cwd, "node_modules/cupaudit/bin/cupaudit.mjs");
const self = path.join(cwd, "bin/cupaudit.mjs");
try {
  if (fs.existsSync(installed)) {
    run(process.execPath, [installed, ...args]);
  } else if (fs.existsSync(self) &&
    JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8")).name === "cupaudit") {
    run(process.execPath, [self, ...args]);
  } else if (!run("cupaudit", args, true) &&
    !run("npx", ["--offline", "--yes", PINNED_PKG, ...args], true) && Date.now() < deadline) {
    run("npx", ["--yes", PINNED_PKG, ...args], true);
  }
} catch (error) {
  lastFailure = error.message;
  if (env.CUPAUDIT_DEBUG) console.error("[cupaudit] Hook runner failed:", error.message);
}
if (!completed) {
  const detail = lastFailure || "cupaudit runner did not complete";
  const failOpen = warnOnly || env.CUPAUDIT_FAIL_OPEN === "1";
  try {
    const gitPath = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-path", "cupaudit-last-hook.json"], {
      cwd, encoding: "utf8", windowsHide: true, timeout: 3000,
    });
    const receiptPath = gitPath.status === 0 && gitPath.stdout.trim() ? gitPath.stdout.trim() : null;
    if (receiptPath) {
      fs.writeFileSync(receiptPath, JSON.stringify({
        version: 1,
        agent: env.CUPAUDIT_HOOK_AGENT || null,
        event: env.CUPAUDIT_HOOK_EVENT,
        completed: false,
        outcome: failOpen ? "warn" : "blocked",
        errors: 0,
        warnings: 0,
        checkedTestFiles: 0,
        checkedSourceFiles: 0,
        elapsedMs: Date.now() - startedAt,
        detail,
        timestamp: new Date().toISOString(),
      }, null, 2) + "\n", "utf8");
    }
  } catch {
    if (env.CUPAUDIT_DEBUG) console.error("[cupaudit] Failed to write incomplete hook receipt.");
  }
  if (failOpen) {
    process.stderr.write(`[cupaudit] Warning: audit runner failed (${detail}); continuing due to warn-only / CUPAUDIT_FAIL_OPEN=1.\n`);
  } else {
    process.stderr.write(`[cupaudit] Blocked (fail-closed): audit runner failed or timed out (${detail}). Set CUPAUDIT_FAIL_OPEN=1 to bypass.\n`);
    process.exitCode = 2;
  }
}
