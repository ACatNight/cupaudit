import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateFileChange } from "../src/core/analyzer.mjs";

const entry = new URL("../bin/cupaudit.mjs", import.meta.url);
const cli = fileURLToPath(entry);
const cases = [
  ["order_test.go", "func TestOrder(check *testing.T) { check.Fatalf(\"bad\") }", "check.Skip(\"flaky\")", "check.Fatalf(\"bad\")"],
  ["tests/order.rs", "#[tokio::test]\nasync fn order() { assert_eq!(price(), 19); }", "#[ignore]", "assert_eq!(price(), 19);"],
  ["OrderTest.java", "@Test void order() { assertEquals(19, price()); }", "@Disabled", "assertEquals(19, price());"],
  ["OrderTest.kt", "@Test fun \x60charges correctly\x60() { assertEquals(19, price()) }", "@Ignore", "assertEquals(19, price())"],
];

for (const [filePath, beforeSource, skip, assertion] of cases) {
  test(filePath + " locates assertion removal and recognizes a new skip", () => {
    const after = beforeSource.replace(assertion, "");
    const findings = evaluateFileChange({ filePath, status: "M", beforeSource, afterSource: after });
    assert.equal(findings.find(({ rule }) => rule === "TEST_CASE_ASSERTION_DROPPED")?.line, 1);
    const afterSource = filePath.endsWith(".go") ? beforeSource.replace(assertion, skip) : skip + "\n" + beforeSource;
    assert.ok(evaluateFileChange({ filePath, status: "M", beforeSource, afterSource })
      .some(({ rule }) => rule === "NEW_SKIP_ADDED"));
  });
}

test("Cursor, custom Git hook paths and inline Rust work via the CLI", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-integrations-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  const write = (name, body) => fs.writeFileSync(path.join(cwd, name), body);
  git("init", "-q");
  git("config", "core.hooksPath", "custom-hooks");
  fs.mkdirSync(path.join(cwd, "custom-hooks"));
  const custom = "#!/bin/sh\necho user hook\n";
  write("custom-hooks/pre-commit", custom);
  assert.equal(run("init", "--cursor", "--git-hook").status, 0);
  assert.equal(run("init", "--cursor", "--git-hook").status, 0);
  assert.ok(fs.existsSync(path.join(cwd, ".cursor/rules/cupaudit.mdc")));
  assert.ok(!fs.existsSync(path.join(cwd, ".codex")));
  const hook = () => fs.readFileSync(path.join(cwd, "custom-hooks/pre-commit"), "utf8");
  assert.equal(hook().split("cupaudit pre-commit start").length, 2);
  const installed = "node_modules/cupaudit/bin";
  fs.mkdirSync(path.join(cwd, installed), { recursive: true });
  write(installed + "/cupaudit.mjs", "import " + JSON.stringify(entry.href) + ";\n");
  write("lib.rs", "#[cfg(test)]\nmod tests {\n  #[allow(warnings)]\n  #[ignore]\n  #[test]\n  fn check() { assert!(true); }\n}\n");
  git("add", "lib.rs");
  const audit = run("--staged", "--check-source", "--json");
  assert.equal(audit.status, 1, audit.stderr);
  const report = JSON.parse(audit.stdout);
  assert.equal(report.checkedTestFiles, 1);
  assert.equal(report.checkedSourceFiles, 1);
  assert.ok(report.findings.some((finding) => finding.rule === "NEW_SKIP_ADDED"));
  const suppressions = report.findings.filter((finding) => finding.rule === "QA_SUPPRESSION_ADDED");
  assert.equal(suppressions.length, 1);
  assert.equal(suppressions[0].line, 3);
  assert.equal(suppressions[0].severity, "error");
  const commit = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgSign=false", "commit", "-m", "fixture"], { cwd, encoding: "utf8" });
  assert.equal(commit.status, 1);
  assert.match(commit.stdout + commit.stderr, /NEW_SKIP_ADDED/);
  assert.equal(run("uninstall", "--git-hook", "--cursor").status, 0);
  assert.equal(hook(), custom);
  assert.ok(!fs.existsSync(path.join(cwd, ".cursor/rules/cupaudit.mdc")));
});
