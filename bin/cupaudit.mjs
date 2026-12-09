#!/usr/bin/env node
import { collectChangedFiles } from "../src/git.mjs";
import { evaluateFileChange } from "../src/analyzer.mjs";
import { evaluateSourceAsyncGuards } from "../src/source-guard.mjs";
import { runInit } from "../src/init.mjs";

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
    claudeHook: false,
    checkSource: false,
    initClaude: false,
    initGithub: false,
    help: false,
  };

  let idx = 0;
  if (argv[0] === "init" || argv[0] === "check") {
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
    else if (arg === "--claude-hook") opts.claudeHook = true;
    else if (arg === "--check-source") opts.checkSource = true;
    else if (arg === "--claude") opts.initClaude = true;
    else if (arg === "--github") opts.initGithub = true;
    else if (arg === "-h" || arg === "--help") opts.help = true;
  }

  if (opts.command === "init" && !opts.initClaude && !opts.initGithub) {
    opts.initClaude = true;
    opts.initGithub = true;
  }

  return opts;
}

function printHelp() {
  console.log(`
${BOLD}${CYAN}cupaudit${RESET} v1.0.0 — Catch AI agents silently weakening tests, mocking the unit under test, or breaking async locks.

Usage:
  cupaudit [check] [options]    Scan changed test files (JS/TS Vitest/Jest + Python pytest)
  cupaudit init [options]       Scaffold Claude Code Hooks (blocks --no-verify) & GitHub Actions

Check Options:
  --staged          Check staged files (for git pre-commit hooks)
  --base <branch>   Check branch diff against <branch>...HEAD (for PR / CI)
  --check-source    Also warn on async submit locks missing a 'finally' block in JS/TS source
  --claude-hook     Exit with code 2 on errors (hard process-level block for Claude Code)
  --json            Output machine-readable JSON

Init Options:
  --claude          Generate only .claude/settings.json & --no-verify guard hook
  --github          Generate only .github/workflows/cupaudit.yml
  (default: generates both)
`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.command === "init") {
    const created = runInit({
      cwd: process.cwd(),
      claude: opts.initClaude,
      github: opts.initGithub,
    });
    console.log(`\n${GREEN}${BOLD}✓ cupaudit initialized!${RESET}\n`);
    for (const rel of created) {
      console.log(`  ${CYAN}+${RESET} ${rel}`);
    }
    console.log(
      `\n${DIM}Claude Code will now block 'git commit --no-verify' and run cupaudit after edits.${RESET}\n`
    );
    process.exit(0);
  }

  const { testFiles, sourceFiles } = collectChangedFiles({
    cwd: process.cwd(),
    mode: opts.mode,
    base: opts.base,
    includeSource: opts.checkSource,
  });

  const allFindings = [];
  for (const entry of testFiles) {
    allFindings.push(...evaluateFileChange(entry));
  }
  for (const entry of sourceFiles) {
    allFindings.push(...evaluateSourceAsyncGuards(entry));
  }

  const errors = allFindings.filter((f) => f.severity === "error");
  const warnings = allFindings.filter((f) => f.severity === "warn");

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          checkedTestFiles: testFiles.length,
          checkedSourceFiles: sourceFiles.length,
          errors: errors.length,
          warnings: warnings.length,
          findings: allFindings,
        },
        null,
        2
      )
    );
  } else if (allFindings.length === 0) {
    console.log(
      `${GREEN}✓ cupaudit passed${RESET} ${DIM}(${testFiles.length} test file(s) scanned — smoke alarm batteries intact)${RESET}`
    );
  } else {
    const out = opts.claudeHook ? console.error : console.log;
    out(`\n${BOLD}${RED}🚨 cupaudit: Silent test or state regression detected!${RESET}`);
    out(`${DIM}Scanned ${testFiles.length} test file(s) in '${opts.mode}' mode:${RESET}\n`);

    for (const f of allFindings) {
      const badge = f.severity === "error" ? `${RED}[BLOCK]${RESET}` : `${YELLOW}[WARN]${RESET}`;
      out(`  ${badge} ${BOLD}${f.filePath}${RESET} ${DIM}(${f.rule})${RESET}`);
      out(`          ${f.message}`);
    }

    out(
      `\n${DIM}Intentional change? Add '// allow-test-change: <reason>' (JS/TS) or '# allow-test-change: <reason>' (Python).${RESET}\n`
    );
  }

  if (errors.length > 0) {
    process.exit(opts.claudeHook ? 2 : 1);
  }
  process.exit(0);
}

main();
