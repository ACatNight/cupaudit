import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { theme } from "../src/workflow/theme.mjs";
import { formatDoctorReport, formatFindingsReport, formatPassSummary } from "../src/workflow/cli/format.mjs";
import { formatGithubSummary } from "../src/workflow/reporters/github-summary.mjs";
import { formatHtmlReport } from "../src/optional/reporters/html.mjs";

const PACKAGE_VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const BIN = fileURLToPath(new URL("../bin/cupaudit.mjs", import.meta.url));

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-ui-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Dev"], { cwd: dir });
  return dir;
}

describe("UI, Theme, GitHub Summary & HTML Reporter", () => {
  it("enables caramel truecolor brand accent when COLORTERM=truecolor and disables on NO_COLOR", () => {
    const prev = { ...process.env };
    try {
      delete process.env.NO_COLOR;
      process.env.TERM = "xterm-256color";
      process.env.FORCE_COLOR = "1";
      process.env.COLORTERM = "truecolor";
      const t = theme({ isTTY: true });
      assert.equal(t.BRAND, "\x1b[38;2;212;149;94m");
      assert.equal(t.ok, "✓");

      process.env.NO_COLOR = "1";
      const plain = theme({ isTTY: true });
      assert.equal(plain.BRAND, "");
      assert.equal(plain.ok, "[OK]");
    } finally {
      process.env = prev;
    }
  });

  it("formats file-grouped findings with 1-line code frames, summary bar, and aligned doctor report", () => {
    const sourceMap = new Map([
      ["src/order.test.ts", 'import { it, expect } from "vitest";\nit.skip("saves order", () => {\n  expect(1).toBe(1);\n});\n'],
    ]);
    const out = formatFindingsReport({
      findings: [
        { filePath: "src/order.test.ts", line: 2, severity: "error", rule: "NEW_SKIP_ADDED", message: "Added 1 skipped test." },
      ],
      errors: [{ severity: "error" }],
      warnings: [],
      testCount: 1,
      sourceCount: 0,
      mode: "working",
      warnOnly: false,
      sourceMap,
      elapsedMs: 42,
      plain: true,
    });
    assert.match(out, /src\/order\.test\.ts:2 \(NEW_SKIP_ADDED\)/);
    assert.match(out, /2 │ it\.skip\("saves order"/);
    assert.match(out, /1 blocked \| 1 file \| 42ms/);

    const pass = formatPassSummary({ testCount: 2, sourceCount: 1, elapsedMs: 18, stream: { isTTY: false } });
    assert.match(pass, /cupaudit passed/);
    assert.match(pass, /18ms/);

    const doc = formatDoctorReport([
      { name: "Node.js", ok: true, detail: "v22.0.0" },
      { name: "Active Brief", ok: false, detail: "Invalid JSON" },
    ], { isTTY: false });
    assert.match(doc, /\[OK\] Node\.js/);
    assert.match(doc, /\[X\] Active Brief/);
  });

  it("generates GitHub Actions Step Summary Markdown and XSS-safe single-file HTML report", () => {
    const md = formatGithubSummary({
      findings: [{ filePath: "src/a.test.ts", line: 4, severity: "error", rule: "NEW_SKIP_ADDED", message: "Skipped | test" }],
      errors: [{ severity: "error" }],
      warnings: [],
      testCount: 1,
      sourceCount: 0,
      elapsedMs: 25,
    });
    assert.ok(md.includes(`## cupaudit v${PACKAGE_VERSION} — BLOCKED`));
    assert.match(md, /\| `BLOCK` \| `src\/a\.test\.ts:4` \| `NEW_SKIP_ADDED` \| Skipped \\\| test \|/);

    const html = formatHtmlReport({
      findings: [{ filePath: "src/<xss>.test.ts", line: 1, severity: "error", rule: "NEW_SKIP_ADDED", message: '<script>alert(1)</script>' }],
      errors: [{ severity: "error" }],
      warnings: [],
      testCount: 1,
      sourceCount: 0,
      sourceMap: new Map([["src/<xss>.test.ts", 'it.skip("<img onerror=1>", () => {});\n']]),
      elapsedMs: 19,
    });
    assert.match(html, /^<!doctype html>/i);
    assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /C2_NO_REWARD_HACKING/);
  });

  it("CLI writes --html file and appends to GITHUB_STEP_SUMMARY automatically", () => {
    const dir = makeRepo();
    const summaryFile = path.join(dir, "gh-summary.md");
    const htmlFile = path.join(dir, "reports", "audit.html");
    try {
      fs.writeFileSync(path.join(dir, "app.test.js"), 'it("works", () => { expect(1).toBe(1); });\n');
      execFileSync("git", ["add", "."], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

      fs.writeFileSync(path.join(dir, "app.test.js"), 'it.skip("works", () => { expect(1).toBe(1); });\n');

      const res = spawnSync(process.execPath, [BIN, "--html", htmlFile], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GITHUB_STEP_SUMMARY: summaryFile },
      });
      assert.equal(res.status, 1);
      assert.ok(fs.existsSync(htmlFile), "HTML report should be created");
      assert.match(fs.readFileSync(htmlFile, "utf8"), /NEW_SKIP_ADDED/);
      assert.ok(fs.existsSync(summaryFile), "GITHUB_STEP_SUMMARY should be populated");
      assert.ok(fs.readFileSync(summaryFile, "utf8").includes(`cupaudit v${PACKAGE_VERSION} — BLOCKED`));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
