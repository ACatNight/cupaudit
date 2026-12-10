import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

import { evaluateFileChange } from "../src/analyzer.mjs";
import { evaluateSourceGuards } from "../src/source-guard.mjs";
import { runInit } from "../src/init.mjs";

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
  it("scaffolds Claude, Codex, and GitHub files and blocks dangerous shell commands with exit code 2", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-init-"));
    const created = runInit({ cwd: tmpDir, claude: true, codex: true, github: true });
    assert.equal(created.length, 5);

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
        "order.test.ts,blocks double submit",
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
