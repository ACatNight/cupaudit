import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/cupaudit.mjs", import.meta.url));

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-ux-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = (entry, ...args) => spawnSync(process.execPath, [entry, ...args], {
    cwd, encoding: "utf8", input: "{}", env: { ...process.env, FORCE_COLOR: "1", NO_COLOR: "1" },
  });
  const write = (rel, content) => fs.writeFileSync(path.join(cwd, rel), content);
  assert.equal(spawnSync("git", ["init", "-q"], { cwd }).status, 0);
  return { cwd, run, write };
}

test("hook outputs distinguish clean, advisory, blocking, trial and invalid configuration", (t) => {
  const { run, write } = fixture(t);
  assert.deepEqual(run(cli, "--hook").stdout, "");
  assert.match(run(cli).stdout, /^\[OK\]/);
  write("live.js", "try { save(); } catch {}\n");
  const scan = (...args) => run(cli, "--hook", "--check-source", ...args);
  const warning = scan();
  assert.equal(warning.status, 0);
  assert.match(JSON.parse(warning.stdout).hookSpecificOutput.additionalContext,
    /\[WARN\] live\.js:1 \(SILENT_ERROR_SWALLOWED\)/);
  assert.doesNotMatch(warning.stdout, /\\u001b|\x1b/);
  write(".cupauditrc", '{"hookWarnings":false}');
  assert.equal(scan().stdout, "");
  write(".cupauditrc", '{"rules":{"SILENT_ERROR_SWALLOWED":"error"}}');
  const blocked = scan();
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /\[BLOCK\]/);
  assert.equal(blocked.stdout, "");
  const trial = scan("--warn-only");
  assert.equal(trial.status, 0);
  assert.match(JSON.parse(trial.stdout).hookSpecificOutput.additionalContext, /--warn-only/);
  const report = scan("--no-fail", "--json");
  assert.equal(report.status, 0);
  assert.equal(JSON.parse(report.stdout).warnOnly, true);
  assert.equal(JSON.parse(report.stdout).errors, 1);
  write(".cupauditrc", "{");
  assert.equal(scan("--warn-only").status, 1);
});

test("generated runner uses a local entry and preserves both hook formats and blocking exit", (t) => {
  const { cwd, run, write } = fixture(t);
  assert.equal(run(cli, "init").status, 0);
  const installed = "node_modules/cupaudit/bin";
  fs.mkdirSync(path.join(cwd, installed), { recursive: true });
  const shim = installed + "/cupaudit.mjs";
  write(shim, "import " + JSON.stringify(new URL("../bin/cupaudit.mjs", import.meta.url).href) + ";\n");
  write("live.js", "try { save(); } catch {}\n");
  const runner = (agent, event) => run("." + agent + "/hooks/cupaudit-diff-guard.mjs", event);
  for (const agent of ["claude", "codex"]) {
    const post = runner(agent, "PostToolUse");
    assert.equal(post.status, 0);
    assert.equal(JSON.parse(post.stdout).hookSpecificOutput.hookEventName, "PostToolUse");
  }
  assert.equal(JSON.parse(runner("claude", "Stop").stdout).hookSpecificOutput.hookEventName, "Stop");
  assert.match(JSON.parse(runner("codex", "Stop").stdout).systemMessage, /SILENT_ERROR_SWALLOWED/);
  write(".cupauditrc", '{"rules":{"SILENT_ERROR_SWALLOWED":"error"}}');
  assert.equal(runner("codex", "Stop").status, 2);
  write(shim, "process.exit(17);\n");
  const failed = runner("codex", "Stop");
  assert.equal(failed.status, 2);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /fail-closed.*exit 17/i);
  const warnFailed = run(".codex/hooks/cupaudit-diff-guard.mjs", "Stop", "--warn-only");
  assert.equal(warnFailed.status, 0);
  assert.match(warnFailed.stderr, /Warning: audit runner failed/i);
});

test("doctor and targeted uninstall preserve custom hooks, configuration and modified scripts", (t) => {
  const { cwd, run, write } = fixture(t);
  assert.equal(run(cli, "init").status, 0);
  assert.equal(run(cli, "init").status, 0);
  const doctor = run(cli, "doctor", "--json");
  assert.equal(doctor.status, 0);
  const checks = JSON.parse(doctor.stdout);
  assert.equal(checks.length, 8);
  const lastHook = checks.find(({ name }) => name === "Last hook run");
  assert.equal(lastHook.ok, false);
  assert.equal(lastHook.receipt, null);
  assert.match(lastHook.detail, /No hook run recorded yet.*\/hooks/);
  assert.match(checks.find(({ name }) => name === ".codex/hooks.json").detail, /trust unverified/);
  const config = ".codex/hooks.json";
  const settings = JSON.parse(fs.readFileSync(path.join(cwd, config), "utf8"));
  const custom = { type: "command", command: "node custom.mjs" };
  settings.hooks.Stop[0].hooks.push(custom);
  settings.description = "Custom description";
  write(config, JSON.stringify(settings));
  const runner = ".codex/hooks/cupaudit-diff-guard.mjs";
  write(runner, "// local customization\n");
  assert.equal(run(cli, "uninstall", "--codex").status, 0);
  const after = JSON.parse(fs.readFileSync(path.join(cwd, config), "utf8"));
  assert.deepEqual(after, { description: "Custom description", hooks: { Stop: [{ hooks: [custom] }] } });
  assert.ok(fs.existsSync(path.join(cwd, runner)));
  assert.ok(fs.existsSync(path.join(cwd, ".claude/settings.json")));
  assert.equal(run(cli, "uninstall").status, 0);
  assert.equal(run(cli, "uninstall").status, 0);
  assert.ok(!fs.existsSync(path.join(cwd, ".github/workflows/cupaudit.yml")));
  write(config, "{");
  assert.equal(run(cli, "init", "--codex").status, 1);
  assert.equal(fs.readFileSync(path.join(cwd, config), "utf8"), "{");
});

test("hook execution receipt records PostToolUse/Stop outcomes and incomplete failures for doctor", (t) => {
  const { cwd, run, write } = fixture(t);
  const initRes = run(cli, "init", "--codex");
  assert.equal(initRes.status, 0);
  assert.match(initRes.stdout, /Next steps for OpenAI Codex:/);
  assert.match(initRes.stdout, /1\. Config ready:/);
  assert.match(initRes.stdout, /\/hooks/);
  assert.match(initRes.stdout, /npx cupaudit doctor/);
  assert.match(initRes.stdout, /ACatNight\/cupaudit@v1/);

  const installed = "node_modules/cupaudit/bin";
  fs.mkdirSync(path.join(cwd, installed), { recursive: true });
  const shim = installed + "/cupaudit.mjs";
  write(shim, "import " + JSON.stringify(new URL("../bin/cupaudit.mjs", import.meta.url).href) + ";\n");

  const getLastHook = () => {
    const res = run(cli, "doctor", "--json");
    assert.equal(res.status, 0);
    return JSON.parse(res.stdout).find(({ name }) => name === "Last hook run");
  };

  // 1. Clean PostToolUse pass
  assert.equal(run(".codex/hooks/cupaudit-diff-guard.mjs", "PostToolUse").status, 0);
  let last = getLastHook();
  assert.equal(last.ok, true);
  assert.equal(last.receipt.agent, "codex");
  assert.equal(last.receipt.event, "PostToolUse");
  assert.equal(last.receipt.completed, true);
  assert.equal(last.receipt.outcome, "passed");
  assert.match(last.detail, /\[codex\] PostToolUse completed: passed/);

  // 2. Advisory warning on PostToolUse
  write("live.js", "try { save(); } catch {}\n");
  assert.equal(run(".codex/hooks/cupaudit-diff-guard.mjs", "PostToolUse").status, 0);
  last = getLastHook();
  assert.equal(last.ok, true);
  assert.equal(last.receipt.outcome, "warn");
  assert.equal(last.receipt.warnings, 1);
  assert.equal(last.receipt.errors, 0);

  // 3. Blocking error on Stop
  write(".cupauditrc", '{"rules":{"SILENT_ERROR_SWALLOWED":"error"}}');
  assert.equal(run(".codex/hooks/cupaudit-diff-guard.mjs", "Stop").status, 2);
  last = getLastHook();
  assert.equal(last.ok, true);
  assert.equal(last.receipt.event, "Stop");
  assert.equal(last.receipt.completed, true);
  assert.equal(last.receipt.outcome, "blocked");
  assert.equal(last.receipt.errors, 1);
  assert.match(last.detail, /\[codex\] Stop completed: blocked/);

  // 4. Incomplete runner failure (fail-closed)
  write(shim, "process.exit(17);\n");
  assert.equal(run(".codex/hooks/cupaudit-diff-guard.mjs", "Stop").status, 2);
  last = getLastHook();
  assert.equal(last.ok, false);
  assert.equal(last.receipt.completed, false);
  assert.equal(last.receipt.outcome, "blocked");
  assert.match(last.receipt.detail, /exit 17/);
  assert.match(last.detail, /Stop incomplete: blocked \(exit 17\)/);

  // 5. Direct CLI --hook --hook-event label
  assert.equal(run(cli, "--hook", "--hook-event", "PostToolUse", "--warn-only", "--check-source").status, 0);
  last = getLastHook();
  assert.equal(last.ok, true);
  assert.equal(last.receipt.event, "PostToolUse");
  assert.equal(last.receipt.outcome, "warn");

  // 6. Receipt lives inside .git and never dirties git status
  const status = spawnSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
  assert.equal(status.status, 0);
  assert.doesNotMatch(status.stdout, /cupaudit-last-hook\.json/);
});

test("CLI --help shows compact core view by default and reveals advanced options with --help --all", (t) => {
  const { run } = fixture(t);
  const compact = run(cli, "--help");
  assert.equal(compact.status, 0);
  assert.match(compact.stdout, /cupaudit init/);
  assert.match(compact.stdout, /cupaudit doctor/);
  assert.match(compact.stdout, /--help --all/);
  assert.doesNotMatch(compact.stdout, /--write-ledger/);
  assert.doesNotMatch(compact.stdout, /--strict-governance/);
  assert.doesNotMatch(compact.stdout, /Brief Options/);

  const full = run(cli, "--help", "--all");
  assert.equal(full.status, 0);
  assert.match(full.stdout, /Advanced & Team Commands/);
  assert.match(full.stdout, /Brief Options/);
  assert.match(full.stdout, /--write-ledger/);
  assert.match(full.stdout, /--strict-governance/);
  assert.match(full.stdout, /--sarif/);

  const alias = run(cli, "--help-all");
  assert.equal(alias.status, 0);
  assert.equal(alias.stdout, full.stdout);
});
