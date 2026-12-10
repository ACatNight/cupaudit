#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectChangedFiles } from "../src/git.mjs";
import { evaluateFileChange } from "../src/analyzer.mjs";
import { evaluateSourceGuards } from "../src/source-guard.mjs";
import { applyRuleConfig, loadConfig } from "../src/config.mjs";
import { applyIgnores, collectIgnores } from "../src/ignores.mjs";
import { RULES } from "../src/rules.mjs";
import { runInit } from "../src/init.mjs";
import {
  clearBrief,
  evaluateBriefContract,
  loadActiveBrief,
  runInteractiveBrief,
  saveBrief,
} from "../src/brief.mjs";

const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const GREEN = "\x1b[32m";
const CYAN = "\x1b[36m";
const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";

function parseArgs(argv) {
  const opts = {
    command: "check",
    mode: "working",
    base: "main",
    json: false,
    explain: null,
    hookMode: false,
    checkSource: false,
    initClaude: false,
    initCodex: false,
    initGithub: false,
    briefTask: "",
    briefState: "",
    briefFailure: "",
    briefProtect: [],
    briefForbid: [],
    briefClear: false,
    briefHasFlags: false,
    help: false,
  };

  let idx = 0;
  if (argv[0] === "init" || argv[0] === "check" || argv[0] === "brief") {
    opts.command = argv[0];
    idx = 1;
  }

  for (let i = idx; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--staged") opts.mode = "staged";
    else if (arg === "--base" && argv[i + 1]) {
      opts.mode = "base";
      opts.base = argv[++i];
    } else if (arg === "--json") opts.json = true;
    else if (arg === "--explain") {
      opts.explain = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "";
    }
    else if (arg === "--hook" || arg === "--claude-hook") opts.hookMode = true;
    else if (arg === "--check-source") opts.checkSource = true;
    else if (arg === "--claude") opts.initClaude = true;
    else if (arg === "--codex") opts.initCodex = true;
    else if (arg === "--github") opts.initGithub = true;
    else if (arg === "--state" && argv[i + 1]) {
      opts.briefState = argv[++i];
      opts.briefHasFlags = true;
    } else if (arg === "--failure" && argv[i + 1]) {
      opts.briefFailure = argv[++i];
      opts.briefHasFlags = true;
    } else if (arg === "--protect" && argv[i + 1]) {
      opts.briefProtect.push(argv[++i]);
      opts.briefHasFlags = true;
    } else if (arg === "--forbid" && argv[i + 1]) {
      opts.briefForbid.push(argv[++i]);
      opts.briefHasFlags = true;
    } else if (arg === "--clear") {
      opts.briefClear = true;
    } else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (opts.command === "brief" && !arg.startsWith("-") && !opts.briefTask) {
      opts.briefTask = arg;
    }
  }

  if (opts.command === "init" && !opts.initClaude && !opts.initCodex && !opts.initGithub) {
    opts.initClaude = true;
    opts.initCodex = true;
    opts.initGithub = true;
  }

  return opts;
}

function printHelp() {
  console.log(`
${BOLD}${CYAN}cupaudit${RESET} v1.2.0 — The 3-Minute Rule (before prompting) + 30-Second Rule (before merging) for Claude Code, OpenAI Codex, Git & CI.

Usage:
  cupaudit brief "<task>" [opts]  3-Minute Rule: define boundaries & generate an AI-ready prompt + active contract
  cupaudit [check] [options]      30-Second Rule: audit test, source, manifest & active 3-Minute Brief regressions (v1.2.0)
  cupaudit init [options]         Scaffold Claude Code + OpenAI Codex hooks & GitHub Actions

Brief Options (3-Minute Rule):
  --state <rule>    State ownership / concurrency invariant
  --failure <rule>  Failure, timeout & button-unlock cleanup rule
  --protect <list>  Lock repo-relative test files or protect named tests (comma-separated)
  --forbid <list>   Forbidden file/folder path(s) AI must NOT edit (comma-separated)
  --clear           Remove the active .cupaudit/brief.json contract

Check Options (30-Second Rule):
  --staged          Check staged files (for git pre-commit hooks)
  --base <branch>   Check branch diff against <branch>...HEAD (for PR / CI)
  --check-source    Also check source & manifest diffs (QA suppressions, secrets, empty catch, finally unlock, new deps)
  --hook            Exit with code 2 on errors & exit 0 on pass (silent by default)
  --claude-hook     Alias for --hook
  --json            Output machine-readable JSON, including scoped ignores
  --explain RULE_ID Explain a rule and how to address it

Init Options:
  --claude          Generate .claude/settings.json & shell safety hook
  --codex           Generate .codex/hooks.json & shell safety hook (run /hooks in Codex to trust)
  --github          Generate .github/workflows/cupaudit.yml
  (default: generates all three)
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.explain !== null) {
    if (!Object.hasOwn(RULES, opts.explain)) {
      console.error("Usage: cupaudit --explain RULE_ID");
      console.error("Available rules: " + Object.keys(RULES).join(", "));
      process.exit(1);
    }
    const [trigger, guidance] = RULES[opts.explain];
    console.log(opts.explain + "\n" + trigger + "\n" + guidance);
    process.exit(0);
  }

  if (opts.command === "brief") {
    if (opts.briefClear) {
      const removed = clearBrief(process.cwd());
      console.log(
        removed
          ? `${GREEN}✓ Active 3-Minute Brief cleared.${RESET}`
          : `${DIM}No active 3-Minute Brief found.${RESET}`
      );
      process.exit(0);
    }

    let result;
    if (!opts.briefHasFlags && process.stdin.isTTY) {
      result = await runInteractiveBrief({
        cwd: process.cwd(),
        initialTask: opts.briefTask,
      });
    } else {
      result = saveBrief({
        cwd: process.cwd(),
        task: opts.briefTask || "Untitled task",
        stateOwnership: opts.briefState || undefined,
        failurePath: opts.briefFailure || undefined,
        protectedTests: opts.briefProtect,
        forbiddenChanges: opts.briefForbid,
      });
    }

    console.log(`\n${GREEN}${BOLD}✓ 3-Minute Boundary Brief saved!${RESET}`);
    for (const rel of result.files) {
      console.log(`  ${CYAN}+${RESET} ${rel}`);
    }
    console.log(`\n${BOLD}Paste this prompt into Claude Code / OpenAI Codex:${RESET}\n`);
    console.log(`${DIM}────────────────────────────────────────────────────────${RESET}`);
    console.log(result.prompt);
    console.log(`${DIM}────────────────────────────────────────────────────────${RESET}\n`);
    process.exit(0);
  }

  if (opts.command === "init") {
    const cwd = process.cwd();
    const packageRoot = fileURLToPath(new URL("../", import.meta.url));
    const created = runInit({
      cwd,
      localScan: path.relative(cwd, packageRoot) === "",
      claude: opts.initClaude,
      codex: opts.initCodex,
      github: opts.initGithub,
    });
    console.log(`\n${GREEN}${BOLD}✓ cupaudit initialized!${RESET}\n`);
    for (const rel of created) {
      console.log(`  ${CYAN}+${RESET} ${rel}`);
    }
    if (opts.initCodex) {
      console.log(
        `\n${YELLOW}Note for OpenAI Codex:${RESET} Run ${BOLD}/hooks${RESET} in Codex CLI (or Settings > Hooks in the desktop app) once to trust ${CYAN}.codex/hooks.json${RESET}.`
      );
    }
    process.exit(0);
  }

  let config;
  try {
    config = loadConfig(process.cwd());
  } catch (error) {
    console.error("cupaudit: invalid .cupauditrc: " + error.message);
    process.exit(opts.hookMode ? 2 : 1);
  }

  const { testFiles, sourceFiles, allChangedPaths } = collectChangedFiles({
    cwd: process.cwd(),
    mode: opts.mode,
    base: opts.base,
    includeSource: opts.checkSource,
  });

  const testFindings = [];
  for (const entry of testFiles) {
    testFindings.push(...evaluateFileChange({ ...entry, allChangedPaths }));
  }

  const sourceFindings = [];
  for (const entry of sourceFiles) {
    sourceFindings.push(...evaluateSourceGuards(entry));
  }

  const activeBrief = loadActiveBrief(process.cwd());
  const briefFindings = activeBrief
    ? evaluateBriefContract({ brief: activeBrief, allChangedPaths, testFindings })
    : [];

  const ignores = [...testFiles, ...sourceFiles].flatMap(collectIgnores);
  const configured = applyRuleConfig([...testFindings, ...sourceFindings], config);
  const allFindings = applyIgnores(configured, ignores).concat(briefFindings);
  const errors = allFindings.filter((f) => f.severity === "error");
  const warnings = allFindings.filter((f) => f.severity === "warn");

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          activeBrief: activeBrief ? activeBrief.task : null,
          checkedTestFiles: testFiles.length,
          checkedSourceFiles: sourceFiles.length,
          errors: errors.length,
          warnings: warnings.length,
          findings: allFindings,
          ignores,
        },
        null,
        2
      )
    );
  } else if (allFindings.length === 0) {
    if (!opts.hookMode) {
      const briefTag = activeBrief ? ` | 3-Minute Brief "${activeBrief.task}" honored` : "";
      console.log(
        `${GREEN}✓ cupaudit passed${RESET} ${DIM}(${testFiles.length} test file(s), ${sourceFiles.length} source/manifest file(s) scanned${briefTag})${RESET}`
      );
    }
  } else if (opts.hookMode && errors.length === 0 && !config.hookWarnings) {
    process.exit(0);
  } else {
    const out = opts.hookMode && errors.length > 0 ? console.error : console.log;
    out(`\n${BOLD}${RED}🚨 cupaudit: Silent test or code regression detected!${RESET}`);
    out(
      `${DIM}Scanned ${testFiles.length} test file(s) & ${sourceFiles.length} source/manifest file(s) in '${opts.mode}' mode:${RESET}\n`
    );

    for (const f of allFindings) {
      const badge = f.severity === "error" ? `${RED}[BLOCK]${RESET}` : `${YELLOW}[WARN]${RESET}`;
      const loc = f.line ? `${f.filePath}:${f.line}` : f.filePath;
      out(`  ${badge} ${BOLD}${loc}${RESET} ${DIM}(${f.rule})${RESET}`);
      out(`          ${f.message}`);
    }

    if (activeBrief) {
      out(
        `\n${YELLOW}Active 3-Minute Brief ("${activeBrief.task}"):${RESET}\n  • State: ${activeBrief.boundaries.stateOwnership}\n  • Failure: ${activeBrief.boundaries.failurePath}`
      );
    }

    out(
      `\n${DIM}Intentional change? Add '// allow-test-change: <reason>' (JS/TS) or '# allow-test-change: <reason>' (Python).${RESET}\n`
    );
  }

  if (!opts.json && !opts.hookMode && ignores.length > 0) {
    const suppressed = ignores.reduce((total, ignore) => total + ignore.hits, 0);
    console.log("Scoped ignores: " + ignores.length + " directive(s), " + suppressed + " finding(s) suppressed. Use --json for reasons.");
  }

  if (errors.length > 0) {
    process.exit(opts.hookMode ? 2 : 1);
  }
  process.exit(0);
}

main();
