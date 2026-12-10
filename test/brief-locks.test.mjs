import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/cupaudit.mjs", import.meta.url));

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-contract-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  const write = (file, text) => {
    const target = path.join(cwd, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  };
  const commit = () => git("-c", "user.name=Test", "-c", "user.email=test@example.com",
    "-c", "commit.gpgSign=false", "commit", "-qm", "fixture");
  git("init", "-q");
  return { cwd, git, run, write, commit };
}

test("Brief verifies the bytes in the audited tree and requires explicit approval", (t) => {
  const { git, run, write, commit } = fixture(t);
  const file = "price.test.js";
  const original = 'it("price", () => { expect(price).toBe(19.99); });\n';
  const changed = original.replace("19.99", "1999");
  write(file, original);
  git("add", file);
  commit();
  assert.equal(run("brief", "Review pricing", "--protect", file).status, 0);
  write(file, changed);
  assert.equal(run("--staged").status, 0);
  git("add", file);
  write(file, original);
  const audit = run("--staged", "--json");
  assert.equal(audit.status, 1);
  assert.ok(JSON.parse(audit.stdout).findings.some(({ rule }) => rule === "BRIEF_PROTECTED_FILE_TAMPERED"));
  assert.equal(run("brief", "--approve", "unknown.test.js").status, 1);
  assert.equal(run("brief", "--approve", file, "--staged").status, 0);
  assert.equal(run("--staged").status, 0);
  assert.match(run("--json").stdout, /BRIEF_PROTECTED_FILE_TAMPERED/);
});

test("Brief excludes its metadata from the change limit and honors a version 1 contract", (t) => {
  const { git, run, write, commit } = fixture(t);
  write("price.test.js", 'it("price", () => { expect(price).toBe(1); });\n');
  git("add", ".");
  commit();
  assert.equal(run("brief", "Tiny fix", "--max-files", "0").status, 1);
  assert.equal(run("brief", "Tiny fix", "--max-files", "1").status, 0);
  write("one.txt", "one\n");
  git("add", ".");
  assert.equal(run("--staged").status, 0);
  write("two.txt", "two\n");
  const audit = run("--json");
  assert.equal(audit.status, 1);
  assert.match(audit.stdout, /BRIEF_BLAST_RADIUS_EXCEEDED/);
  write(".cupaudit/brief.json", JSON.stringify({
    version: 1, task: "Legacy", boundaries: { protectedTests: ["price.test.js"], forbiddenChanges: [] },
  }));
  write("price.test.js", 'it("price", () => { expect(price).toBe(2); });\n');
  assert.match(run("--json").stdout, /BRIEF_PROTECTED_TEST_VIOLATED/);
});

test("invalid Brief is reported during audit and by doctor", (t) => {
  const { run, write } = fixture(t);
  assert.equal(run("--json").status, 0);
  for (const invalid of ["{", '{"version":2,"task":"Review","boundaries":{}}']) {
    write(".cupaudit/brief.json", invalid);
    const audit = run("--warn-only", "--json");
    assert.equal(audit.status, 1);
    assert.equal(audit.stdout, "");
    assert.match(audit.stderr, /Invalid \.cupaudit\/brief\.json/);
    const doctor = JSON.parse(run("doctor", "--json").stdout);
    const brief = doctor.find(({ name }) => name === "Active Brief");
    assert.equal(brief.ok, false);
    assert.match(brief.detail, /Invalid \.cupaudit\/brief\.json/);
  }
});

test("branch audit fails on unknown base and reads test content from the merge base", (t) => {
  const { git, run, write, commit } = fixture(t);
  const file = "price.test.js";
  const original = 'it("price", () => { expect(price).toBe(1); expect(tax).toBe(2); });\n';
  write(file, original);
  git("add", file);
  commit();
  const missing = run("--base", "missing-base", "--json");
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /Git rev-parse failed/);

  git("branch", "audit-base");
  git("checkout", "-qb", "audit-topic");
  write(file, original.replace(" expect(tax).toBe(2);", ""));
  git("add", file);
  commit();
  git("checkout", "-q", "audit-base");
  git("rm", file);
  commit();
  git("checkout", "-q", "audit-topic");

  const report = run("--base", "audit-base", "--json");
  assert.equal(report.status, 1);
  assert.match(report.stdout, /TEST_CASE_ASSERTION_DROPPED/);
});
