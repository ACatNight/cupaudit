import fs from "node:fs";
import path from "node:path";
import { runGit } from "../core/git.mjs";
import { GITHUB_WORKFLOW_YML, SHELL_GUARD_SCRIPT } from "./templates/hooks.mjs";
import { PKG_VERSION } from "./version.mjs";

export { SHELL_GUARD_SCRIPT };

function readDiffGuard() {
  try {
    return fs.readFileSync(new URL("./diff-guard.mjs", import.meta.url), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return fs.readFileSync(new URL("../src/diff-guard.mjs", import.meta.url), "utf8");
  }
}

const DIFF_GUARD = readDiffGuard().replace(/const PINNED_PKG = "cupaudit@[^"]+";/, `const PINNED_PKG = "cupaudit@${PKG_VERSION}";`);
const DESCRIPTIONS = {
  PreToolUse: "cupaudit checking shell safety",
  PostToolUse: "cupaudit scanning test & code diff",
  Stop: "cupaudit final verification before stop",
};
const CODEX_DESCRIPTION = "cupaudit AI test & shell safety guardrails for OpenAI Codex";
const LEGACY_SCANS = ["npx cupaudit --hook --check-source", "node bin/cupaudit.mjs --hook --check-source"];
const WORKFLOW = ".github/workflows/cupaudit.yml";
const AGENTS = {
  claude: [".claude/settings.json", "Bash", "Edit|Write|MultiEdit"],
  codex: [".codex/hooks.json", "Bash", "apply_patch|Edit|Write"],
};
const GUARDS = {
  "shell-guard": SHELL_GUARD_SCRIPT,
  "diff-guard": DIFF_GUARD,
};
const script = (agent, guard) => "." + agent + "/hooks/cupaudit-" + guard + ".mjs";
const commandFor = (agent, event) => "node " +
  (event === "PreToolUse" ? script(agent, "shell-guard") : script(agent, "diff-guard") + " " + event);
function gitRootCommand(command) {
  const [node, scriptPath, ...args] = command.split(" ");
  return [node, '"$(git rev-parse --show-toplevel)/' + scriptPath + '"', ...args].join(" ");
}
const codexShell = 'node "$(git rev-parse --show-toplevel)/.codex/hooks/cupaudit-shell-guard.mjs"';
const isObject = (value) => value && typeof value === "object" && !Array.isArray(value);

function readOptional(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function readSettings(cwd, rel) {
  const raw = readOptional(path.join(cwd, rel));
  if (raw === undefined) return;
  const settings = JSON.parse(raw);
  if (!isObject(settings) || (settings.hooks !== undefined && !isObject(settings.hooks))) {
    throw new Error("Invalid hook configuration in " + rel);
  }
  for (const event of Object.keys(DESCRIPTIONS)) {
    const groups = settings.hooks?.[event];
    if (groups !== undefined && (!Array.isArray(groups) ||
      groups.some((group) => !isObject(group) || !Array.isArray(group.hooks)))) {
      throw new Error("Invalid " + event + " hooks in " + rel);
    }
  }
  return settings;
}

function write(cwd, rel, content) {
  const file = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

function owned(hook, agent, event, group, matcher) {
  if (hook?.type !== "command") return false;
  const command = commandFor(agent, event);
  const commands = [command, gitRootCommand(command)];
  if (commands.some((base) => [base, base + " --warn-only", base + " --no-fail"].includes(hook.command))) return true;
  if (event === "PreToolUse") return agent === "codex" && hook.command === codexShell;
  return LEGACY_SCANS.includes(hook.command) && group.matcher === matcher &&
    (agent === "codex" ? hook.statusMessage === DESCRIPTIONS[event] : hook.statusMessage === undefined);
}

function configure(settings, agent, remove) {
  const [, pre, post] = AGENTS[agent];
  const hooks = settings.hooks ??= {};
  let changed = false;
  for (const [event, matcher] of [["PreToolUse", pre], ["PostToolUse", post], ["Stop", undefined]]) {
    const command = commandFor(agent, event);
    const generated = { type: "command", command };
    if (event !== "PreToolUse") generated.timeout = 30;
    if (agent === "codex") {
      generated.statusMessage = DESCRIPTIONS[event];
      generated.command = event === "PreToolUse" ? codexShell : gitRootCommand(command);
      const [, scriptPath, ...args] = command.split(" ");
      generated.commandWindows = '$root = git rev-parse --show-toplevel; if ($root) { node "$root/' +
        scriptPath + '" ' + args.join(" ") + ' }';
    }
    let found = false;
    let edited = false;
    const groups = hooks[event] ?? [];
    for (const group of groups) {
      group.hooks = group.hooks.flatMap((hook) => {
        if (!owned(hook, agent, event, group, matcher)) return [hook];
        edited = true;
        if (remove || found) return [];
        found = true;
        const updated = { ...hook, ...generated };
        const advisory = hook.command.match(/ --(?:warn-only|no-fail)$/)?.[0];
        if (advisory && event !== "PreToolUse") {
          updated.command += advisory;
          if (agent === "codex") updated.commandWindows = updated.commandWindows.replace(/ }$/, advisory + " }");
        }
        return [updated];
      });
    }
    if (!remove && !found) {
      groups.push({ matcher, hooks: [generated] });
      edited = true;
    }
    if (edited) {
      changed = true;
      const remaining = groups.filter((group) => group.hooks.length > 0);
      if (remaining.length) hooks[event] = remaining;
      else delete hooks[event];
    }
  }
  if (remove && changed && Object.keys(hooks).length === 0) delete settings.hooks;
  return changed;
}

const CURSOR_RULE = "---\ndescription: cupaudit test integrity and Brief boundaries\nalwaysApply: true\n---\n\n" +
  "# cupaudit\n\nPreserve assertions and keep tests enabled. Honor the active Brief. " +
  "Run npx cupaudit --check-source before finishing and resolve blocking findings.\n";
const HOOK_START = "# >>> cupaudit pre-commit start >>>";
const HOOK_END = "# <<< cupaudit pre-commit end <<<";
const HOOK_BLOCK = [
  HOOK_START,
  'if [ -f "./node_modules/cupaudit/bin/cupaudit.mjs" ]; then',
  '  node ./node_modules/cupaudit/bin/cupaudit.mjs --staged --check-source || exit 1',
  'elif [ -f ./bin/cupaudit.mjs ] && node -e \'process.exit(require("./package.json").name === "cupaudit" ? 0 : 1)\' 2>/dev/null; then',
  '  node ./bin/cupaudit.mjs --staged --check-source || exit 1',
  'elif command -v cupaudit >/dev/null 2>&1; then',
  '  cupaudit --staged --check-source || exit 1',
  'else',
  `  npx --offline --yes cupaudit@${PKG_VERSION} --staged --check-source || exit 1`,
  'fi',
  HOOK_END,
  "",
].join("\n");

function updateGitHook(cwd, remove) {
  let file;
  try {
    file = runGit(["rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit"], cwd).trimEnd();
  } catch (error) {
    if (remove && error.status === 128) return null;
    throw new Error("Cannot locate Git pre-commit hook. Run inside a Git repository.");
  }
  const previous = readOptional(file);
  const prior = previous ?? "#!/bin/sh\n";
  const current = prior.replace(/\r\n/g, "\n");
  const start = current.indexOf(HOOK_START);
  const end = current.indexOf(HOOK_END);
  if (remove) {
    if (start < 0 || end < start) return null;
    const restored = current.slice(0, start) + current.slice(end + HOOK_END.length).replace(/^\n/, "");
    if (restored === "#!/bin/sh\n") fs.unlinkSync(file);
    else fs.writeFileSync(file, prior.includes("\r\n") ? restored.replace(/\n/g, "\r\n") : restored);
  } else {
    if (start >= 0 && end > start) return null;
    if (start >= 0 || end >= 0) throw new Error("Incomplete cupaudit marker in " + file);
    const shebang = current.match(/^#![^\n]*\b(?:sh|bash|dash|zsh|ksh)(?:\s[^\n]*)?\n/);
    if (!shebang) throw new Error("Cannot merge cupaudit into a non-shell pre-commit hook: " + file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, shebang[0] + HOOK_BLOCK + current.slice(shebang[0].length));
    fs.chmodSync(file, fs.statSync(file).mode | 0o111);
  }
  return file;
}

function update({ cwd = process.cwd(), claude = true, codex = true, github = true, cursor = false, gitHook = false } = {}, remove) {
  const changed = [];
  const selected = Object.entries({ claude, codex })
    .filter(([, enabled]) => enabled)
    .map(([agent]) => {
      const [rel] = AGENTS[agent];
      return [agent, rel, readSettings(cwd, rel)];
    });

  if (gitHook) {
    const updated = updateGitHook(cwd, remove);
    if (updated) changed.push(updated);
  }
  if (cursor) {
    const rel = ".cursor/rules/cupaudit.mdc";
    const file = path.join(cwd, rel);
    const prior = readOptional(file);
    if (remove && prior?.replaceAll("\r\n", "\n") === CURSOR_RULE) {
      fs.unlinkSync(file);
      changed.push(rel);
    } else if (!remove && prior === undefined) {
      write(cwd, rel, CURSOR_RULE);
      changed.push(rel);
    }
  }
  for (const [agent, rel, existing] of selected) {
    const settings = existing ?? {};
    if (!remove && agent === "codex") settings.description ??= CODEX_DESCRIPTION;
    const edited = configure(settings, agent, remove);
    if (edited) {
      if (remove && settings.description === CODEX_DESCRIPTION && !settings.hooks) delete settings.description;
      if (remove && Object.keys(settings).length === 0) fs.unlinkSync(path.join(cwd, rel));
      else write(cwd, rel, JSON.stringify(settings, null, 2) + "\n");
      changed.push(rel);
    }

    for (const [guard, content] of Object.entries(GUARDS)) {
      const file = script(agent, guard);
      const prior = readOptional(path.join(cwd, file));
      if (remove && prior?.replaceAll("\r\n", "\n") === content && !JSON.stringify(settings).includes(path.basename(file))) {
        fs.unlinkSync(path.join(cwd, file));
        changed.push(file);
      } else if (!remove && prior === undefined) {
        write(cwd, file, content);
        changed.push(file);
      }
    }
  }
  if (github) {
    const file = path.join(cwd, WORKFLOW);
    const prior = readOptional(file);
    if (remove && prior?.replaceAll("\r\n", "\n") === GITHUB_WORKFLOW_YML) {
      fs.unlinkSync(file);
      changed.push(WORKFLOW);
    } else if (!remove && prior === undefined) {
      write(cwd, WORKFLOW, GITHUB_WORKFLOW_YML);
      changed.push(WORKFLOW);
    }
  }
  return changed;
}

export const runInit = (options) => update(options, false);
export const runUninstall = (options) => update(options, true);

export function integrationStatus(cwd) {
  const checks = Object.entries(AGENTS).map(([agent, [name, pre, post]]) => {
    try {
      const config = readSettings(cwd, name);
      const events = [["PreToolUse", pre], ["PostToolUse", post], ["Stop", undefined]]
        .filter(([event, matcher]) => config?.hooks?.[event]?.some((group) =>
          group.hooks.some((hook) => owned(hook, agent, event, group, matcher))))
        .map(([event]) => event);
      const missing = Object.keys(GUARDS).map((guard) => script(agent, guard))
        .filter((file) => !fs.existsSync(path.join(cwd, file)));
      const detail = events.length ? events.join(", ") + " configured; activation and trust unverified" :
        "No cupaudit hooks configured";
      return { name, ok: events.length === 3 && missing.length === 0,
        detail: detail + (events.length && missing.length ? "; missing " + missing.join(", ") : "") };
    } catch (error) {
      return { name, ok: false, detail: error.message };
    }
  });
  const workflow = fs.existsSync(path.join(cwd, WORKFLOW));
  return [...checks, { name: WORKFLOW, ok: workflow, detail: workflow ? "Present" : "Missing" }];
}
