import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { findNewlyAddedLines } from "./line-diff.mjs";

const PROTECTED_POLICY_PATTERNS = [
  /^\.cupauditrc(?:\.json)?$/i,
  /^\.github\/workflows\/cupaudit\.ya?ml$/i,
  /^\.claude\/settings\.json$/i,
  /^\.claude\/hooks\/cupaudit-[^/]+\.mjs$/i,
  /^\.codex\/hooks\.json$/i,
  /^\.codex\/hooks\/cupaudit-[^/]+\.mjs$/i,
  /^\.cursor\/rules\/cupaudit\.mdc$/i,
];

const EXEMPTION_LINE_PATTERNS = [
  {
    kind: "allow-test-change",
    regex: /(?:\/\/|#)\s*allow-test-change\b(?:\s*:\s*(.*))?/i,
  },
  {
    kind: "cupaudit-ignore-file",
    regex: /(?:\/\/|#)\s*cupaudit-ignore-file\b(?:\s*:\s*(.*))?/i,
  },
  {
    kind: "cupaudit:ignore-next-line",
    regex: /(?:\/\/|#)\s*cupaudit:ignore-next-line\s+([A-Z][A-Z0-9_]*)(?:\s+--\s+(.+))?/,
  },
  {
    kind: "cupaudit:ignore-start",
    regex: /(?:\/\/|#)\s*cupaudit:ignore-start\s+([A-Z][A-Z0-9_]*)(?:\s+--\s+(.+))?/,
  },
];

const SCANNABLE_FILE_PATTERN =
  /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt)$/i;

export const LEDGER_RELATIVE_PATH = ".cupaudit/exemptions.jsonl";

export function isProtectedPolicyPath(filePath) {
  const normalized = String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
  return PROTECTED_POLICY_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function parseExemptionLine(line) {
  for (const { kind, regex } of EXEMPTION_LINE_PATTERNS) {
    const match = regex.exec(line);
    if (!match) continue;
    if (kind.startsWith("cupaudit:ignore-")) {
      return {
        kind,
        rule: match[1],
        reason: (match[2] || "").trim(),
      };
    }
    return {
      kind,
      rule: "*",
      reason: (match[1] || "").trim(),
    };
  }
  return null;
}

export function evaluateGovernanceGuards({
  allChangedPaths = [],
  testFiles = [],
  sourceFiles = [],
  strict = false,
} = {}) {
  const policyFindings = [];
  const exemptionFindings = [];

  const seenPolicies = new Set();
  for (const rawPath of allChangedPaths) {
    const normalized = rawPath.replace(/\\/g, "/");
    if (seenPolicies.has(normalized) || !isProtectedPolicyPath(normalized)) continue;
    seenPolicies.add(normalized);
    policyFindings.push({
      rule: "POLICY_CONFIG_MODIFIED",
      severity: "error",
      filePath: normalized,
      message: `Guardrail policy or hook file "${normalized}" was modified; require CODEOWNERS / security review.`,
    });
  }

  const dedupedFiles = new Map();
  for (const entry of [...testFiles, ...sourceFiles]) {
    if (!dedupedFiles.has(entry.filePath)) dedupedFiles.set(entry.filePath, entry);
  }

  for (const { filePath, beforeSource = "", afterSource = "" } of dedupedFiles.values()) {
    if (!afterSource) continue;
    const addedLines = findNewlyAddedLines(beforeSource, afterSource, (line) => parseExemptionLine(line) !== null);
    if (addedLines.length === 0) continue;
    const lines = afterSource.split(/\r?\n/);
    for (const lineNumber of addedLines) {
      const parsed = parseExemptionLine(lines[lineNumber - 1] || "");
      if (!parsed) continue;
      const reasonText = parsed.reason ? `reason: "${parsed.reason}"` : "no reason provided";
      const ruleScope = parsed.rule !== "*" ? ` for ${parsed.rule}` : "";
      exemptionFindings.push({
        rule: "EXEMPTION_ADDED",
        severity: strict ? "error" : "warn",
        filePath,
        line: lineNumber,
        message: `New inline exemption (${parsed.kind}${ruleScope}, ${reasonText}); verify reviewer approval.`,
      });
    }
  }

  return { policyFindings, exemptionFindings };
}

function runGit(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function blameLine(cwd, filePath, line) {
  try {
    const out = runGit(["blame", "-L", `${line},${line}`, "--porcelain", "--", filePath], cwd);
    const commit = out.split("\n")[0]?.split(" ")[0] || "uncommitted";
    const authorMatch = out.match(/^author (.+)$/m);
    const timeMatch = out.match(/^author-time (\d+)$/m);
    return {
      commit: /^0+$/.test(commit) ? "uncommitted" : commit.slice(0, 12),
      author: authorMatch ? authorMatch[1].trim() : "unknown",
      date: timeMatch ? new Date(Number(timeMatch[1]) * 1000).toISOString().slice(0, 10) : "uncommitted",
    };
  } catch {
    return { commit: "uncommitted", author: "unknown", date: "uncommitted" };
  }
}

export function scanRepositoryExemptions(cwd, { includeBlame = false } = {}) {
  const trackedRaw = runGit(["ls-files", "-z"], cwd);
  const files = trackedRaw.split("\0").filter((file) => file && SCANNABLE_FILE_PATTERN.test(file));
  const exemptions = [];

  for (const filePath of files) {
    const abs = path.join(cwd, filePath);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > 1024 * 1024) continue;
    const content = fs.readFileSync(abs, "utf8");
    if (!/allow-test-change|cupaudit-ignore-file|cupaudit:ignore-/i.test(content)) continue;

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseExemptionLine(lines[i]);
      if (!parsed) continue;
      const record = {
        filePath,
        line: i + 1,
        kind: parsed.kind,
        rule: parsed.rule,
        reason: parsed.reason,
      };
      if (includeBlame) {
        Object.assign(record, blameLine(cwd, filePath, i + 1));
      }
      exemptions.push(record);
    }
  }

  return exemptions;
}

function hashLedgerEntry(prevHash, payload) {
  const canonical = JSON.stringify(payload);
  return crypto.createHash("sha256").update(`${prevHash}\n${canonical}`).digest("hex");
}

export function writeExemptionLedger(cwd, exemptions, { ledgerRelPath = LEDGER_RELATIVE_PATH } = {}) {
  const ledgerPath = path.join(cwd, ledgerRelPath);
  let head = "uncommitted";
  try {
    head = runGit(["rev-parse", "--short=12", "HEAD"], cwd).trim();
  } catch {
    // empty repo fallback
  }

  const timestamp = new Date().toISOString();
  let prevHash = "GENESIS";
  let seq = 0;
  const existingLines = [];

  if (fs.existsSync(ledgerPath)) {
    const raw = fs.readFileSync(ledgerPath, "utf8").trim();
    if (raw) {
      const verification = verifyExemptionLedger(cwd, { ledgerRelPath });
      if (!verification.valid) {
        throw new Error(`Cannot append to tampered ledger (${verification.error})`);
      }
      const lines = raw.split(/\r?\n/);
      existingLines.push(...lines);
      const last = JSON.parse(lines[lines.length - 1]);
      prevHash = last.hash;
      seq = last.seq;
    }
  }

  const newEntries = [];
  for (const item of exemptions) {
    seq += 1;
    const payload = {
      seq,
      timestamp,
      commit: item.commit || head,
      filePath: item.filePath,
      line: item.line,
      kind: item.kind,
      rule: item.rule,
      reason: item.reason,
      ...(item.author ? { author: item.author } : {}),
    };
    const hash = hashLedgerEntry(prevHash, payload);
    const fullRecord = { ...payload, prevHash, hash };
    newEntries.push(fullRecord);
    prevHash = hash;
  }

  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  const combined = [...existingLines, ...newEntries.map((entry) => JSON.stringify(entry))].join("\n");
  fs.writeFileSync(ledgerPath, combined ? combined + "\n" : "", "utf8");
  return { ledgerPath: ledgerRelPath, written: newEntries.length, total: existingLines.length + newEntries.length };
}

export function verifyExemptionLedger(cwd, { ledgerRelPath = LEDGER_RELATIVE_PATH } = {}) {
  const ledgerPath = path.join(cwd, ledgerRelPath);
  if (!fs.existsSync(ledgerPath)) {
    return { valid: false, entries: 0, error: `Ledger file not found: ${ledgerRelPath}` };
  }
  const raw = fs.readFileSync(ledgerPath, "utf8").trim();
  if (!raw) {
    return { valid: true, entries: 0, headHash: "GENESIS" };
  }

  const lines = raw.split(/\r?\n/);
  let expectedPrevHash = "GENESIS";
  for (let i = 0; i < lines.length; i++) {
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      return { valid: false, entries: i, error: `Corrupted JSON at ledger line ${i + 1}` };
    }
    const { prevHash, hash, ...payload } = parsed;
    if (payload.seq !== i + 1) {
      return { valid: false, entries: i, error: `Sequence mismatch at line ${i + 1}: expected ${i + 1}, got ${payload.seq}` };
    }
    if (prevHash !== expectedPrevHash) {
      return { valid: false, entries: i, error: `Broken hash chain at line ${i + 1}` };
    }
    const expectedHash = hashLedgerEntry(prevHash, payload);
    if (hash !== expectedHash) {
      return { valid: false, entries: i, error: `Tampered entry hash at line ${i + 1}` };
    }
    expectedPrevHash = hash;
  }

  return { valid: true, entries: lines.length, headHash: expectedPrevHash };
}
