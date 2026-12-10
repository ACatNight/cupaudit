#!/usr/bin/env node
import fs from "node:fs";
import { collectChangedFiles, repositoryRoot } from "../src/git.mjs";
import { evaluateFileChange } from "../src/analyzer.mjs";
import { evaluateSourceGuards } from "../src/source-guard.mjs";
import { applyRuleConfig, loadConfig } from "../src/config.mjs";
import { applyIgnores, collectIgnores } from "../src/ignores.mjs";
import { RULES } from "../src/rules.mjs";
import { AXIOMS, axiomForRule } from "../src/axioms.mjs";
import { runInit, runUninstall } from "../src/init.mjs";
import { doctor } from "../src/doctor.mjs";
import { theme } from "../src/theme.mjs";
import { formatSarif } from "../src/sarif.mjs";
import {
  evaluateGovernanceGuards,
  scanRepositoryExemptions,
  verifyExemptionLedger,
  writeExemptionLedger,
} from "../src/governance.mjs";
import {
  approveProtectedFile,
  clearBrief,
  evaluateBriefContract,
  loadActiveBrief,
  runInteractiveBrief,
  saveBrief,
} from "../src/brief.mjs";

const PKG_VERSION = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")
).version;

const { YELLOW, GREEN, CYAN, DIM, BOLD, RESET, ok } = theme(process.stdout);

function location(finding) {
  return finding.line ? finding.filePath + ":" + finding.line : finding.filePath;
}

function printAdvisory(findings, warnOnly) {
  const lines = findings.map((f) =>
    "  [WARN] " + location(f) + " (" + f.rule + "): " + f.message
  );
  const context = ["cupaudit advisory" + (warnOnly ? " (--warn-only)" : ""), ...lines].join("\n");
  const hookEventName = process.env.CUPAUDIT_HOOK_EVENT;
  if (hookEventName === "Stop" && (process.env.CUPAUDIT_HOOK_AGENT === "codex" || process.env.CUPAUDIT_STOP_ACTIVE === "1")) {
    console.log(JSON.stringify({ systemMessage: context }));
    return;
  }
  console.log(JSON.stringify({
    hookSpecificOutput: { hookEventName, additionalContext: context },
  }));
}

function parseArgs(argv) {
  const opts = {
    command: "check",
    mode: "working",
    base: "main",
    json: false,
    sarif: false,
    format: "text",
    auditGovernance: false,
    strictGovernance: false,
    blame: false,
    writeLedger: false,
    verifyLedger: false,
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
  if (["init", "check", "brief", "doctor", "uninstall", "exemptions", "axioms"].includes(argv[0])) {
    opts.command = argv[0];
    idx = 1;
  }

  for (let i = idx; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--staged") opts.mode = "staged";
    else if (arg === "--base" && argv[i + 1]) {
      opts.mode = "base";
      opts.base = argv[++i];
    } else if (arg === "--json") {
      opts.json = true;
      opts.sarif = false;
      opts.format = "json";
    } else if (arg === "--sarif") {
      opts.json = false;
      opts.sarif = true;
      opts.format = "sarif";
    } else if (arg === "--format" && argv[i + 1]) {
      const fmt = argv[++i].toLowerCase();
      if (!["text", "json", "sarif"].includes(fmt)) {
        throw new Error("Unsupported --format value: " + fmt + ". Use text, json, or sarif.");
      }
      opts.format = fmt;
      opts.json = fmt === "json";
      opts.sarif = fmt === "sarif";
    } else if (arg === "--audit-governance") {
      opts.auditGovernance = true;
    } else if (arg === "--strict-governance") {
      opts.auditGovernance = true;
      opts.strictGovernance = true;
    } else if (arg === "--blame") {
      opts.blame = true;
    } else if (arg === "--write-ledger") {
      opts.writeLedger = true;
    } else if (arg === "--verify-ledger") {
      opts.verifyLedger = true;
    } else if (arg === "--explain") {
      opts.explain = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "";
    }
    else if (arg === "--hook" || arg === "--claude-hook") opts.hookMode = true;
    else if (arg === "--warn-only" || arg === "--no-fail") opts.warnOnly = true;
    else if (arg === "--check-source") opts.checkSource = true;
    else if (arg === "--claude") opts.initClaude = true;
    else if (arg === "--codex") opts.initCodex = true;
    else if (arg === "--github") opts.initGithub = true;
    else if (arg === "--cursor") opts.initCursor = true;
    else if (arg === "--git-hook") opts.initGitHook = true;
    else if (arg === "--all") opts.initAll = true;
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
    } else if (opts.command === "brief" && ["--max-files", "--approve"].includes(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(arg + " requires a value");
      if (arg === "--approve") opts.briefApprove = value;
      else opts.briefMaxFiles = value;
      opts.briefHasFlags = true;
    } else if (arg === "--clear") {
      opts.briefClear = true;
    } else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (opts.command === "brief" && !arg.startsWith("-") && !opts.briefTask) {
      opts.briefTask = arg;
    }
  }

  const selected = opts.initClaude || opts.initCodex || opts.initGithub || opts.initCursor || opts.initGitHook;
  if (["init", "uninstall"].includes(opts.command) && (opts.initAll || !selected)) {
    opts.initClaude = opts.initCodex = opts.initGithub = true;
    opts.initCursor = opts.initGitHook = opts.initAll || opts.command === "uninstall";
  }

  return opts;
}

function printHelp() {
  console.log(`
${BOLD}${CYAN}cupaudit${RESET} v${PKG_VERSION} — The 3-Minute Rule (before prompting) + 30-Second Rule (before merging) for Claude Code, OpenAI Codex, Git & CI.

Usage:
  cupaudit brief "<task>" [opts]  3-Minute Rule: define boundaries & generate an AI-ready prompt + active contract
  cupaudit [check] [options]      30-Second Rule: audit test, source, manifest & active 3-Minute Brief regressions (v${PKG_VERSION})
  cupaudit exemptions [options]   Inventory inline exemptions across the repo & manage tamper-evident audit ledger
  cupaudit axioms [--json]        Print the 7 evidence-backed engineering constraints governing cupaudit rules
  cupaudit doctor [--json]        Diagnose the current project
  cupaudit uninstall [options]    Remove generated integrations
  cupaudit init [options]         Scaffold Claude Code + OpenAI Codex hooks & GitHub Actions

Brief Options (3-Minute Rule):
  --state <rule>    State ownership / concurrency invariant
  --failure <rule>  Failure, timeout & button-unlock cleanup rule
  --protect <list>  Lock repo-relative test files or protect named tests (comma-separated)
  --forbid <list>   Forbidden file/folder path(s) AI must NOT edit (comma-separated)
  --max-files <N>   Cap the number of changed files
  --approve <file>  Refresh a reviewed test fingerprint (use --staged for index content)
  --clear           Remove the active .cupaudit/brief.json contract

Check Options (30-Second Rule):
  --staged             Check staged files (for git pre-commit hooks)
  --base <branch>      Check branch diff against <branch>...HEAD (for PR / CI)
  --check-source       Also check source & manifest diffs (QA suppressions, secrets, empty catch, finally unlock, new deps)
  --audit-governance   Flag policy/hook config edits (BLOCK) & newly added inline exemptions (WARN)
  --strict-governance  Same as --audit-governance, but escalate newly added inline exemptions to BLOCK
  --hook               Exit with code 2 on errors & exit 0 on pass (silent when clean)
  --warn-only          Report findings without failing (alias: --no-fail)
  --claude-hook        Alias for --hook
  --json               Output machine-readable JSON, including scoped ignores
  --sarif              Output OASIS SARIF 2.1.0 for GitHub Code Scanning / SIEMs (alias: --format sarif)
  --format <fmt>       Output format: text, json, or sarif
  --explain RULE_ID    Explain a rule, how to address it, and its governing empirical constraint

Exemptions Options:
  --blame              Include git blame author, commit & date for each inline exemption
  --json               Output exemption inventory or ledger verification as JSON
  --write-ledger       Append current exemptions to hash-chained .cupaudit/exemptions.jsonl
  --verify-ledger      Verify SHA-256 hash chain integrity of .cupaudit/exemptions.jsonl

Init Options:
  --claude             Generate .claude/settings.json & shell safety hook
  --codex              Generate .codex/hooks.json & shell safety hook (run /hooks in Codex to trust)
  --github             Generate .github/workflows/cupaudit.yml
  --cursor             Manage .cursor/rules/cupaudit.mdc
  --git-hook           Manage the Git pre-commit hook
  --all                Select all integrations
  (init defaults to Claude, Codex and GitHub. Uninstall defaults to all.)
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
    const axiom = axiomForRule(opts.explain);
    console.log(
      [
        opts.explain,
        trigger,
        guidance,
        `Constraint [${axiom.id}]: ${axiom.title} — ${axiom.constraint}`,
        `Rationale: ${axiom.rationale}`,
      ].join("\n")
    );
    process.exit(0);
  }

  if (opts.command === "axioms") {
    if (opts.json) {
      console.log(JSON.stringify({ version: PKG_VERSION, count: AXIOMS.length, axioms: AXIOMS }, null, 2));
      return;
    }
    console.log(`\n${BOLD}${CYAN}cupaudit Engineering Constraints (${AXIOMS.length})${RESET}\n`);
    for (const axiom of AXIOMS) {
      console.log(`${BOLD}[${axiom.id}]${RESET} ${axiom.title}`);
      console.log(`  Constraint: ${axiom.constraint}`);
      console.log(`  Rationale:  ${axiom.rationale}`);
      if (axiom.rules.length > 0) {
        console.log(`  Rules:      ${DIM}${axiom.rules.join(", ")}${RESET}`);
      }
      console.log("");
    }
    return;
  }

  if (opts.command === "exemptions") {
    const cwd = repositoryRoot(process.cwd(), { required: true });
    if (opts.verifyLedger) {
      const result = verifyExemptionLedger(cwd);
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.valid) {
        console.log(`${GREEN}${ok} Exemption ledger verified${RESET} ${DIM}(${result.entries} entry/entries, head ${result.headHash.slice(0, 12)})${RESET}`);
      } else {
        console.error(`cupaudit: exemption ledger verification failed: ${result.error}`);
      }
      if (!result.valid) process.exitCode = 1;
      return;
    }

    const exemptions = scanRepositoryExemptions(cwd, { includeBlame: opts.blame });
    let ledgerResult = null;
    if (opts.writeLedger) {
      ledgerResult = writeExemptionLedger(cwd, exemptions);
    }

    if (opts.json) {
      console.log(JSON.stringify({ count: exemptions.length, exemptions, ...(ledgerResult ? { ledger: ledgerResult } : {}) }, null, 2));
    } else if (exemptions.length === 0) {
      console.log(`${GREEN}${ok} No inline exemptions found in tracked files.${RESET}`);
      if (ledgerResult) {
        console.log(`${DIM}Ledger updated: ${ledgerResult.ledgerPath} (${ledgerResult.total} total entries)${RESET}`);
      }
    } else {
      console.log(`${BOLD}Inline exemptions (${exemptions.length}):${RESET}`);
      for (const item of exemptions) {
        const scope = item.rule !== "*" ? ` [${item.rule}]` : "";
        const blame = item.author ? ` ${DIM}(${item.author}, ${item.commit}, ${item.date})${RESET}` : "";
        const reason = item.reason ? item.reason : "(no reason provided)";
        console.log(`  ${CYAN}${item.filePath}:${item.line}${RESET} ${item.kind}${scope} — ${reason}${blame}`);
      }
      if (ledgerResult) {
        console.log(`\n${GREEN}${ok} Appended ${ledgerResult.written} record(s) to ${ledgerResult.ledgerPath} (${ledgerResult.total} total).${RESET}`);
      }
    }
    return;
  }

  if (opts.command === "brief") {
    const cwd = repositoryRoot();
    if (opts.briefApprove) {
      if (opts.briefClear || opts.mode === "base") throw new Error("Use --approve alone or with --staged");
      console.log("Approved protected test: " + approveProtectedFile(cwd, opts.briefApprove, opts.mode));
      return;
    }
    if (opts.briefClear) {
      const removed = clearBrief(cwd);
      console.log(
        removed
          ? `${GREEN}${ok} Active 3-Minute Brief cleared.${RESET}`
          : `${DIM}No active 3-Minute Brief found.${RESET}`
      );
      process.exit(0);
    }

    let result;
    if (!opts.briefHasFlags && process.stdin.isTTY) {
      result = await runInteractiveBrief({
        cwd,
        initialTask: opts.briefTask,
      });
    } else {
      result = saveBrief({
        cwd,
        task: opts.briefTask || "Untitled task",
        stateOwnership: opts.briefState || undefined,
        failurePath: opts.briefFailure || undefined,
        protectedTests: opts.briefProtect,
        forbiddenChanges: opts.briefForbid,
        maxFiles: opts.briefMaxFiles,
      });
    }

    console.log(`\n${GREEN}${BOLD}${ok} 3-Minute Boundary Brief saved!${RESET}`);
    for (const rel of result.files) {
      console.log(`  ${CYAN}+${RESET} ${rel}`);
    }
    console.log(`\n${BOLD}Paste this prompt into Claude Code / OpenAI Codex:${RESET}\n`);
    console.log(`${DIM}────────────────────────────────────────────────────────${RESET}`);
    console.log(result.prompt);
    console.log(`${DIM}────────────────────────────────────────────────────────${RESET}\n`);
    process.exit(0);
  }

  if (opts.command === "doctor") {
    const report = doctor(process.cwd());
    console.log(opts.json ? JSON.stringify(report, null, 2) :
      report.map(({ name, detail }) => name + ": " + detail).join("\n"));
    return;
  }

  if (["init", "uninstall"].includes(opts.command)) {
    const uninstall = opts.command === "uninstall";
    const changed = (uninstall ? runUninstall : runInit)({
      cwd: repositoryRoot(),
      claude: opts.initClaude,
      codex: opts.initCodex,
      github: opts.initGithub,
      cursor: opts.initCursor,
      gitHook: opts.initGitHook,
    });
    console.log(`\n${GREEN}${BOLD}${ok} ${uninstall ? "cupaudit integrations removed." : "cupaudit initialized!"}${RESET}\n`);
    for (const rel of changed) {
      console.log("  " + rel);
    }
    if (opts.initCodex && !uninstall) {
      console.log(
        `\n${YELLOW}Note for OpenAI Codex:${RESET} Run ${BOLD}/hooks${RESET} in Codex CLI (or Settings > Hooks in the desktop app) once to trust ${CYAN}.codex/hooks.json${RESET}.`
      );
    }
    process.exit(0);
  }

  const cwd = repositoryRoot(process.cwd(), { required: true });
  let config;
  let activeBrief;
  try {
    config = loadConfig(cwd);
  } catch (error) {
    console.error("cupaudit: invalid .cupauditrc: " + error.message);
    process.exitCode = opts.hookMode && !opts.warnOnly && !process.env.CUPAUDIT_HOOK_EVENT ? 2 : 1;
    return;
  }

  try {
    activeBrief = loadActiveBrief(cwd);
  } catch (error) {
    console.error("cupaudit: " + error.message);
    process.exitCode = opts.hookMode && !opts.warnOnly ? 2 : 1;
    return;
  }

  const { testFiles, sourceFiles, allChangedPaths } = collectChangedFiles({
    cwd,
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

  const briefFindings = activeBrief
    ? evaluateBriefContract({ cwd, mode: opts.mode, brief: activeBrief, allChangedPaths, testFindings })
    : [];

  const governance = opts.auditGovernance
    ? evaluateGovernanceGuards({
        allChangedPaths,
        testFiles,
        sourceFiles,
        strict: opts.strictGovernance,
      })
    : { policyFindings: [], exemptionFindings: [] };

  const dedupedEntries = [...new Map([...sourceFiles, ...testFiles].map((entry) => [entry.filePath, entry])).values()];
  const ignores = dedupedEntries.flatMap(collectIgnores);
  const configured = applyRuleConfig([...testFindings, ...sourceFindings, ...governance.exemptionFindings], config);
  const allFindings = applyIgnores(configured, ignores).concat(briefFindings, governance.policyFindings);
  const errors = allFindings.filter((f) => f.severity === "error");
  const warnings = allFindings.filter((f) => f.severity === "warn");

  const blocking = errors.length > 0 && !opts.warnOnly;
  if (opts.sarif) {
    const sourceMap = new Map(dedupedEntries.map((entry) => [entry.filePath, entry.afterSource || ""]));
    console.log(JSON.stringify(formatSarif({ findings: allFindings, version: PKG_VERSION, sourceMap }), null, 2));
  } else if (opts.json) {
    console.log(
      JSON.stringify(
        {
          activeBrief: activeBrief ? activeBrief.task : null,
          checkedTestFiles: testFiles.length,
          checkedSourceFiles: sourceFiles.length,
          warnOnly: Boolean(opts.warnOnly),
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
        `${GREEN}${ok} cupaudit passed${RESET} ${DIM}(${testFiles.length} test file(s), ${sourceFiles.length} source/manifest file(s) scanned${briefTag})${RESET}`
      );
    }
  } else if (opts.hookMode && !blocking) {
    if (opts.warnOnly || config.hookWarnings) printAdvisory(allFindings, opts.warnOnly);
  } else {
    const stderr = opts.hookMode && blocking;
    const out = stderr ? console.error : console.log;
    const { RED, YELLOW, DIM, BOLD, RESET } = theme(stderr ? process.stderr : process.stdout, opts.hookMode);
    out(`\n${BOLD}${RED}[!] cupaudit: Silent test or code regression detected!${RESET}`);
    out(
      `${DIM}Scanned ${testFiles.length} test file(s) & ${sourceFiles.length} source/manifest file(s) in '${opts.mode}' mode:${RESET}\n`
    );

    for (const f of allFindings) {
      const badge = f.severity === "error" && !opts.warnOnly ? `${RED}[BLOCK]${RESET}` : `${YELLOW}[WARN]${RESET}`;
      const loc = location(f);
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

  if (!opts.json && !opts.sarif && !opts.hookMode && ignores.length > 0) {
    const suppressed = ignores.reduce((total, ignore) => total + ignore.hits, 0);
    console.log("Scoped ignores: " + ignores.length + " directive(s), " + suppressed + " finding(s) suppressed. Use --json for reasons.");
  }

  if (blocking) process.exitCode = opts.hookMode ? 2 : 1;
}

main().catch((error) => {
  console.error("cupaudit: " + error.message);
  process.exitCode = 1;
});
