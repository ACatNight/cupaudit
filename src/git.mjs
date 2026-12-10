import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TEST_OR_SNAP_PATTERN =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|spec)\.[cm]?[jt]sx?$|\.snap$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.py$)/i;

const SOURCE_OR_MANIFEST_PATTERN =
  /(?:\.[cm]?[jt]sx?$|\.py$|\.go$|(?:^|\/)package\.json$|(?:^|\/)requirements[^/]*\.txt$|(?:^|\/)(?:vitest|jest)\.config\.[cm]?[jt]s$|(?:^|\/)(?:pytest\.ini|pyproject\.toml|setup\.cfg)$)/i;

const MAX_UNTRACKED_BYTES = 1024 * 1024; // 1 MB safety cap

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
  return SOURCE_OR_MANIFEST_PATTERN.test(filePath) && !isTestOrSnapFile(filePath);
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

  const raw = runGit([...diffArgs, "-z"], cwd);
  const testFiles = [];
  const sourceFiles = [];
  const allChangedPaths = [];
  const seenPaths = new Set();

  if (raw) {
    const fields = raw.split("\0");
    for (let index = 0; index < fields.length - 1;) {
      const status = fields[index++][0];
      const oldPath = fields[index++];
      const filePath = status === "R" || status === "C" ? fields[index++] : oldPath;
      if (!filePath) continue;

      seenPaths.add(filePath);
      allChangedPaths.push(filePath);
      if (status === "R") allChangedPaths.push(oldPath);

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
  }

  // In working mode, also include newly created untracked files (excluding .gitignore & .cupaudit/)
  if (mode === "working") {
    const untrackedRaw = runGit(["ls-files", "--others", "--exclude-standard", "-z"], cwd);
    if (untrackedRaw) {
      for (const clean of untrackedRaw.split("\0")) {
        if (!clean || seenPaths.has(clean)) continue;
        if (clean.startsWith(".cupaudit/") || clean.startsWith(".codex/") || clean.startsWith(".claude/")) {
          continue;
        }
        seenPaths.add(clean);
        allChangedPaths.push(clean);

        const isTest = isTestOrSnapFile(clean);
        const isSrc = includeSource && isSourceFile(clean);
        if (!isTest && !isSrc) continue;

        const abs = path.resolve(cwd, clean);
        if (!fs.existsSync(abs)) continue;
        const stat = fs.statSync(abs);
        if (!stat.isFile() || stat.size > MAX_UNTRACKED_BYTES) continue;

        const entry = {
          filePath: clean,
          status: "A",
          beforeSource: "",
          afterSource: fs.readFileSync(abs, "utf8"),
        };
        if (isTest) testFiles.push(entry);
        else if (isSrc) sourceFiles.push(entry);
      }
    }
  }

  return { testFiles, sourceFiles, allChangedPaths };
}
