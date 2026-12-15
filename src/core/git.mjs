import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TEST_OR_SNAP_PATTERN =
  /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:test|spec)\.[cm]?[jt]sx?$|\.snap$|(?:^|\/)__tests__\/.*\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.py$|_test\.go$|(?:^|\/)tests\/.*\.rs$|_test\.rs$|(?:Test|Tests|Spec)\.(?:java|kt)$|(?:^|\/)src\/test\/.*\.(?:java|kt)$)/i;
const LEGACY_JS_TEST_DIR_PATTERN = /(?:^|\/)(?:test|tests|test-d)\/.*\.[cm]?[jt]sx?$/i;
const LEGACY_JS_NON_TEST_SUBDIR = /(?:^|\/)(?:fixtures?|helpers?|mocks?|stubs?|support|utils?|data|setup|config|__fixtures__|__mocks__|shared|common)\//i;

const SOURCE_OR_MANIFEST_PATTERN =
  /(?:\.[cm]?[jt]sx?$|\.py$|\.(?:go|rs|java|kt)$|(?:^|\/)(?:go\.mod|Cargo\.toml)$|(?:^|\/)package\.json$|(?:^|\/)requirements[^/]*\.txt$|(?:^|\/)(?:vitest|jest)\.config\.[cm]?[jt]s$|(?:^|\/)(?:pytest\.ini|pyproject\.toml|setup\.cfg)$)/i;

const MAX_UNTRACKED_BYTES = 1024 * 1024; // 1 MB safety cap

const DEFAULT_IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  ".cupaudit",
  ".codex",
  ".claude",
  ".rollup.cache",
  ".parcel-cache",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
]);

export function isDefaultIgnoredPath(filePath) {
  return String(filePath || "").replace(/\\/g, "/").split("/").some((seg) => DEFAULT_IGNORED_DIRS.has(seg));
}

function compileIgnoreRule(rawLine) {
  const trimmed = rawLine.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed.startsWith("#")) return null;
  const dirOnly = trimmed.endsWith("/");
  const clean = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
  if (!clean) return null;
  const escaped = clean
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "::DS::")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/::DS::/g, ".*");
  const prefix = trimmed.startsWith("/") || clean.includes("/") ? "^" : "(?:^|/)";
  const suffix = dirOnly ? "(?:/|$)" : "(?:/.*|$)";
  return new RegExp(prefix + escaped + suffix);
}

export function loadCupauditIgnore(cwd = process.cwd()) {
  const ignorePath = path.join(cwd, ".cupauditignore");
  if (!fs.existsSync(ignorePath)) return [];
  try {
    return fs.readFileSync(ignorePath, "utf8").split(/\r?\n/).map(compileIgnoreRule).filter(Boolean);
  } catch {
    return [];
  }
}

export function isIgnoredPath(filePath, customRules = []) {
  const norm = String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm) return false;
  if (isDefaultIgnoredPath(norm)) return true;
  return customRules.some((re) => re.test(norm));
}

export function runGit(args, cwd, { missing = false, encoding = "utf8", timeout } = {}) {
  try {
    const opts = { cwd, stdio: ["ignore", "pipe", "pipe"] };
    if (encoding !== null) opts.encoding = encoding;
    if (timeout) opts.timeout = timeout;
    return execFileSync("git", args, opts);
  } catch (error) {
    if (missing && error.status === 1) return encoding === null ? Buffer.alloc(0) : "";
    const stderr = Buffer.isBuffer(error.stderr) ? error.stderr.toString("utf8") : error.stderr;
    const detail = stderr?.trim() || error.message;
    const wrapped = new Error("Git " + args[0] + " failed: " + detail);
    wrapped.status = error.status;
    throw wrapped;
  }
}

export function tryRunGit(args, cwd, { timeout } = {}) {
  try {
    return runGit(args, cwd, { timeout }).trim();
  } catch {
    return "";
  }
}

export function isTestOrSnapFile(filePath) {
  if (TEST_OR_SNAP_PATTERN.test(filePath)) return true;
  return LEGACY_JS_TEST_DIR_PATTERN.test(filePath) && !LEGACY_JS_NON_TEST_SUBDIR.test(filePath);
}

export function isSourceFile(filePath) {
  return SOURCE_OR_MANIFEST_PATTERN.test(filePath) && !isTestOrSnapFile(filePath);
}

export function repositoryRoot(cwd = process.cwd(), { required = false } = {}) {
  try {
    return runGit(["rev-parse", "--show-toplevel"], cwd).trimEnd();
  } catch (error) {
    if (required) throw error;
    return cwd;
  }
}

export function listDiscoveredTestFiles({ cwd = process.cwd(), mode = "working", ref = "" } = {}) {
  let raw = "";
  if (ref) {
    raw = runGit(["-c", "core.quotePath=false", "ls-tree", "-r", "--name-only", "-z", ref], cwd, { missing: true });
  } else if (mode === "staged") {
    raw = runGit(["-c", "core.quotePath=false", "ls-files", "--cached", "-z"], cwd, { missing: true });
  } else {
    raw = runGit(["-c", "core.quotePath=false", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], cwd, { missing: true });
  }
  if (!raw) return [];
  const customRules = loadCupauditIgnore(cwd);
  const files = new Set();
  for (const clean of raw.split("\0")) {
    if (!clean || isIgnoredPath(clean, customRules) || !isTestOrSnapFile(clean)) continue;
    if (!ref && mode === "working" && !fs.existsSync(path.resolve(cwd, clean))) continue;
    files.add(clean);
  }
  return [...files].sort();
}

export function collectChangedFiles({
  cwd = process.cwd(),
  mode = "working",
  base = "main",
  includeSource = false,
  hasInlineTests = () => false,
} = {}) {
  const head = runGit(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], cwd, {
    missing: mode !== "base",
  }).trim();
  let beforeRef = head;
  let revisions = head ? [head] : [];
  if (mode === "base") {
    const baseRef = runGit(["rev-parse", "--verify", "--end-of-options", base + "^{commit}"], cwd).trim();
    beforeRef = runGit(["merge-base", baseRef, head], cwd).trim();
    revisions = [beforeRef, head];
  }
  const cached = mode === "staged" || !head ? ["--cached"] : [];
  const raw = runGit(["diff", ...cached, "--name-status", "-z", ...revisions, "--"], cwd);
  const testFiles = [];
  const sourceFiles = [];
  const notScanned = [];
  const allChangedPaths = [];
  const seenPaths = new Set();
  const renamedFromTestSet = new Set();
  const customRules = loadCupauditIgnore(cwd);

  const classify = (entry, isTest, isSource) => {
    const inlineTest = hasInlineTests(entry.filePath, entry.beforeSource, entry.afterSource);
    if (isTest || inlineTest) {
      testFiles.push(inlineTest && !isTest && entry.status === "D" ? { ...entry, status: "M" } : entry);
    }
    if (isSource) sourceFiles.push(entry);
  };

  if (raw) {
    const fields = raw.split("\0");
    for (let index = 0; index < fields.length - 1;) {
      const status = fields[index++][0];
      const oldPath = fields[index++];
      const filePath = status === "R" || status === "C" ? fields[index++] : oldPath;
      if (!filePath) continue;
      if (status === "U") throw new Error("Unmerged Git path: " + filePath);

      if (isIgnoredPath(filePath, customRules) && (status !== "R" || isIgnoredPath(oldPath, customRules))) continue;
      seenPaths.add(filePath);
      allChangedPaths.push(filePath);
      const droppedExplicitTestSuffix =
        status === "R" && TEST_OR_SNAP_PATTERN.test(oldPath) && !TEST_OR_SNAP_PATTERN.test(filePath);
      if (status === "R") {
        allChangedPaths.push(oldPath);
        if (isTestOrSnapFile(oldPath) && isTestOrSnapFile(filePath) && !droppedExplicitTestSuffix) {
          renamedFromTestSet.add(oldPath);
        }
      }

      const wasTest = status === "R" && isTestOrSnapFile(oldPath);
      const isTest = isTestOrSnapFile(filePath);
      const isSrc = includeSource && isSourceFile(filePath);
      if (!wasTest && !isTest && !isSrc && !/\.rs$/i.test(filePath)) continue;

      let beforeSource = "";
      if (status !== "A") {
        beforeSource = runGit(["show", beforeRef + ":" + oldPath], cwd);
      }

      let afterSource = "";
      if (status !== "D") {
        if (mode === "staged") {
          afterSource = runGit(["show", `:${filePath}`], cwd);
        } else if (mode === "base") {
          afterSource = runGit(["show", head + ":" + filePath], cwd);
        } else {
          const abs = path.resolve(cwd, filePath);
          try {
            const st = fs.lstatSync(abs);
            afterSource = st.isFile() ? fs.readFileSync(abs, "utf8") : "";
          } catch {
            afterSource = "";
          }
        }
      }

      if ((wasTest && !isTest) || droppedExplicitTestSuffix) {
        testFiles.push({ filePath: oldPath, status: "D", beforeSource, afterSource: "" });
        if (isSrc) {
          classify({ filePath, status: "A", beforeSource: "", afterSource }, false, true);
        }
        continue;
      }

      const entry = { filePath, status, beforeSource, afterSource };
      classify(entry, isTest, isSrc);
    }
  }

  // In working mode, also include newly created untracked files (excluding .gitignore & .cupaudit/)
  if (mode === "working") {
    const untrackedRaw = runGit(["ls-files", "--others", "--exclude-standard", "-z"], cwd);
    if (untrackedRaw) {
      for (const clean of untrackedRaw.split("\0")) {
        if (!clean || seenPaths.has(clean)) continue;
        if (isIgnoredPath(clean, customRules)) {
          continue;
        }
        seenPaths.add(clean);
        allChangedPaths.push(clean);

        const isTest = isTestOrSnapFile(clean);
        const isSrc = includeSource && isSourceFile(clean);
        if (!isTest && !isSrc && !/\.rs$/i.test(clean)) continue;

        const abs = path.resolve(cwd, clean);
        let stat;
        try {
          stat = fs.lstatSync(abs);
        } catch {
          continue;
        }
        if (!stat.isFile()) continue;
        if (stat.size > MAX_UNTRACKED_BYTES) {
          notScanned.push({
            filePath: clean,
            reason: "exceeds_size_limit",
            sizeBytes: stat.size,
            maxBytes: MAX_UNTRACKED_BYTES,
          });
          continue;
        }

        const entry = {
          filePath: clean,
          status: "A",
          beforeSource: "",
          afterSource: fs.readFileSync(abs, "utf8"),
        };
        classify(entry, isTest, isSrc);
      }
    }
  }

  const beforeDiscovered = beforeRef ? listDiscoveredTestFiles({ cwd, ref: beforeRef }) : [];
  const afterDiscovered = mode === "base"
    ? (head ? listDiscoveredTestFiles({ cwd, ref: head }) : [])
    : listDiscoveredTestFiles({ cwd, mode });
  const beforeSet = new Set(beforeDiscovered);
  const afterSet = new Set(afterDiscovered);
  const dropped = beforeDiscovered.filter((p) => !afterSet.has(p));
  const added = afterDiscovered.filter((p) => !beforeSet.has(p));
  const deletedTestSet = new Set(testFiles.filter((f) => f.status === "D").map((f) => f.filePath));
  for (const droppedPath of dropped) {
    if (deletedTestSet.has(droppedPath) || renamedFromTestSet.has(droppedPath)) continue;
    const beforeSource = beforeRef ? runGit(["show", `${beforeRef}:${droppedPath}`], cwd, { missing: true }) : "";
    testFiles.push({ filePath: droppedPath, status: "D", beforeSource, afterSource: "" });
  }

  return {
    cwd,
    testFiles,
    sourceFiles,
    allChangedPaths,
    notScanned,
    discoveredTests: { before: beforeDiscovered, after: afterDiscovered, dropped, added },
  };
}
