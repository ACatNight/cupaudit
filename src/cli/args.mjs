import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { theme } from "../theme.mjs";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const packageUrl = new URL(
  path.basename(moduleDirectory) === "bin" ? "../package.json" : "../../package.json",
  import.meta.url
);

export const PKG_VERSION = JSON.parse(fs.readFileSync(packageUrl, "utf8")).version;

export function parseArgs(argv) {
  const opts = {
    command: "check",
    mode: "working",
    base: "main",
    json: false,
    sarif: false,
    html: false,
    htmlOut: null,
    githubSummary: false,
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
      opts.html = false;
      opts.format = "json";
    } else if (arg === "--sarif") {
      opts.sarif = true;
      opts.json = false;
      opts.html = false;
      opts.format = "sarif";
    } else if (arg === "--html") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        opts.htmlOut = argv[++i];
      } else {
        opts.html = true;
        opts.json = false;
        opts.sarif = false;
        opts.format = "html";
      }
    } else if (arg === "--github-summary") {
      opts.githubSummary = true;
    } else if (arg === "--format" && argv[i + 1]) {
      const fmt = argv[++i].toLowerCase();
      if (!["text", "json", "sarif", "html"].includes(fmt)) {
        throw new Error("Unsupported --format value: " + fmt + ". Use text, json, sarif, or html.");
      }
      opts.format = fmt;
      opts.json = fmt === "json";
      opts.sarif = fmt === "sarif";
      opts.html = fmt === "html";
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
    } else if (arg === "--hook" || arg === "--claude-hook") opts.hookMode = true;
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

export function printHelp() {
  const { BRAND, BOLD, RESET } = theme(process.stdout);
  console.log(`
${BOLD}${BRAND}cupaudit${RESET} v${PKG_VERSION} — The 3-Minute Rule (before prompting) + 30-Second Rule (before merging) for Claude Code, OpenAI Codex, Git & CI.

Usage:
  cupaudit brief "<task>" [opts]  3-Minute Rule: define boundaries & generate an AI-ready prompt + active contract
  cupaudit [check] [options]      30-Second Rule: audit test, source, manifest & active 3-Minute Brief regressions (v${PKG_VERSION})
  cupaudit exemptions [options]   Inventory inline exemptions across the repo & manage tamper-evident audit ledger
  cupaudit axioms [--json]        Print the 7 core engineering constraints governing cupaudit rules
  cupaudit doctor [--json]        Diagnose the current project
  cupaudit uninstall [options]    Remove generated integrations
  cupaudit init [options]         Scaffold Claude Code + OpenAI Codex hooks & GitHub Actions

Brief Options (3-Minute Rule):
  --state <rule>       State ownership / concurrency invariant
  --failure <rule>     Failure, timeout & button-unlock cleanup rule
  --protect <list>     Lock repo-relative test files or protect named tests (comma-separated)
  --forbid <list>      Forbidden file/folder path(s) AI must NOT edit (comma-separated)
  --max-files <N>      Cap the number of changed files
  --approve <file>     Refresh a reviewed test fingerprint (use --staged for index content)
  --clear              Remove the active .cupaudit/brief.json contract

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
  --html [file]        Write standalone HTML audit report to <file> (or stdout if omitted)
  --github-summary     Output GitHub Actions Step Summary Markdown (auto-writes when GITHUB_STEP_SUMMARY is set)
  --format <fmt>       Output format: text, json, sarif, or html
  --explain RULE_ID    Explain a rule, how to address it, and its governing constraint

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
