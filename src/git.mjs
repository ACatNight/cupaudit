import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TEST_OR_SNAP_PATTERN =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|\.snap$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.py$)/i;

const JS_SOURCE_PATTERN = /\.[cm]?[jt]sx?$/i;

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return "";
  }
}

export function isTestOrSnapFile(filePath) {
  return TEST_OR_SNAP_PATTERN.test(filePath);
}

export function isSourceFile(filePath) {
  return JS_SOURCE_PATTERN.test(filePath) && !isTestOrSnapFile(filePath);
}

export function collectChangedFiles({
  cwd = process.cwd(),
  mode = "working",
  base = "main",
  includeSource = false,
} = {}) {
  let diffArgs;
  if (mode === "staged") {
    diffArgs = ["diff", "--cached", "--name-status"];
  } else if (mode === "base") {
    diffArgs = ["diff", "--name-status", `${base}...HEAD`];
  } else {
    diffArgs = ["diff", "--name-status", "HEAD"];
  }

  const raw = runGit(diffArgs, cwd).trim();
  if (!raw) return { testFiles: [], sourceFiles: [] };

  const testFiles = [];
  const sourceFiles = [];

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    const status = parts[0].trim()[0];
    const filePath = status === "R" ? parts[2] : parts[1];
    const oldPath = parts[1];
    if (!filePath) continue;

    const isTest = isTestOrSnapFile(filePath);
    const isSrc = includeSource && isSourceFile(filePath);
    if (!isTest && !isSrc) continue;

    let beforeSource = "";
    if (status !== "A") {
      const ref = mode === "base" ? base : "HEAD";
      beforeSource = runGit(["show", `${ref}:${oldPath}`], cwd);
    }

    let afterSource = "";
    if (status !== "D") {
      if (mode === "staged") {
        afterSource = runGit(["show", `:${filePath}`], cwd);
      } else if (mode === "base") {
        afterSource = runGit(["show", `HEAD:${filePath}`], cwd);
      } else {
        const abs = path.resolve(cwd, filePath);
        afterSource = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
      }
    }

    const entry = { filePath, status, beforeSource, afterSource };
    if (isTest) testFiles.push(entry);
    else if (isSrc) sourceFiles.push(entry);
  }

  return { testFiles, sourceFiles };
}
