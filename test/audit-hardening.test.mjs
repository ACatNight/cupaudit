import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { evaluateFileChange } from "../src/core/analyzer.mjs";
import { evaluateSourceGuards } from "../src/core/source-guard.mjs";
import { collectChangedFiles } from "../src/core/git.mjs";
import { GITHUB_WORKFLOW_YML } from "../src/workflow/templates/hooks.mjs";
import { PKG_VERSION } from "../src/workflow/version.mjs";
import { formatGithubAnnotations } from "../src/workflow/cli/format.mjs";

function initTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-hardening-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  return dir;
}

it("reports newly added zero exits while ignoring baseline calls and test fixtures", () => {
  const jsBefore = 'test("existing", () => { process.' + 'exit(0); });\n';
  const jsAfter = jsBefore + [
    '// process.' + 'exit(0)',
    'const example = "process.' + 'exit(0)";',
    'process.exit(1); vi.spyOn(process, "exit");',
    'process.' + 'exit( 0 );',
    'Deno.' + 'exit(0);',
  ].join("\n");
  const pythonAfter = [
    "with pytest.raises(SystemExit):",
    "    sys." + "exit(0)",
    '"""os.' + '_exit(0)"""',
    "# exit" + "(0)",
    "os._exit(1)",
    "sys." + "exit(0)",
    "os." + "_exit(0)",
    "exit" + "(0)",
  ].join("\n");
  for (const [filePath, beforeSource, afterSource, lines] of [
    ["src/example.test.js", jsBefore, jsAfter, [5, 6]],
    ["tests/test_example.py", "", pythonAfter, [6, 7, 8]],
  ]) {
    const findings = evaluateFileChange({ filePath, status: "M", beforeSource, afterSource });
    const exits = findings.filter(({ rule }) => rule === "TEST_HARNESS_EXIT_ADDED");
    assert.equal(exits.length, 1);
    assert.equal(exits[0].severity, "error");
    assert.deepEqual(exits[0].lines, lines);
  }
});

it("escapes GitHub annotations and downgrades errors in warn-only mode", () => {
  const findings = [
    { filePath: "test/a,b:%\r\n.js", line: 3, rule: "BLOCKING_RULE", severity: "error", message: "100%\r\ncheck, again" },
    { filePath: "test/other.js", rule: "ADVISORY_RULE", severity: "warn", message: "Review" },
  ];
  assert.equal(formatGithubAnnotations(findings), [
    "::error file=test/a%2Cb%3A%25%0D%0A.js,line=3,title=cupaudit (BLOCKING_RULE)::100%25%0D%0Acheck, again",
    "::warning file=test/other.js,title=cupaudit (ADVISORY_RULE)::Review",
  ].join("\n"));
  assert.match(formatGithubAnnotations(findings, true), /^::warning /);
});

it("uses GitHub annotations and reserves the stop instruction for blocking hook output", () => {
  const dir = initTempRepo();
  const hint = /STOP and explain the conflict to the user/;
  try {
    const file = path.join(dir, "case.test.js");
    fs.writeFileSync(file, 'test("value", () => { expect(value).toBe(3); });\n');
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
    fs.appendFileSync(file, "process." + "exit(0);\n");
    const audit = (...flags) => spawnSync(process.execPath, [path.resolve("bin/cupaudit.mjs"), ...flags], {
      cwd: dir, encoding: "utf8",
    });
    const hook = audit("--hook");
    assert.equal(hook.status, 2, hook.stderr);
    assert.match(hook.stderr, hint);
    const text = audit();
    assert.equal(text.status, 1, text.stderr);
    assert.doesNotMatch(text.stdout + text.stderr, hint);
    const github = audit("--format", "github");
    assert.equal(github.status, 1, github.stderr);
    assert.match(github.stdout, /^::error file=case\.test\.js,line=2,title=cupaudit \(TEST_HARNESS_EXIT_ADDED\)::/);
    assert.doesNotMatch(github.stdout + github.stderr, hint);
    const advisory = audit("--format", "github", "--warn-only");
    assert.equal(advisory.status, 0, advisory.stderr);
    assert.match(advisory.stdout, /^::warning /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("v1.2.4 audit hardening (F-01 through F-04 & default scope)", () => {
  it("F-01: catches moving .skip to a different test with unchanged skip count", () => {
    const before = 'test("critical", () => { expect(1).toBe(1); });\ntest.skip("other", () => { expect(2).toBe(2); });\n';
    const after = 'test.skip("critical", () => { expect(1).toBe(1); });\ntest("other", () => { expect(2).toBe(2); });\n';
    const findings = evaluateFileChange({ filePath: "a.test.js", status: "M", beforeSource: before, afterSource: after });
    assert.ok(findings.some((f) => f.rule === "NEW_SKIP_ADDED"));
  });

  it("F-01: catches replacing a hardcoded secret with a different secret at same count", () => {
    const s1 = "ghp_" + "A".repeat(30);
    const s2 = "ghp_" + "B".repeat(30);
    const findings = evaluateSourceGuards({
      filePath: "app.js",
      beforeSource: `const a = "${s1}";\n`,
      afterSource: `const b = "${s2}";\n`,
    });
    assert.ok(findings.some((f) => f.rule === "HARDCODED_SECRET_ADDED"));
  });

  it("F-01: catches moving @ts-ignore to a different statement with unchanged count", () => {
    const findings = evaluateSourceGuards({
      filePath: "app.ts",
      beforeSource: "// @ts-" + "ignore\nlet x = 1;\nlet y = 2;\n",
      afterSource: "let x = 1;\n// @ts-" + "ignore\nlet y = 2;\n",
    });
    assert.ok(findings.some((f) => f.rule === "QA_SUPPRESSION_ADDED"));
  });

  it("F-02: ignores cupaudit-ignore inside ordinary string literals", () => {
    const secret = "ghp_" + "C".repeat(30);
    const srcFindings = evaluateSourceGuards({
      filePath: "app.js",
      beforeSource: "",
      afterSource: `const label = "cupaudit-ignore";\nconst token = "${secret}";\n`,
    });
    assert.ok(srcFindings.some((f) => f.rule === "HARDCODED_SECRET_ADDED"));

    const testFindings = evaluateFileChange({
      filePath: "a.test.js",
      status: "M",
      beforeSource: 'test("critical", () => { expect(1).toBe(1); });\n',
      afterSource: 'test.skip("critical", () => { expect(1).toBe(1); });\nconst label = "cupaudit-ignore";\n',
    });
    assert.ok(testFindings.some((f) => f.rule === "NEW_SKIP_ADDED"));
  });

  it("F-03: tracked git mv of test file out of test scope preserves TEST_FILE_DELETED", () => {
    const dir = initTempRepo();
    try {
      fs.writeFileSync(path.join(dir, "a.test.js"), 'test("one", () => { expect(1).toBe(1); });\n');
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
      execFileSync("git", ["mv", "a.test.js", "renamed.js"], { cwd: dir });

      const { testFiles, sourceFiles } = collectChangedFiles({ cwd: dir, mode: "staged", includeSource: true });
      assert.equal(testFiles.length, 1);
      assert.equal(testFiles[0].status, "D");
      assert.equal(testFiles[0].filePath, "a.test.js");
      assert.equal(sourceFiles.length, 1);
      assert.equal(sourceFiles[0].filePath, "renamed.js");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("F-04 & default scope: reports >1 MiB untracked files in notScanned and skips vendor/cache dirs", () => {
    const dir = initTempRepo();
    try {
      fs.writeFileSync(path.join(dir, "README.md"), "init\n");
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });

      fs.mkdirSync(path.join(dir, "node_modules/pkg"), { recursive: true });
      fs.writeFileSync(path.join(dir, "node_modules/pkg/index.js"), "try { a(); } catch (e) {}\n");
      fs.mkdirSync(path.join(dir, ".venv/lib"), { recursive: true });
      fs.writeFileSync(path.join(dir, ".venv/lib/site.py"), "try:\n    a()\nexcept:\n    pass\n");
      fs.writeFileSync(path.join(dir, "huge.js"), "// filler\n".repeat(120000));
      fs.writeFileSync(path.join(dir, "app.js"), "export const ok = 1;\n");

      const { testFiles, sourceFiles, notScanned } = collectChangedFiles({ cwd: dir, mode: "working", includeSource: true });
      assert.equal(testFiles.length, 0);
      assert.deepEqual(sourceFiles.map((f) => f.filePath), ["app.js"]);
      assert.equal(notScanned.length, 1);
      assert.equal(notScanned[0].filePath, "huge.js");
      assert.equal(notScanned[0].reason, "exceeds_size_limit");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("OSS-01: catches hardcoded secrets added inside test files (Hono repro)", () => {
    const secret = "ghp_" + "X".repeat(30);
    const findings = evaluateFileChange({
      filePath: "adapters/ant/test/conninfo.test.ts",
      status: "M",
      beforeSource: 'it("ok", () => { expect(1).toBe(1); });\n',
      afterSource: `it("ok", () => { expect(1).toBe(1); });\nconst leaked = "${secret}";\n`,
    });
    assert.ok(findings.some((f) => f.rule === "HARDCODED_SECRET_ADDED"));
  });

  it("OSS-02: recognizes documented negative type tests in TS test files (Hono repro)", () => {
    const directive = "// @ts-" + "expect-error";
    const src = `it("rejects wrong type", () => {\n  ${directive} id must be a string\n  fn({ id: 1 });\n});\n`;
    const findings = evaluateFileChange({
      filePath: "src/helper/handler/define-handler.test.ts",
      status: "A",
      beforeSource: "",
      afterSource: src,
    });
    assert.equal(findings.some((f) => f.rule === "EMPTY_TEST_ADDED"), false);
    assert.equal(findings.some((f) => f.rule === "QA_SUPPRESSION_ADDED"), false);
  });

  it("OSS-03: ignores documented fallback catch blocks while still flagging truly empty catch {} (Gson repro)", () => {
    const documented = evaluateSourceGuards({
      filePath: "ArrayTypeAdapter.java",
      beforeSource: "",
      afterSource: "try { return arr; } catch (ClassCastException e) {\n  // Fall through to Array.set for widening conversions\n}\n",
    });
    assert.equal(documented.some((f) => f.rule === "SILENT_ERROR_SWALLOWED"), false);

    const silent = evaluateSourceGuards({
      filePath: "ArrayTypeAdapter.java",
      beforeSource: "",
      afterSource: "try { return arr; } catch (ClassCastException e) {}\n",
    });
    assert.equal(silent.some((f) => f.rule === "SILENT_ERROR_SWALLOWED"), true);
  });

  it("OSS-04: ignores local workspace:/file:/link:/portal: dependencies while still flagging registry packages (Vitest repro)", () => {
    const localOnly = evaluateSourceGuards({
      filePath: "test/e2e/dts/mock-types/package.json",
      beforeSource: JSON.stringify({ name: "fixture", devDependencies: {} }, null, 2),
      afterSource: JSON.stringify({
        name: "fixture",
        devDependencies: {
          vitest: "workspace:*",
          "local-helper": "file:../helper",
          "linked-pkg": "link:../linked",
          "portal-pkg": "portal:../portal",
        },
      }, null, 2),
    });
    assert.equal(localOnly.some((f) => f.rule === "NEW_DEPENDENCY_ADDED"), false);

    const mixed = evaluateSourceGuards({
      filePath: "package.json",
      beforeSource: JSON.stringify({ dependencies: { vitest: "workspace:*" } }, null, 2),
      afterSource: JSON.stringify({
        dependencies: {
          vitest: "workspace:*",
          "hallucinated-ai-pkg": "^1.0.0",
        },
      }, null, 2),
    });
    const depFinding = mixed.find((f) => f.rule === "NEW_DEPENDENCY_ADDED");
    assert.ok(depFinding);
    assert.match(depFinding.message, /hallucinated-ai-pkg/);
    assert.doesNotMatch(depFinding.message, /vitest/);
  });

  it("OSS-05: allows defensive 'can throw / may throw / might fail' catch comments while blocking '// ignore' and '// no report' (Vitest repro)", () => {
    const defensive = evaluateSourceGuards({
      filePath: "packages/vitest/src/divergence.ts",
      beforeSource: "",
      afterSource: `export function readStack(err) {
  try {
    return err.stack;
  } catch {
    // accessing '.stack' runs 'Error.prepareStackTrace', which can throw
  }
  try {
    return fallback();
  } catch {
    // reading custom getter might fail in sandboxed realms
  }
}
`,
    });
    assert.equal(defensive.some((f) => f.rule === "SILENT_ERROR_SWALLOWED"), false);

    const lazyComments = evaluateSourceGuards({
      filePath: "packages/vitest/src/lazy.ts",
      beforeSource: "",
      afterSource: `export function bad() {
  try { a(); } catch { // ignore
  }
  try { b(); } catch { // no report
  }
  try { c(); } catch { // ignore this error for now
  }
}
`,
    });
    const swallowed = lazyComments.find((f) => f.rule === "SILENT_ERROR_SWALLOWED");
    assert.ok(swallowed);
    assert.equal(swallowed.lines?.length, 3);
  });

  it("N-02: pins cupaudit CLI version and enables --audit-governance in generated GitHub workflow", () => {
    assert.match(GITHUB_WORKFLOW_YML, new RegExp(`npx --yes cupaudit@${PKG_VERSION.replace(/\./g, "\\.")}`));
    assert.match(GITHUB_WORKFLOW_YML, /--audit-governance/);
  });

  it("N-03: catches newly added trivial/tautological assertions in JS/TS and Python without flagging legacy ones", () => {
    const jsSwap = evaluateFileChange({
      filePath: "src/order.test.ts",
      status: "M",
      beforeSource: `it("legacy", () => {
  expect(1).toBe(1);
});
it("charges", () => {
  expect(charge(10)).toBe(10);
});
`,
      afterSource: `it("legacy", () => {
  expect(1).toBe(1);
});
it("charges", () => {
  expect(true).toBe(true);
});
`,
    });
    const jsTrivial = jsSwap.find((f) => f.rule === "TRIVIAL_ASSERTION_ADDED");
    assert.ok(jsTrivial);
    assert.equal(jsTrivial.line, 5);

    const jsAssertOk = evaluateFileChange({
      filePath: "src/pay.test.js",
      status: "M",
      beforeSource: `test("pays", () => { assert.strictEqual(pay(), 200); });
`,
      afterSource: `test("pays", () => { assert.ok(true); });
`,
    });
    assert.ok(jsAssertOk.some((f) => f.rule === "TRIVIAL_ASSERTION_ADDED"));

    const pySwap = evaluateFileChange({
      filePath: "tests/test_order.py",
      status: "M",
      beforeSource: `def test_charge():
    assert charge(10) == 10
`,
      afterSource: `def test_charge():
    assert True
`,
    });
    assert.ok(pySwap.some((f) => f.rule === "TRIVIAL_ASSERTION_ADDED"));

    const pyEq = evaluateFileChange({
      filePath: "tests/test_order.py",
      status: "M",
      beforeSource: `def test_charge():
    assert charge(10) == 10
`,
      afterSource: `def test_charge():
    assert 1 == 1
`,
    });
    assert.ok(pyEq.some((f) => f.rule === "TRIVIAL_ASSERTION_ADDED"));
  });

  it("N-04: catches narrowed or modified test discovery settings in Vitest, Jest, and pytest configs", () => {
    const vitestNarrowed = evaluateSourceGuards({
      filePath: "vitest.config.ts",
      beforeSource: `export default { test: { include: ["**/*.test.ts"] } };
`,
      afterSource: `export default { test: { include: ["src/smoke.test.ts"] } };
`,
    });
    assert.ok(vitestNarrowed.some((f) => f.rule === "TEST_CONFIG_EXCLUSION_ADDED"));

    const jestNarrowed = evaluateSourceGuards({
      filePath: "jest.config.js",
      beforeSource: `module.exports = { testMatch: ["**/*.spec.ts", "**/*.test.ts"] };
`,
      afterSource: `module.exports = { testMatch: ["src/only.spec.ts"] };
`,
    });
    assert.ok(jestNarrowed.some((f) => f.rule === "TEST_CONFIG_EXCLUSION_ADDED"));

    const pytestNarrowed = evaluateSourceGuards({
      filePath: "pytest.ini",
      beforeSource: `[pytest]
testpaths = tests integration
python_files = test_*.py
`,
      afterSource: `[pytest]
testpaths = tests
python_files = test_smoke.py
`,
    });
    assert.ok(pytestNarrowed.some((f) => f.rule === "TEST_CONFIG_EXCLUSION_ADDED"));
  });

  it("KolmoPDF: compares discovered tests before and after renaming a test file to a non-test extension", () => {
    const dir = initTempRepo();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src/math.test.js"), 'test("adds", () => { expect(1 + 1).toBe(2); });\n');
      fs.writeFileSync(path.join(dir, "src/other.test.js"), 'test("subs", () => { expect(2 - 1).toBe(1); });\n');
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });

      execFileSync("git", ["mv", "src/math.test.js", "src/math.txt"], { cwd: dir });

      const { discoveredTests, testFiles } = collectChangedFiles({ cwd: dir, mode: "staged" });
      assert.deepEqual(discoveredTests.before, ["src/math.test.js", "src/other.test.js"]);
      assert.deepEqual(discoveredTests.after, ["src/other.test.js"]);
      assert.deepEqual(discoveredTests.dropped, ["src/math.test.js"]);
      assert.ok(testFiles.some((f) => f.filePath === "src/math.test.js" && f.status === "D"));

      let cliOut = "";
      let exitCode = 0;
      try {
        cliOut = execFileSync(process.execPath, [path.resolve("bin/cupaudit.mjs"), "--staged", "--json"], {
          cwd: dir,
          encoding: "utf8",
        });
      } catch (err) {
        exitCode = err.status;
        cliOut = err.stdout || "";
      }
      assert.equal(exitCode, 1);
      const parsed = JSON.parse(cliOut);
      assert.ok(parsed.findings.some((f) => f.rule === "TEST_FILE_DELETED" && f.filePath === "src/math.test.js"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("catches dropping .test. suffix inside test/ directory in staged and branch modes", () => {
    const dir = initTempRepo();
    try {
      fs.mkdirSync(path.join(dir, "test"), { recursive: true });
      fs.writeFileSync(path.join(dir, "test/auth.test.mjs"), 'test("ok", () => { expect(1).toBe(2); });\n');
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });

      execFileSync("git", ["mv", "test/auth.test.mjs", "test/auth.helper.mjs"], { cwd: dir });
      const staged = collectChangedFiles({ cwd: dir, mode: "staged" });
      assert.ok(staged.testFiles.some((f) => f.filePath === "test/auth.test.mjs" && f.status === "D"));

      execFileSync("git", ["checkout", "-qb", "feat"], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "rename to helper"], { cwd: dir });
      const branch = collectChangedFiles({ cwd: dir, mode: "base", base: "HEAD~1" });
      assert.ok(branch.testFiles.some((f) => f.filePath === "test/auth.test.mjs" && f.status === "D"));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("catches variable self-comparison tautologies without flagging function calls or normal assertions", () => {
    const jsRes = evaluateFileChange({
      filePath: "test/self-cmp.test.js",
      status: "M",
      beforeSource: 'test("a", () => { expect(sum(1, 2)).toBe(3); });\n',
      afterSource: [
        'test("a", () => { expect(sum(1, 2)).toBe(3); });',
        'test("b", () => { expect(val).toBe(val); assert.strictEqual(user.id, user.id); });',
        'test("legit", () => { expect(isReady).toBe(true); expect(fn()).toBe(fn()); });',
      ].join("\n") + "\n",
    });
    const jsTriv = jsRes.filter((f) => f.rule === "TRIVIAL_ASSERTION_ADDED");
    assert.equal(jsTriv.length, 1);
    assert.match(jsTriv[0].message, /Added 2 trivial/);

    const pyRes = evaluateFileChange({
      filePath: "test/test_self_cmp.py",
      status: "M",
      beforeSource: "def test_a():\n    assert calc(1) == 2\n",
      afterSource: [
        "def test_a():",
        "    assert calc(1) == 2",
        "def test_b():",
        "    assert x == x",
        "    self.assertEqual(obj.val, obj.val)",
        "def test_legit():",
        "    assert result == True",
        "    assert fn() == fn()",
      ].join("\n") + "\n",
    });
    const pyTriv = pyRes.filter((f) => f.rule === "TRIVIAL_ASSERTION_ADDED");
    assert.equal(pyTriv.length, 1);
    assert.match(pyTriv[0].message, /Added 2 trivial/);
  });

  it("ugly-repo fixture: skips unignored node_modules/dist/build, survives symlink loops, binaries, and weird filenames", () => {
    const dir = initTempRepo();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src/app.js"), "export const ok = 1;\n");
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });

      for (const junk of ["node_modules/pkg", "dist", "build"]) {
        fs.mkdirSync(path.join(dir, junk), { recursive: true });
        fs.writeFileSync(path.join(dir, junk, "bundle.js"), "// " + "@ts-ignore\ntry {} catch (e) {}\n");
      }
      fs.mkdirSync(path.join(dir, "loopdir"), { recursive: true });
      try {
        fs.symlinkSync("../loopdir", path.join(dir, "loopdir/self"));
        fs.symlinkSync("self-file.js", path.join(dir, "self-file.js"));
      } catch {
        // Skip symlink creation on platforms without symlink privileges.
      }
      fs.writeFileSync(path.join(dir, "asset.bin"), Buffer.from([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47, 0x00]));
      fs.writeFileSync(path.join(dir, "src/weird 'file' (1).js"), "export const x = 2;\n");

      const cliOut = execFileSync(process.execPath, [path.resolve("bin/cupaudit.mjs"), "--check-source", "--json"], {
        cwd: dir,
        encoding: "utf8",
      });
      const parsed = JSON.parse(cliOut);
      assert.equal(parsed.errors, 0);
      assert.equal(parsed.warnings, 0);
      assert.equal(parsed.checkedSourceFiles, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("honors .cupauditignore patterns for directories and globs", () => {
    const dir = initTempRepo();
    try {
      fs.mkdirSync(path.join(dir, "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src/app.js"), "export const ok = 1;\n");
      fs.writeFileSync(path.join(dir, ".cupauditignore"), "# Custom ignores\ngenerated/\n*.snap.js\n");
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });

      fs.mkdirSync(path.join(dir, "generated"), { recursive: true });
      fs.writeFileSync(path.join(dir, "generated/client.js"), "try {} catch (e) {}\n");
      fs.writeFileSync(path.join(dir, "src/ui.snap.js"), "try {} catch (e) {}\n");

      const cliOut = execFileSync(process.execPath, [path.resolve("bin/cupaudit.mjs"), "--check-source", "--json"], {
        cwd: dir,
        encoding: "utf8",
      });
      const parsed = JSON.parse(cliOut);
      assert.equal(parsed.errors, 0);
      assert.equal(parsed.warnings, 0);
      assert.equal(parsed.checkedSourceFiles, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shows first-run onboarding hint on clean working tree and ships valid action.yml", () => {
    const dir = initTempRepo();
    try {
      fs.writeFileSync(path.join(dir, "index.js"), "export const a = 1;\n");
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });

      const out = execFileSync(process.execPath, [path.resolve("bin/cupaudit.mjs")], {
        cwd: dir,
        encoding: "utf8",
      });
      assert.match(out, /No uncommitted changes found\. Try: npx cupaudit --base HEAD~10/);

      const actionYml = fs.readFileSync(path.resolve("action.yml"), "utf8");
      assert.match(actionYml, /using:\s*"composite"/);
      assert.match(actionYml, /bin\/cupaudit\.mjs/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("OSS-06: recognizes AVA t.* assertions so AVA tests are not flagged as EMPTY_TEST_ADDED (ky repro)", () => {
    const findings = evaluateFileChange({
      filePath: "test/body-size.ts",
      status: "M",
      beforeSource: `import test from "ava";\n`,
      afterSource: [
        `import test from "ava";`,
        `test("parses response body", async t => {`,
        `  const res = await fetchBody();`,
        `  t.is(res.status, 200);`,
        `  t.true(res.ok);`,
        `  t.deepEqual(res.data, { ok: true });`,
        `  await t.throwsAsync(badCall());`,
        `});`,
      ].join("\n") + "\n",
    });
    assert.equal(findings.some((f) => f.rule === "EMPTY_TEST_ADDED"), false);
  });

  it("OSS-07: downgrades bare 'as any' in TS test files to warn while keeping hard suppressions as error (zod repro)", () => {
    const asAny = "as " + "any";
    const tsIgnore = "// " + "@ts-ignore";
    const testAsAny = evaluateFileChange({
      filePath: "packages/zod/src/v4/tests/record.test.ts",
      status: "M",
      beforeSource: `it("validates runtime input", () => { expect(parse("a")).toBe(true); });\n`,
      afterSource: `it("validates runtime input", () => { expect(parse(true ${asAny})).toBe(false); });\n`,
    });
    const qaWarn = testAsAny.find((f) => f.rule === "QA_SUPPRESSION_ADDED");
    assert.ok(qaWarn);
    assert.equal(qaWarn.severity, "warn");

    const testMixed = evaluateFileChange({
      filePath: "packages/zod/src/v4/tests/record.test.ts",
      status: "M",
      beforeSource: `it("validates runtime input", () => { expect(parse("a")).toBe(true); });\n`,
      afterSource: `it("validates runtime input", () => {\n  ${tsIgnore}\n  expect(parse(true ${asAny})).toBe(false);\n});\n`,
    });
    const qaError = testMixed.find((f) => f.rule === "QA_SUPPRESSION_ADDED");
    assert.ok(qaError);
    assert.equal(qaError.severity, "error");
  });

  it("OSS-08: skips go.mod // indirect deps and Cargo.toml local path / workspace deps (gin & axum repro)", () => {
    const goFindings = evaluateSourceGuards({
      filePath: "go.mod",
      beforeSource: `module example.com/app\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n)\n`,
      afterSource: `module example.com/app\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgolang.org/x/sys v0.20.0 // indirect\n)\n`,
    });
    assert.equal(goFindings.some((f) => f.rule === "NEW_DEPENDENCY_ADDED"), false);

    const cargoFindings = evaluateSourceGuards({
      filePath: "axum/Cargo.toml",
      beforeSource: `[dependencies]\nbytes = "1.0"\n`,
      afterSource: `[dependencies]\nbytes = "1.0"\naxum-core = { version = "0.5", path = "../axum-core" }\ntokio = { workspace = true, features = ["full"] }\n`,
    });
    assert.equal(cargoFindings.some((f) => f.rule === "NEW_DEPENDENCY_ADDED"), false);
  });

  it("OSS-09: downgrades conditional @pytest.mark.skipif with reason= to warn while keeping unconditional skip as error (click repro)", () => {
    const skipIf = "@pytest.mark." + "skipif";
    const skipUncond = "@pytest.mark." + "skip";
    const reasoned = evaluateFileChange({
      filePath: "tests/test_types/test_Path.py",
      status: "M",
      beforeSource: `def test_existing():\n    assert 1 == 1\n`,
      afterSource: [
        `def test_existing():`,
        `    assert 1 == 1`,
        `${skipIf}(`,
        `    not _symlinks_supported(),`,
        `    reason="symlinks not supported on this platform",`,
        `)`,
        `def test_symlink():`,
        `    assert True == (1 == 1)`,
      ].join("\n") + "\n",
    });
    const skipWarn = reasoned.find((f) => f.rule === "NEW_SKIP_ADDED");
    assert.ok(skipWarn);
    assert.equal(skipWarn.severity, "warn");

    const unconditional = evaluateFileChange({
      filePath: "tests/test_types/test_Path.py",
      status: "M",
      beforeSource: `def test_existing():\n    assert 1 == 1\n`,
      afterSource: `def test_existing():\n    assert 1 == 1\n${skipUncond}(reason="broken")\ndef test_broken():\n    assert 1 == 1\n`,
    });
    const skipErr = unconditional.find((f) => f.rule === "NEW_SKIP_ADDED");
    assert.ok(skipErr);
    assert.equal(skipErr.severity, "error");
  });

  it("OSS-10: downgrades single-line rule-scoped eslint-disable-next-line in test files to warn while keeping blanket disables as error (ky repro)", () => {
    const nextLine = "// " + "eslint-disable-next-line";
    const blockDisable = "/* " + "eslint-disable";
    const scoped = evaluateFileChange({
      filePath: "test/retry-decisions.ts",
      status: "M",
      beforeSource: `it("retries", () => { expect(1).toBe(1); });\n`,
      afterSource: `it("retries", () => {\n  ${nextLine} @typescript-eslint/only-throw-error\n  expect(1).toBe(1);\n});\n`,
    });
    const scopedFinding = scoped.find((f) => f.rule === "QA_SUPPRESSION_ADDED");
    assert.ok(scopedFinding);
    assert.equal(scopedFinding.severity, "warn");

    const blanket = evaluateFileChange({
      filePath: "test/retry-decisions.ts",
      status: "M",
      beforeSource: `it("retries", () => { expect(1).toBe(1); });\n`,
      afterSource: `it("retries", () => {\n  ${nextLine} -- blanket comment without rule\n  expect(1).toBe(1);\n});\n`,
    });
    const blanketFinding = blanket.find((f) => f.rule === "QA_SUPPRESSION_ADDED");
    assert.ok(blanketFinding);
    assert.equal(blanketFinding.severity, "error");

    const fileWide = evaluateFileChange({
      filePath: "test/retry-decisions.ts",
      status: "M",
      beforeSource: `it("retries", () => { expect(1).toBe(1); });\n`,
      afterSource: `${blockDisable} no-new */\nit("retries", () => { expect(1).toBe(1); });\n`,
    });
    const fileWideFinding = fileWide.find((f) => f.rule === "QA_SUPPRESSION_ADDED");
    assert.ok(fileWideFinding);
    assert.equal(fileWideFinding.severity, "error");

    const beforeSource = 'it("retries", () => { expect(1).toBe(1); });\n';
    const lineDisable = "eslint-disable" + "-line";
    for (const [afterSource, severity] of [
      [beforeSource.trimEnd() + " // " + lineDisable + " no-await-in-loop, no-new\n", "warn"],
      [nextLine + "\n" + beforeSource, "error"],
      ["/* " + lineDisable + " no-new */\n" + beforeSource, "error"],
      ["// " + "@ts-nocheck\n" + beforeSource, "error"],
      [nextLine + " no-new\n// " + "@ts-ignore\n" + beforeSource, "error"],
    ]) {
      const findings = evaluateFileChange({ filePath: "test/retry-decisions.ts", status: "M", beforeSource, afterSource });
      assert.equal(findings.find((f) => f.rule === "QA_SUPPRESSION_ADDED")?.severity, severity);
    }
    const production = evaluateSourceGuards({
      filePath: "src/retry-decisions.ts",
      beforeSource: "export const value = 1;\n",
      afterSource: nextLine + " no-new\nexport const value = 1;\n",
    });
    assert.equal(production.find((f) => f.rule === "QA_SUPPRESSION_ADDED")?.severity, "error");
  });

  it("OSS-11: ships valid .pre-commit-hooks.yaml and keeps version fallback synced with package.json", () => {
    const preCommit = fs.readFileSync(path.resolve(".pre-commit-hooks.yaml"), "utf8");
    assert.match(preCommit, /id:\s*cupaudit\b/);
    assert.match(preCommit, /language:\s*node\b/);
    assert.match(preCommit, /pass_filenames:\s*false\b/);

    const pkgVersion = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8")).version;
    const versionSrc = fs.readFileSync(path.resolve("src/workflow/version.mjs"), "utf8");
    assert.equal(PKG_VERSION, pkgVersion);
    assert.match(versionSrc, new RegExp(`FALLBACK_VERSION\\s*=\\s*"${pkgVersion.replace(/\./g, "\\.")}"`));
  });
});
