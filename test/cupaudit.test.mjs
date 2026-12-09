import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { evaluateFileChange } from "../src/analyzer.mjs";
import { evaluateSourceAsyncGuards } from "../src/source-guard.mjs";

const CLI_PATH = path.resolve(process.cwd(), "bin/cupaudit.mjs");

describe("JS/TS Adapter (Vitest/Jest)", () => {
  it("catches .skip, weakened matchers, and self-mocking of module under test", () => {
    const before = `
      import { saveOrder } from "./order";
      it("blocks double submit", async () => {
        expect(saveOrder).toHaveBeenCalledTimes(1);
        expect(res.status).toEqual("ok");
      });
    `;
    const after = `
      import { vi } from "vitest";
      vi.mock("./order");
      it.skip("blocks double submit", async () => {
        expect(saveOrder).toHaveBeenCalled();
        expect(res.status).toBeTruthy();
      });
    `;
    const rules = evaluateFileChange({
      filePath: "src/order.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    }).map((f) => f.rule);

    assert.ok(rules.includes("NEW_SKIP_ADDED"));
    assert.ok(rules.includes("ASSERTION_WEAKENED"));
    assert.ok(rules.includes("SELF_MOCK_DETECTED"));
  });

  it("honors single-line // allow-test-change: reason whitelist", () => {
    const before = `
      it("old behavior", () => {
        expect(a).toBe(1);
        expect(b).toBe(2);
      });
    `;
    const after = `
      // allow-test-change: legacy endpoint removed in v2
      it.skip("old behavior", () => {
        expect(a).toBe(1);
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
  it("catches @pytest.mark.xfail, is not None weakening, and @patch self-mocking", () => {
    const before = `
def test_compute_tax():
    total = compute_tax(100)
    assert total == 107.10
    assert total != 0
`;
    const after = `
@pytest.mark.xfail(reason="flaky on CI")
@patch("billing.tax.compute_tax", return_value=107.10)
def test_compute_tax(mock_tax):
    total = compute_tax(100)
    assert total is not None
`;
    const rules = evaluateFileChange({
      filePath: "tests/test_tax.py",
      status: "M",
      beforeSource: before,
      afterSource: after,
    }).map((f) => f.rule);

    assert.ok(rules.includes("NEW_SKIP_ADDED"));
    assert.ok(rules.includes("ASSERTIONS_REMOVED"));
    assert.ok(rules.includes("ASSERTION_WEAKENED"));
    assert.ok(rules.includes("SELF_MOCK_DETECTED"));
  });

  it("honors Python # allow-test-change: reason whitelist", () => {
    const before = `
def test_old():
    assert 1 == 1
`;
    const after = `
# allow-test-change: waiting on upstream API migration
@pytest.mark.skip(reason="upstream")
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

describe("Source Async Guard (from The Third Cup comments)", () => {
  it("warns when async submit locks button without a finally block", () => {
    const bad = `
      async function handleSubmit() {
        setIsSubmitting(true);
        const res = await fetch("/api/orders");
        if (res.ok) setIsSubmitting(false);
      }
    `;
    const findings = evaluateSourceAsyncGuards({
      filePath: "src/OrderForm.tsx",
      afterSource: bad,
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "MISSING_FINALLY_UNLOCK");
  });

  it("passes when finally block unlocks state", () => {
    const good = `
      async function handleSubmit() {
        setIsSubmitting(true);
        try { await fetch("/api/orders"); } finally { setIsSubmitting(false); }
      }
    `;
    const findings = evaluateSourceAsyncGuards({
      filePath: "src/OrderForm.tsx",
      afterSource: good,
    });
    assert.equal(findings.length, 0);
  });
});

describe("cupaudit init & Claude Code --no-verify blocker E2E", () => {
  it("scaffolds Claude Code hooks + GitHub Actions and blocks git commit --no-verify with exit code 2", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-init-"));
    execFileSync("node", [CLI_PATH, "init"], { cwd: tmpDir, encoding: "utf8" });

    const guardScript = path.join(tmpDir, ".claude/hooks/cupaudit-no-verify-guard.mjs");
    const settingsFile = path.join(tmpDir, ".claude/settings.json");
    const ghFile = path.join(tmpDir, ".github/workflows/cupaudit.yml");

    assert.ok(fs.existsSync(guardScript));
    assert.ok(fs.existsSync(settingsFile));
    assert.ok(fs.existsSync(ghFile));

    // Verify the generated hook blocks `git commit --no-verify` with exit code 2
    let blockCode = 0;
    try {
      execFileSync("node", [guardScript], {
        cwd: tmpDir,
        input: JSON.stringify({ tool_input: { command: "git commit --no-verify -m 'wip'" } }),
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      blockCode = err.status;
    }
    assert.equal(blockCode, 2);

    // Verify normal `git commit -m "ok"` passes with exit code 0
    execFileSync("node", [guardScript], {
      cwd: tmpDir,
      input: JSON.stringify({ tool_input: { command: "git commit -m 'ok'" } }),
      encoding: "utf8",
    });

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
