import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { formatSarif } from "../src/workflow/sarif.mjs";
import { AXIOMS, axiomForRule } from "../src/optional/axioms.mjs";
import { RULES } from "../src/core/rules.mjs";
import {
  evaluateGovernanceGuards,
  verifyExemptionLedger,
} from "../src/optional/governance.mjs";

const CLI = fileURLToPath(new URL("../bin/cupaudit.mjs", import.meta.url));

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-gov-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "sec@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Sec Tester"], { cwd: dir });
  return dir;
}

function runCli(cwd, args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
  });
}

describe("Enterprise SARIF 2.1.0 & Anti-Bypass Governance", () => {
  it("emits valid SARIF 2.1.0 on clean scans with explicit empty rules and results arrays", () => {
    const sarif = formatSarif({ findings: [], version: "1.2.4" });
    assert.equal(sarif.$schema, "https://json.schemastore.org/sarif-2.1.0.json");
    assert.equal(sarif.version, "2.1.0");
    assert.equal(sarif.runs.length, 1);
    assert.equal(sarif.runs[0].tool.driver.name, "cupaudit");
    assert.deepEqual(sarif.runs[0].tool.driver.rules, []);
    assert.deepEqual(sarif.runs[0].results, []);
    assert.equal(sarif.runs[0].invocations[0].executionSuccessful, true);
  });

  it("emits stable partialFingerprints, security-severity, constraint ID, and POSIX paths in SARIF 2.1.0", () => {
    const findingA = {
      rule: "HARDCODED_SECRET_ADDED",
      severity: "error",
      filePath: "src\\auth\\client.ts",
      line: 2,
      message: "Possible hardcoded secret.",
    };
    const findingShifted = {
      ...findingA,
      line: 5,
    };
    const sarif1 = formatSarif({
      findings: [findingA],
      version: "1.2.4",
      sourceMap: new Map([["src\\auth\\client.ts", "const a = 1;\nconst apiKey = 'sk_live_1234567890abcdef';\n"]]),
    });
    const sarif2 = formatSarif({
      findings: [findingShifted],
      version: "1.2.4",
      sourceMap: new Map([["src\\auth\\client.ts", "// added\n// lines\n// above\nconst a = 1;\nconst apiKey = 'sk_live_1234567890abcdef';\n"]]),
    });

    const r1 = sarif1.runs[0].results[0];
    const r2 = sarif2.runs[0].results[0];
    assert.equal(r1.locations[0].physicalLocation.artifactLocation.uri, "src/auth/client.ts");
    assert.equal(r1.locations[0].physicalLocation.artifactLocation.uriBaseId, "%SRCROOT%");
    assert.equal(r1.locations[0].physicalLocation.region.startLine, 2);
    assert.equal(r1.properties["security-severity"], "9.0");
    assert.equal(sarif1.runs[0].tool.driver.rules[0].properties["security-severity"], "9.0");
    assert.equal(sarif1.runs[0].tool.driver.rules[0].properties.constraint, "C4_VERIFY_SOURCE_LIKE_JUNIOR");
    assert.equal(
      r1.partialFingerprints.primaryLocationLineHash,
      r2.partialFingerprints.primaryLocationLineHash,
      "fingerprint must stay stable when unrelated lines shift"
    );
  });

  it("CLI --sarif outputs pure SARIF JSON and --audit-governance blocks .cupauditrc tampering even if self-disabled", () => {
    const dir = makeRepo();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".cupauditrc"), JSON.stringify({ rules: {} }) + "\n");
      fs.writeFileSync(
        path.join(dir, "src/order.test.ts"),
        'import { it, expect } from "vitest";\nit("works", () => {\n  expect(1).toBe(1);\n});\n'
      );
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

      fs.writeFileSync(
        path.join(dir, ".cupauditrc"),
        JSON.stringify({ rules: { POLICY_CONFIG_MODIFIED: "off", NEW_SKIP_ADDED: "off" } }) + "\n"
      );
      fs.writeFileSync(
        path.join(dir, "src/order.test.ts"),
        'import { it, expect } from "vitest";\n// allow-test-change: urgent prod hotfix\nit("works", () => {\n  expect(1).toBe(1);\n});\n'
      );

      const res = runCli(dir, ["--check-source", "--audit-governance", "--sarif"]);
      assert.equal(res.status, 1, "POLICY_CONFIG_MODIFIED must block even if turned off in .cupauditrc");
      const sarif = JSON.parse(res.stdout);
      assert.equal(sarif.version, "2.1.0");
      const ruleIds = sarif.runs[0].results.map((r) => r.ruleId);
      assert.ok(ruleIds.includes("POLICY_CONFIG_MODIFIED"));
      assert.ok(ruleIds.includes("EXEMPTION_ADDED"));

      const jsonFormat = runCli(dir, ["--sarif", "--json"]);
      assert.equal(jsonFormat.status, 0);
      assert.ok(Object.hasOwn(JSON.parse(jsonFormat.stdout), "findings"));

      const strict = evaluateGovernanceGuards({
        allChangedPaths: ["src/order.test.ts"],
        testFiles: [{
          filePath: "src/order.test.ts",
          beforeSource: 'it("works", () => { expect(1).toBe(1); });\n',
          afterSource: '// allow-test-change: urgent\nit("works", () => { expect(1).toBe(1); });\n',
        }],
        strict: true,
      });
      assert.equal(strict.exemptionFindings.length, 1);
      assert.equal(strict.exemptionFindings[0].severity, "error");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("inventories repo exemptions with git blame and detects tampering in the SHA-256 hash-chained ledger", () => {
    const dir = makeRepo();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(dir, "src/pay.test.ts"),
        [
          'import { it, expect } from "vitest";',
          "// allow-test-change: legacy gateway retired",
          'it("pays", () => { expect(1).toBe(1); });',
          "// cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED -- intentional fallback",
          "try { JSON.parse('{}'); } catch {}",
          "",
        ].join("\n")
      );
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "add exemptions"], { cwd: dir });

      const inv = runCli(dir, ["exemptions", "--blame", "--write-ledger", "--json"]);
      assert.equal(inv.status, 0);
      const data = JSON.parse(inv.stdout);
      assert.equal(data.count, 2);
      assert.equal(data.exemptions[0].kind, "allow-test-change");
      assert.equal(data.exemptions[0].reason, "legacy gateway retired");
      assert.equal(data.exemptions[0].author, "Sec Tester");
      assert.equal(data.exemptions[1].kind, "cupaudit:ignore-next-line");
      assert.equal(data.exemptions[1].rule, "SILENT_ERROR_SWALLOWED");
      assert.equal(data.ledger.written, 2);

      const okVerify = runCli(dir, ["exemptions", "--verify-ledger", "--json"]);
      assert.equal(okVerify.status, 0);
      assert.equal(JSON.parse(okVerify.stdout).valid, true);

      const ledgerFile = path.join(dir, ".cupaudit/exemptions.jsonl");
      const originalLedger = fs.readFileSync(ledgerFile, "utf8");
      fs.writeFileSync(ledgerFile, originalLedger.replace("legacy gateway retired", "approved by CTO"), "utf8");

      const tampered = runCli(dir, ["exemptions", "--verify-ledger", "--json"]);
      assert.equal(tampered.status, 1);
      const tamperedOut = JSON.parse(tampered.stdout);
      assert.equal(tamperedOut.valid, false);
      assert.match(tamperedOut.error, /Tampered entry hash/);

      const lines = originalLedger.trim().split("\n");
      fs.writeFileSync(ledgerFile, lines[1] + "\n", "utf8");
      const deleted = verifyExemptionLedger(dir);
      assert.equal(deleted.valid, false);
      assert.match(deleted.error, /Sequence mismatch/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps every cupaudit rule to a verified empirical constraint and exposes cupaudit axioms + enriched --explain", () => {
    const mapped = new Set(AXIOMS.flatMap((a) => a.rules));
    for (const ruleId of Object.keys(RULES)) {
      assert.ok(mapped.has(ruleId), `Rule ${ruleId} must be explicitly mapped in src/axioms.mjs`);
      assert.ok(axiomForRule(ruleId).rationale.length > 0);
    }

    const axiomsCli = runCli(process.cwd(), ["axioms", "--json"]);
    assert.equal(axiomsCli.status, 0);
    const parsed = JSON.parse(axiomsCli.stdout);
    assert.equal(parsed.count, 7);
    assert.equal(parsed.axioms[0].id, "C1_MECHANICAL_WALL");

    const explainCli = runCli(process.cwd(), ["--explain", "NEW_SKIP_ADDED"]);
    assert.equal(explainCli.status, 0);
    assert.match(explainCli.stdout, /Constraint \[C2_NO_REWARD_HACKING\]/);
    assert.match(explainCli.stdout, /Rationale:/);
  });
});
