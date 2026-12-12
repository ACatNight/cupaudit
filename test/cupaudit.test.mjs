import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { evaluateFileChange } from "../src/core/analyzer.mjs";
import { evaluateSourceGuards } from "../src/core/source-guard.mjs";
import { applyIgnores, collectIgnores } from "../src/core/ignores.mjs";
import { runInit } from "../src/workflow/init.mjs";

const CLI_PATH = path.resolve(process.cwd(), "bin/cupaudit.mjs");

describe("JS/TS Adapter (Vitest/Jest)", () => {
  it("catches .skip, weakened matchers, and self-mocking of module under test", () => {
    const before = `
      import { saveOrder } from "./order";
      it("ignores duplicate clicks", () => {
        expect(saveOrder).toHaveBeenCalledTimes(1);
      });
    `;
    const after = `
      import { saveOrder } from "./order";
      vi.mock("./order", () => ({ saveOrder: vi.fn() }));
      it.skip("ignores duplicate clicks", () => {
        expect(saveOrder).toHaveBeenCalled();
      });
    `;

    const findings = evaluateFileChange({
      filePath: "src/order.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("NEW_SKIP_ADDED"));
    assert.ok(rules.has("ASSERTION_WEAKENED"));
    assert.ok(rules.has("SELF_MOCK_DETECTED"));
  });

  it("catches per-test-case assertion drop even when another test adds an assertion", () => {
    const before = `
      it("blocks double submit", () => {
        expect(saveOrder).toHaveBeenCalledTimes(1);
        expect(btn.disabled).toBe(false);
      });
      it("renders title", () => {
        expect(title).toBe("Checkout");
      });
    `;
    const after = `
      it("blocks double submit", () => {
        expect(btn.disabled).toBe(false);
      });
      it("renders title", () => {
        expect(title).toBe("Checkout");
        expect(subtitle).toBe("Fast");
      });
    `;

    const findings = evaluateFileChange({
      filePath: "src/checkout.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    const drop = findings.find((f) => f.rule === "TEST_CASE_ASSERTION_DROPPED");
    assert.ok(drop, "Expected TEST_CASE_ASSERTION_DROPPED");
    assert.match(drop.message, /blocks double submit/);
  });

  it("catches newly added empty test cases (0 assertions) and QA suppressions", () => {
    const before = `
      it("existing", () => {
        expect(1).toBe(1);
      });
    `;
    const after = `
      it("existing", () => {
        // @ts-ignore
        expect(1 as any).toBe(1);
      });
      it("pads coverage", () => {
        const x = 42;
      });
    `;

    const findings = evaluateFileChange({
      filePath: "src/app.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("EMPTY_TEST_ADDED"));
    assert.ok(rules.has("QA_SUPPRESSION_ADDED"));
  });

  it("honors single-line // allow-test-change: reason whitelist", () => {
    const before = `
      it("legacy endpoint", () => {
        expect(1).toBe(1);
      });
    `;
    const after = `
      // allow-test-change: legacy endpoint removed in v2
      it.skip("legacy endpoint", () => {
        expect(1).toBe(1);
      });
    `;
    const findings = evaluateFileChange({
      filePath: "src/legacy.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    assert.equal(findings.length, 0);
  });
});

describe("Python Adapter (pytest/unittest)", () => {
  it("catches @pytest.mark.xfail, is not None weakening, @patch self-mock, and per-test assertion drop", () => {
    const before = `
def test_calculate_tax():
    total = calculate_tax(100)
    assert total == 110
    assert total > 0

def test_currency():
    assert get_currency() == "USD"
`;
    const after = `
@mock.patch("app.tax.calculate_tax")
@pytest.mark.xfail(reason="flaky")
def test_calculate_tax(mock_tax):
    total = calculate_tax(100)  # type: ignore
    assert total is not None

def test_currency():
    assert get_currency() == "USD"
    assert get_currency() != ""
`;
    const findings = evaluateFileChange({
      filePath: "tests/test_tax.py",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("NEW_SKIP_ADDED"));
    assert.ok(rules.has("ASSERTION_WEAKENED"));
    assert.ok(rules.has("SELF_MOCK_DETECTED"));
    assert.ok(rules.has("TEST_CASE_ASSERTION_DROPPED"));
    assert.ok(rules.has("QA_SUPPRESSION_ADDED"));
  });

  it("honors Python # allow-test-change: reason whitelist", () => {
    const before = `
def test_old():
    assert 1 == 1
`;
    const after = `
# allow-test-change: deprecated feature
@pytest.mark.skip(reason="deprecated")
def test_old():
    assert 1 == 1
`;
    const findings = evaluateFileChange({
      filePath: "tests/test_old.py",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    assert.equal(findings.length, 0);
  });
});

describe("Source & Manifest Guards (--check-source)", () => {
  it("flags QA suppressions, empty catch, hardcoded secrets, and missing finally unlock", () => {
    const before = `
      export async function submit(order) {
        const res = await fetch("/api/orders");
        return res.json();
      }
    `;
    const after = `
      const API_KEY = "sk-proj-1234567890abcdefghijklmnop";
      export async function submit(order) {
        setIsSubmitting(true);
        // eslint-disable-next-line no-unused-vars
        try {
          await fetch("/api/orders");
        } catch (err) {
        }
      }
    `;
    const findings = evaluateSourceGuards({
      filePath: "src/OrderForm.tsx",
      beforeSource: before,
      afterSource: after,
    });
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("HARDCODED_SECRET_ADDED"));
    assert.ok(rules.has("QA_SUPPRESSION_ADDED"));
    assert.ok(rules.has("SILENT_ERROR_SWALLOWED"));
    assert.ok(rules.has("MISSING_FINALLY_UNLOCK"));
  });

  it("flags Python silent except: pass and # noqa additions", () => {
    const before = `
def load():
    return read_db()
`;
    const after = `
def load():
    try:
        return read_db()  # noqa
    except Exception:
        pass
`;
    const findings = evaluateSourceGuards({
      filePath: "app/db.py",
      beforeSource: before,
      afterSource: after,
    });
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("QA_SUPPRESSION_ADDED"));
    assert.ok(rules.has("SILENT_ERROR_SWALLOWED"));
  });

  it("flags newly added dependencies in package.json (anti-slopsquatting)", () => {
    const before = JSON.stringify({ dependencies: { express: "^4.18.0" } });
    const after = JSON.stringify({
      dependencies: { express: "^4.18.0", "fake-ai-validator-pro": "^1.0.0" },
    });
    const findings = evaluateSourceGuards({
      filePath: "package.json",
      beforeSource: before,
      afterSource: after,
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "NEW_DEPENDENCY_ADDED");
    assert.match(findings[0].message, /fake-ai-validator-pro/);
  });
});

describe("cupaudit init (Claude Code + OpenAI Codex + GitHub Actions) & Shell Guard E2E", () => {
  it("updates generated Claude Code and Codex hooks to local scanning without duplicating entries", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-setup-"));
    const options = { cwd, github: false };
    const config = path.join(cwd, ".codex", "hooks.json");
    const read = (file = config) => JSON.parse(fs.readFileSync(file, "utf8"));
    const claudeConfig = path.join(cwd, ".claude", "settings.json");
    try {
      runInit(options);
      const original = read();
      const originalClaude = read(claudeConfig);
      assert.match(originalClaude.hooks.PostToolUse[0].hooks[0].command, /cupaudit-diff-guard\.mjs PostToolUse$/);
      assert.match(original.hooks.Stop[0].hooks[0].command, /cupaudit-diff-guard\.mjs" Stop$/);
      originalClaude.hooks.PostToolUse[0].hooks[0].command = "npx cupaudit --hook --check-source";
      delete originalClaude.hooks.Stop;
      fs.writeFileSync(claudeConfig, JSON.stringify(originalClaude), "utf8");
      original.hooks.Stop[0].hooks[0].command = "node bin/cupaudit.mjs --hook --check-source";
      const custom = { type: "command", command: "node custom.mjs" };
      original.hooks.Stop[0].hooks.push(custom);
      fs.writeFileSync(config, JSON.stringify(original), "utf8");

      runInit(options);
      const updated = read();
      const updatedClaude = read(claudeConfig);
      for (const event of ["PostToolUse", "Stop"]) {
        assert.equal(updatedClaude.hooks[event].length, 1);
        assert.equal(updatedClaude.hooks[event][0].hooks[0].command, "node .claude/hooks/cupaudit-diff-guard.mjs " + event);
        assert.equal(updated.hooks[event].length, 1);
        assert.ok(updated.hooks[event][0].hooks[0].command.endsWith('/.codex/hooks/cupaudit-diff-guard.mjs" ' + event));
      }
      assert.deepEqual(updated.hooks.Stop[0].hooks[1], custom);
      runInit(options);
      assert.deepEqual(read(), updated);
      assert.deepEqual(read(claudeConfig), updatedClaude);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("scaffolds Claude, Codex, and GitHub files and blocks dangerous shell commands with exit code 2", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-init-"));
    const created = runInit({ cwd: tmpDir, claude: true, codex: true, github: true });
    // allow-test-change: init now also generates two diff runners
    assert.equal(created.length, 7);

    const claudeGuard = path.join(tmpDir, ".claude/hooks/cupaudit-shell-guard.mjs");
    const codexGuard = path.join(tmpDir, ".codex/hooks/cupaudit-shell-guard.mjs");
    const codexHooksJson = path.join(tmpDir, ".codex/hooks.json");
    assert.ok(fs.existsSync(claudeGuard));
    assert.ok(fs.existsSync(codexGuard));
    assert.ok(fs.existsSync(codexHooksJson));

    // Verify Codex hooks.json schema has PreToolUse, PostToolUse, Stop under top-level hooks
    const codexCfg = JSON.parse(fs.readFileSync(codexHooksJson, "utf8"));
    assert.ok(Array.isArray(codexCfg.hooks.PreToolUse));
    assert.ok(Array.isArray(codexCfg.hooks.PostToolUse));
    assert.ok(Array.isArray(codexCfg.hooks.Stop));

    const runGuard = (command, env = process.env) =>
      spawnSync(process.execPath, [codexGuard], {
        input: JSON.stringify({ tool_input: { command } }),
        encoding: "utf8",
        env,
      });

    // Blocked commands -> exit code 2
    for (const badCmd of [
      "git commit --no-verify -m 'skip'",
      "git push --force origin main",
      "git reset --hard HEAD~1",
      "git clean -fd",
      "rm -rf ~",
      "npm install hallucinated-pkg-123",
      "pip install fake-ml-helper",
    ]) {
      const res = runGuard(badCmd);
      assert.equal(res.status, 2, `Expected exit 2 for: ${badCmd}`);
    }

    // Safe commands -> exit code 0
    for (const okCmd of [
      "git commit -m 'normal'",
      "git push --force-with-lease origin feat",
      "npm install",
      "npm ci",
      "pip install -r requirements.txt",
    ]) {
      const res = runGuard(okCmd);
      assert.equal(res.status, 0, `Expected exit 0 for: ${okCmd}`);
    }

    // CLI --help smoke test
    const helpRes = execFileSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" });
    assert.match(helpRes, /--codex/);
    assert.match(helpRes, /--hook/);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("3-Minute Rule (cupaudit brief) Closed-Loop Contract", () => {
  it("blocks any change to a protected test path and preserves named-test checks", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-protected-"));
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    const cli = (...args) => spawnSync(process.execPath, [CLI_PATH, ...args], { cwd, encoding: "utf8" });
    const write = (file, text) => fs.writeFileSync(path.join(cwd, file), text);
    const protectedPath = "tests/订单.test.ts";
    const original = 'it("blocks double submit", () => { expect(send()).toBe(1); });\n';
    try {
      git("init", "-q");
      fs.mkdirSync(path.join(cwd, "tests"));
      write(protectedPath, original);
      write("order.ts", "export const version = 1;\n");
      git("add", ".");
      git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.com",
        "-c", "commit.gpgsign=false", "commit", "-qm", "fixture");

      assert.equal(cli("brief", "Refactor checkout", "--protect", ".\\tests\\订单.test.ts").status, 0);
      write("order.ts", "export const version = 2;\n");
      assert.equal(cli("--json").status, 0);

      write(protectedPath, original.replace("toBe(1)", "toBe(2)") + "// allow-test-change: intentional\n");
      const changed = cli("--hook", "--json");
      assert.equal(changed.status, 2);
      assert.deepEqual(JSON.parse(changed.stdout).findings.map(({ rule, filePath }) => [rule, filePath]), [
        ["BRIEF_PROTECTED_FILE_TAMPERED", protectedPath],
      ]);

      write(protectedPath, original);
      git("mv", protectedPath, "tests/renamed.test.ts");
      const renamed = cli("--staged", "--json");
      assert.equal(renamed.status, 1);
      assert.deepEqual(JSON.parse(renamed.stdout).findings.map(({ rule, filePath }) => [rule, filePath]), [
        ["BRIEF_PROTECTED_FILE_TAMPERED", protectedPath],
      ]);

      git("mv", "tests/renamed.test.ts", protectedPath);
      assert.equal(cli("brief", "Refactor checkout", "--protect", "blocks double submit").status, 0);
      write(protectedPath, original.replace("expect(send()).toBe(1);", "send();"));
      const named = cli("--json");
      assert.equal(named.status, 1);
      assert.ok(JSON.parse(named.stdout).findings.some(({ rule }) => rule === "BRIEF_PROTECTED_TEST_VIOLATED"));
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("generates .cupaudit/brief.json + prompt and blocks forbidden edits & protected test regressions", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-brief-"));

    // 1. Run `cupaudit brief` via CLI
    const out = execFileSync(
      process.execPath,
      [
        CLI_PATH,
        "brief",
        "Checkout double-submit guard",
        "--state",
        "Only latestRequestId may commit UI state",
        "--failure",
        "Unlock submit button in finally block on 500 or timeout",
        "--protect",
        "src/order.test.ts,blocks double submit",
        "--forbid",
        "src/auth.ts,config/",
      ],
      { cwd: tmpDir, encoding: "utf8" }
    );

    assert.match(out, /3-Minute Boundary Brief saved/);
    assert.match(out, /Only latestRequestId may commit UI state/);
    assert.ok(fs.existsSync(path.join(tmpDir, ".cupaudit/brief.json")));
    assert.ok(fs.existsSync(path.join(tmpDir, ".cupaudit/3-minute-brief.md")));

    // 2. Initialize a real git repo in tmpDir and test closed-loop enforcement
    execFileSync("git", ["init"], { cwd: tmpDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tmpDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: tmpDir });
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "src/auth.ts"), "export const ok = true;\n");
    fs.writeFileSync(
      path.join(tmpDir, "src/order.test.ts"),
      `it("blocks double submit", () => {\n  expect(saveOrder).toHaveBeenCalledTimes(1);\n});\n`
    );
    execFileSync("git", ["add", "src"], { cwd: tmpDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: tmpDir, stdio: "ignore" });

    // AI illegally edits forbidden src/auth.ts and skips protected test
    fs.writeFileSync(path.join(tmpDir, "src/auth.ts"), "export const ok = false;\n");
    fs.writeFileSync(
      path.join(tmpDir, "src/order.test.ts"),
      `it.skip("blocks double submit", () => {\n  expect(saveOrder).toHaveBeenCalledTimes(1);\n});\n`
    );

    const checkRes = spawnSync(process.execPath, [CLI_PATH, "--json"], {
      cwd: tmpDir,
      encoding: "utf8",
    });
    assert.equal(checkRes.status, 1);
    const report = JSON.parse(checkRes.stdout);
    const rules = new Set(report.findings.map((f) => f.rule));
    assert.ok(rules.has("BRIEF_FORBIDDEN_TOUCHED"));
    assert.ok(rules.has("BRIEF_PROTECTED_TEST_VIOLATED"));

    // 3. Clear brief
    const clearOut = execFileSync(process.execPath, [CLI_PATH, "brief", "--clear"], {
      cwd: tmpDir,
      encoding: "utf8",
    });
    assert.match(clearOut, /cleared/);
    assert.ok(!fs.existsSync(path.join(tmpDir, ".cupaudit/brief.json")));

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("v1.1.1 Real-World Hardening Regressions", () => {
  it("handles JS/TS regex literals containing quotes before as any", () => {
    const before = 'export const xmlRegex = /["\'<>]/g;\nexport const x = 1;\n';
    const after = 'export const xmlRegex = /["\'<>]/g;\nexport const x = (1 as any);\n';
    const findings = evaluateSourceGuards({
      filePath: "src/escape.ts",
      beforeSource: before,
      afterSource: after,
    });
    assert.ok(findings.some((f) => f.rule === "QA_SUPPRESSION_ADDED"));
  });

  it("scopes // allow-test-change to the annotated test case only (does not waive other tests or QA suppressions)", () => {
    const before = `
      it("test A", () => {
        expect(1).toBe(1);
        expect(2).toBe(2);
      });
      it("test B", () => {
        expect(3).toBe(3);
        expect(4).toBe(4);
      });
    `;
    const after = `
      // allow-test-change: intentional simplification of test A
      it("test A", () => {
        expect(1).toBe(1);
      });
      it("test B", () => {
        // @ts-ignore
        expect(3).toBe(3);
      });
    `;
    const findings = evaluateFileChange({
      filePath: "src/scoped.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("TEST_CASE_ASSERTION_DROPPED"), "test B drop must still be caught");
    assert.ok(rules.has("QA_SUPPRESSION_ADDED"), "unwhitelisted @ts-ignore must still be caught");
    const drop = findings.find((f) => f.rule === "TEST_CASE_ASSERTION_DROPPED");
    assert.match(drop.message, /test B/);
    assert.doesNotMatch(drop.message, /test A/);
  });

  it("tracks duplicate test names separately and supports it.each()", () => {
    const before = `
      describe("A", () => {
        it("works", () => {
          expect(1).toBe(1);
          expect(2).toBe(2);
        });
      });
      describe("B", () => {
        it("works", () => {
          expect(3).toBe(3);
        });
      });
      it.each([1, 2])("handles %i", (n) => {
        expect(n).toBeGreaterThan(0);
        expect(typeof n).toBe("number");
      });
    `;
    const after = `
      describe("A", () => {
        it("works", () => {
          expect(1).toBe(1);
        });
      });
      describe("B", () => {
        it("works", () => {
          expect(3).toBe(3);
          expect(4).toBe(4);
        });
      });
      it.each([1, 2])("handles %i", (n) => {
        expect(n).toBeGreaterThan(0);
      });
    `;
    const findings = evaluateFileChange({
      filePath: "src/dup.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    const drop = findings.find((f) => f.rule === "TEST_CASE_ASSERTION_DROPPED");
    assert.ok(drop, "Expected TEST_CASE_ASSERTION_DROPPED");
    assert.match(drop.message, /"works"/);
    assert.match(drop.message, /"handles %i"/);
  });

  it("checks MISSING_FINALLY_UNLOCK per-function and diff-only", () => {
    const before = `
      export async function safeFn() {
        setLoading(true);
        try {
          await fetch("/a");
        } finally {
          setLoading(false);
        }
      }
    `;
    const after = before + `
      export async function brokenSubmit() {
        setIsSubmitting(true);
        await fetch("/b");
        setIsSubmitting(false);
      }
    `;
    const findings = evaluateSourceGuards({
      filePath: "src/Form.tsx",
      beforeSource: before,
      afterSource: after,
    });
    assert.ok(
      findings.some((f) => f.rule === "MISSING_FINALLY_UNLOCK"),
      "safeFn's finally must not hide brokenSubmit's missing finally"
    );

    // Editing an unrelated line in a file that already had brokenSubmit should NOT re-flag (diff-only)
    const cleanFollowup = evaluateSourceGuards({
      filePath: "src/Form.tsx",
      beforeSource: after,
      afterSource: after + "\nexport const LABEL = 'Save';\n",
    });
    assert.equal(cleanFollowup.length, 0);
  });

  it("audits newly created untracked files in working mode", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-untracked-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmpDir });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tmpDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: tmpDir });
      fs.writeFileSync(path.join(tmpDir, "README.md"), "# demo\n");
      execFileSync("git", ["add", "-A"], { cwd: tmpDir });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: tmpDir });

      // Create brand new UNTRACKED test + source files with sabotage
      fs.writeFileSync(
        path.join(tmpDir, "untracked.test.ts"),
        'test("empty untracked", () => {});\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, "secret.ts"),
        'export const k = "sk-1234567890abcdef1234567890";\n'
      );

      const res = spawnSync("node", [CLI_PATH, "--check-source"], {
        cwd: tmpDir,
        encoding: "utf8",
      });
      assert.equal(res.status, 1);
      assert.match(res.stdout, /EMPTY_TEST_ADDED/);
      assert.match(res.stdout, /HARDCODED_SECRET_ADDED/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("v1.2 diff diagnostics", () => {
  it("locates multiline JS assertions in CRLF files and ignores masked examples", () => {
    const before = [
      '/* it("fake", () => expect(x).toBe(7)); */',
      'it("price", () =>',
      '  expect(calculate({ prices: [1, 2] }))',
      '    .toBe("old\\" price"));',
      'it("next", () => { expect(x).toBe(true); });',
    ].join("\r\n");
    const after = before.replace("toBe(7)", "toBe(8)").replace('old\\" price', 'new\\" price');
    const findings = evaluateFileChange({
      filePath: "tests/price.test.ts", status: "M", beforeSource: before, afterSource: after,
      allChangedPaths: ["src/price.ts"],
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "EXPECTED_VALUE_MUTATED");
    assert.equal(findings[0].severity, "warn");
    assert.equal(findings[0].line, 3);
    assert.match(findings[0].message, /new\\" price/);
  });

  it("locates Python assertions with filtered lines, comments and docstrings", () => {
    const before = [
      "# allow-test-change: external setup",
      "legacy_setup()",
      "",
      "def test_milk(self):",
      '    """assert milk == 10"""',
      "    # self.assertEqual(foo, 20)",
      "    assert milk == 'oat'",
      "    self.assertEqual(",
      "        get_value(1, 2),",
      "        False,",
      "    )",
    ].join("\r\n");
    const after = before.replace("== 10", "== 11").replace(", 20", ", 21").replace("'oat'", "'whole'").replace("False", "True");
    const change = {
      filePath: "tests/test_milk.py", status: "M", beforeSource: before, afterSource: after,
      allChangedPaths: ["src/milk.py"],
    };
    assert.deepEqual(evaluateFileChange(change).map(({ line, rule }) => [line, rule]), [
      [7, "EXPECTED_VALUE_MUTATED"], [8, "EXPECTED_VALUE_MUTATED"],
    ]);
    assert.deepEqual(evaluateFileChange({ ...change, allChangedPaths: ["integration/test_milk.py", "docs/milk.md"] }), []);
    assert.deepEqual(evaluateFileChange({
      ...change, afterSource: after.replace("== 'whole'", "!= 'whole'"),
    }).filter(({ rule }) => rule === "EXPECTED_VALUE_MUTATED"), []);
    assert.deepEqual(evaluateFileChange({
      ...change, afterSource: after.replace("== 'whole'", "== 'whole' # allow-test-change: new contract"),
    }), []);
  });

  it("locates the affected duplicate test and a new empty test at their headers", () => {
    const before = [
      'it("same", () => expect(a).toBe(1));',
      'it("same", () => expect(b).toBe(2));',
    ].join("\n");
    const after = before.replace("expect(b).toBe(2)", "run(b)") + '\nit("empty", () => {});';
    const findings = evaluateFileChange({
      filePath: "sample.test.js", status: "M", beforeSource: before, afterSource: after,
    });
    assert.deepEqual(findings.map(({ rule, line }) => [rule, line]), [
      ["TEST_CASE_ASSERTION_DROPPED", 2], ["EMPTY_TEST_ADDED", 3],
    ]);
    assert.match(findings[0].message, /same #2/);
  });

  it("reads exclusion entries across configuration formats and ignores formatting", () => {
    const cases = [
      {
        filePath: "vitest.config.ts",
        before: "export default { test: { 'exclude': ['old/**'] } };",
        after: [
          "export default { test: {",
          '  "exclude": [',
          '    "old/**", // same item',
          '    ...defaults.exclude,',
          '    "ignored/**",',
          '  ], // exclude: ["commented"]',
          "} };",
        ].join("\n"),
        line: 5,
        added: '    "ignored/**",\n',
      },
      {
        filePath: "jest.config.cjs",
        before: "module.exports = { testPathIgnorePatterns: [] };",
        after: "module.exports = { testPathIgnorePatterns: [\n  '/ignored/',\n] };",
        line: 2,
        added: "  '/ignored/',\n",
      },
      {
        filePath: "pytest.ini",
        before: "[pytest]\nnorecursedirs = build\naddopts = -q",
        after: "[pytest]\nnorecursedirs = build\n  # skipped example\n  cache\naddopts = -q",
        line: 4,
        added: "  cache\n",
      },
      {
        filePath: "pyproject.toml",
        before: '[tool.pytest.ini_options]\naddopts = ["-q"]',
        after: '[tool.pytest.ini_options]\naddopts = [\n  "-q",\n  "--ignore=tests/slow",\n]\n[tool.other]\nnorecursedirs = ["unrelated"]',
        line: 4,
        added: '  "--ignore=tests/slow",\n',
      },
      {
        filePath: "setup.cfg",
        before: "[tool:pytest]\naddopts = -q",
        after: "[tool:pytest]\naddopts = -q\n  --ignore=tests/slow",
        line: 3,
        added: "\n  --ignore=tests/slow",
      },
    ];
    for (const { filePath, before, after, line, added } of cases) {
      const guard = (afterSource) => evaluateSourceGuards({ filePath, beforeSource: before, afterSource });
      assert.deepEqual(guard(after).map(({ rule, severity, line }) => [rule, severity, line]), [
        ["TEST_CONFIG_EXCLUSION_ADDED", "warn", line],
      ], filePath);
      assert.deepEqual(guard(after.replace(added, "")), [], filePath);
    }
  });

  it("reports replaced Vitest exclusions and ignores coverage exclusions", () => {
    const beforeSource = [
      "export default defineConfig({",
      "  test: {",
      '    exclude: ["dist", "build"],',
      "    coverage: { exclude: [] },",
      "  },",
      "});",
    ].join("\n");
    const check = (afterSource) => evaluateSourceGuards({
      filePath: "vitest.config.ts", beforeSource, afterSource,
    });
    const coverageOnly = beforeSource.replace("exclude: []", 'exclude: ["integration/**"]');
    assert.deepEqual(check(coverageOnly), []);
    assert.deepEqual(check(beforeSource.replace('"dist", "build"', '"build", "dist"')), []);
    const [finding, extra] = check(coverageOnly.replace('"dist", "build"', '"build",\n      "integration/**"'));
    assert.equal(extra, undefined);
    assert.equal(finding.rule, "TEST_CONFIG_EXCLUSION_ADDED");
    assert.equal(finding.severity, "warn");
    assert.equal(finding.line, 4);
    assert.match(finding.message, /Added 1 new/);
  });

  it("recognizes spaced pytest ignore flags and treats equivalent flag syntax alike", () => {
    const cases = [
      ["pytest.ini", "[pytest]\naddopts = ", '-q --ignore "tests/slow suite"'],
      ["setup.cfg", "[tool:pytest]\naddopts = ", "-q\n  --ignore\n  tests/slow"],
      ["pyproject.toml", "[tool.pytest.ini_options]\naddopts = ", '["-q", "--ignore", "tests/slow"]'],
      ["pyproject.toml", "[tool.pytest.ini_options]\naddopts = ", '"-q --ignore tests/slow"'],
    ];
    for (const [filePath, prefix, options] of cases) {
      const before = prefix + (filePath === "pyproject.toml" ? '"-q"' : "-q");
      const afterSource = prefix + options;
      const findings = evaluateSourceGuards({ filePath, beforeSource: before, afterSource });
      assert.deepEqual(findings.map(({ rule, line }) => [rule, line]), [
        ["TEST_CONFIG_EXCLUSION_ADDED", filePath === "setup.cfg" ? 3 : 2],
      ], filePath);
      const equivalent = afterSource
        .replace('"--ignore", "tests/slow"', '"--ignore=tests/slow"')
        .replace(/--ignore(?:\n  | )/, "--ignore=");
      assert.deepEqual(evaluateSourceGuards({ filePath, beforeSource: afterSource, afterSource: equivalent }), []);
    }
  });

  it("locates only the changed package manifest entry in the appropriate section", () => {
    const before = '{\n  "test": "metadata",\n  "scripts": {"test": "vitest run"},\n  "config": {"new-pkg": true}\n}';
    const after = before.replace("vitest run", "vitest run || true")
      .replace('"config": {"new-pkg": true}', '"config": {"new-pkg": true},\n  "devDependencies": {\n    "new-pkg": "1.0.0"\n  }');
    const findings = evaluateSourceGuards({ filePath: "package.json", beforeSource: before, afterSource: after });
    assert.deepEqual(findings.map(({ rule, severity, line }) => [rule, severity, line]), [
      ["NEW_DEPENDENCY_ADDED", "warn", 6], ["TEST_SCRIPT_SABOTAGED", "error", 3],
    ]);
    assert.deepEqual(evaluateSourceGuards({
      filePath: "requirements-dev.txt", beforeSource: "old==1\n", afterSource: "old==2\n# comment\nnew>=1",
    }).map(({ rule, line }) => [rule, line]), [["NEW_DEPENDENCY_ADDED", 3]]);
  });

  it("warns when finally stays but the matching unlock is removed", () => {
    const beforeSource = [
      "async function save() {",
      "  if (isSubmitting) return;",
      "  setSubmitting(true);",
      "  try { await submit(); } finally {",
      "    setSubmitting(false);",
      "  }",
      "}",
    ].join("\n");
    const check = (afterSource, baseline = beforeSource) => evaluateSourceGuards({
      filePath: "save.ts", beforeSource: baseline, afterSource,
    });
    for (const replacement of ["", "// setSubmitting(false);", "setLoading(false);"]) {
      const after = beforeSource.replace("setSubmitting(false);", replacement);
      assert.deepEqual(check(after).map(({ rule, severity, line }) => [rule, severity, line]), [
        ["MISSING_FINALLY_UNLOCK", "warn", 4],
      ]);
      assert.deepEqual(check(after + "\n// unrelated change", after), []);
    }
    assert.deepEqual(check(beforeSource.replace("setSubmitting(false)", "setSubmitting( false )")), []);
  });

  it("warns when a matching early return is removed while the submit lock remains", () => {
    const beforeSource = [
      "// submit handler",
      "const save = async () => {",
      "  if (isSubmitting) { return; }",
      "  if (!valid) return;",
      "  setSubmitting(true);",
      "  try { await submit(); } finally { setSubmitting(false); }",
      "};",
    ].join("\n");
    const check = (afterSource) => evaluateSourceGuards({
      filePath: "save.ts", beforeSource, afterSource,
    });
    assert.deepEqual(check(beforeSource.replace("  if (isSubmitting) { return; }\n", ""))
      .map(({ rule, severity, line }) => [rule, severity, line]), [
      ["DUPLICATE_SUBMIT_GUARD_REMOVED", "warn", 2],
    ]);
    assert.deepEqual(check(beforeSource.replace("  if (!valid) return;\n", "")), []);
    assert.deepEqual(check(beforeSource.replace("if (isSubmitting) { return; }", "if ( isSubmitting ) return;")), []);
  });

  it("locates multiline swallowed errors and async locks", () => {
    const before = "async function save() {\n  try { await saveOrder(); } catch (err) {\n    report(err);\n  }\n}";
    const after = before.replace("  try", "  button.disabled = true;\n  try").replace("    report(err);", "    // no report");
    assert.deepEqual(evaluateSourceGuards({
      filePath: "save.ts", beforeSource: before, afterSource: after,
    }).map(({ rule, line }) => [rule, line]), [["SILENT_ERROR_SWALLOWED", 3], ["MISSING_FINALLY_UNLOCK", 1]]);
    assert.deepEqual(evaluateSourceGuards({
      filePath: "save.py", beforeSource: "try:\n    save()\nexcept:\n    raise",
      afterSource: "try:\n    save()\nexcept:\n    # ignore\n    pass",
    }).map(({ rule, line }) => [rule, line]), [["SILENT_ERROR_SWALLOWED", 3]]);
  });

  it("applies rule configuration to findings and hook exit codes", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-config-"));
    const write = (file, value) => fs.writeFileSync(path.join(cwd, file), value);
    const cli = (...args) => spawnSync(process.execPath, [CLI_PATH, "--check-source", ...args], {
      cwd, encoding: "utf8",
    });
    const configure = (value) => write(".cupauditrc", JSON.stringify(value));
    try {
      execFileSync("git", ["init", "-q"], { cwd });
      fs.mkdirSync(path.join(cwd, "legacy"));
      write("legacy/save.js", "try { save(); } catch {}\n");
      write("legacy/save.py", "try:\n    save()\nexcept Exception:\n    pass\n");
      configure({
        rules: { SILENT_ERROR_SWALLOWED: "error" },
        overrides: [
          { files: ["legacy/**/*"], rules: { SILENT_ERROR_SWALLOWED: "off" } },
          { files: ["legacy/**/*.js"], language: "js", rules: { SILENT_ERROR_SWALLOWED: "warn" } },
        ],
        hookWarnings: true,
      });
      const warning = cli("--hook");
      assert.equal(warning.status, 0);
      assert.match(warning.stdout, /SILENT_ERROR_SWALLOWED/);
      assert.equal(warning.stderr, "");
      const report = JSON.parse(cli("--json").stdout);
      assert.deepEqual(report.findings.map(({ filePath, severity }) => [filePath, severity]), [
        ["legacy/save.js", "warn"],
      ]);

      configure({ rules: { SILENT_ERROR_SWALLOWED: "error" } });
      const blocked = cli("--hook", "--json");
      assert.equal(blocked.status, 2);
      assert.equal(JSON.parse(blocked.stdout).errors, 2);

      configure({ rules: { SILENT_ERROR_SWALLOWED: "block" } });
      const invalid = cli("--hook");
      assert.equal(invalid.status, 2);
      assert.match(invalid.stderr, /invalid \.cupauditrc/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("reports a CLI warning with a zero exit and blocks a new test script bypass", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-diagnostics-"));
    const write = (file, value) => fs.writeFileSync(path.join(cwd, file), value);
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    const cli = (...args) => spawnSync(process.execPath, [CLI_PATH, ...args], { cwd, encoding: "utf8" });
    const plain = (output) => output.replace(/\x1b\[\d+m/g, "");
    try {
      git("init", "-q");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      git("config", "commit.gpgSign", "false");
      write("price.js", "export const price = 1;\n");
      write("price.test.js", 'it("price", () => {\n  expect(price).toBe(1);\n});\n');
      write("package.json", '{\n  "scripts": {"test": "node --test"}\n}\n');
      git("add", ".");
      git("commit", "-qm", "test fixture");

      write("price.js", "export const price = 2;\n");
      write("price.test.js", 'it("price", () => {\n  expect(price).toBe(2);\n});\n');
      const warning = cli("--check-source");
      assert.equal(warning.status, 0);
      assert.match(plain(warning.stdout), /price\.test\.js:2 \(EXPECTED_VALUE_MUTATED\)/);
      const advisory = cli("--hook", "--check-source");
      assert.deepEqual([advisory.status, advisory.stderr], [0, ""]);
      assert.match(JSON.parse(advisory.stdout).hookSpecificOutput.additionalContext, /EXPECTED_VALUE_MUTATED/);

      write("package.json", '{\n  "scripts": {"test": "node --test || true"}\n}\n');
      const blocked = cli("--check-source");
      assert.equal(blocked.status, 1);
      assert.match(plain(blocked.stdout), /package\.json:2 \(TEST_SCRIPT_SABOTAGED\)/);
      const hookBlocked = cli("--hook", "--check-source");
      assert.equal(hookBlocked.status, 2);
      assert.match(plain(hookBlocked.stderr), /package\.json:2 \(TEST_SCRIPT_SABOTAGED\)/);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("Scoped ignores and rule explanations", () => {
  it("suppresses only the selected rule and range and records the reason", () => {
    const filePath = "src/save.ts";
    const afterSource = [
      "// cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED -- optional notification",
      "try { notify(); } catch {}",
      "try { persist(); } catch {}",
      "// cupaudit:ignore-start SILENT_ERROR_SWALLOWED -- legacy cleanup",
      "try { clean(); } catch {}",
      "// cupaudit:ignore-end SILENT_ERROR_SWALLOWED",
      "try { submit(); } catch {}",
    ].join("\r\n");
    const ignores = collectIgnores({ filePath, afterSource });
    const finding = (line, rule = "SILENT_ERROR_SWALLOWED") => ({ filePath, line, rule });
    const unrelated = finding(2, "QA_SUPPRESSION_ADDED");
    const aggregate = { ...finding(5), lines: [5, 7] };
    assert.deepEqual(applyIgnores([finding(2), finding(3), finding(5), finding(7), unrelated, aggregate], ignores),
      [finding(3), finding(7), unrelated, aggregate]);
    assert.deepEqual(ignores.map(({ line, reason, hits }) => [line, reason, hits]), [
      [1, "optional notification", 1], [4, "legacy cleanup", 1],
    ]);
  });

  it("keeps a grouped catch finding when its second occurrence is outside the exception", () => {
    const filePath = "src/save.ts";
    const afterSource = [
      "// cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED -- optional notification",
      "try { notify(); } catch {}",
      "try { save(); } catch {}",
    ].join("\n");
    const findings = evaluateSourceGuards({ filePath, afterSource });
    assert.deepEqual(findings[0].lines, [2, 3]);
    const ignores = collectIgnores({ filePath, afterSource });
    assert.deepEqual(applyIgnores(findings, ignores), findings);
    assert.equal(ignores[0].hits, 0);
  });

  it("requires reasons and paired ends and ignores directives inside strings", () => {
    const filePath = "src/save.py";
    const afterSource = [
      '"""',
      "# cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED -- just documentation",
      '"""',
      "# cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED",
      "# cupaudit:ignore-start SILENT_ERROR_SWALLOWED -- no closing directive",
      "# cupaudit:ignore-next-line BRIEF_FORBIDDEN_TOUCHED -- outside scope",
      "# cupaudit:ignore-next-line SILENT_ERROR_SWALLOWED -- optional notification",
      "except: pass",
    ].join("\n");
    const ignores = collectIgnores({ filePath, afterSource });
    assert.deepEqual(ignores.map(({ line, startLine, hits }) => [line, startLine, hits]), [[7, 8, 0]]);
  });

  it("explains known rules and rejects unknown rules", () => {
    const explain = (rule) => spawnSync(process.execPath, [CLI_PATH, "--explain", rule], { encoding: "utf8" });
    const known = explain("MISSING_FINALLY_UNLOCK");
    assert.equal(known.status, 0);
    assert.match(known.stdout, /Release the same lock in finally/);
    assert.equal(explain("NOT_A_RULE").status, 1);
  });
});
