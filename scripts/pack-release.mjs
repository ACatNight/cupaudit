import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = fs.mkdtempSync(path.join(os.tmpdir(), "cupaudit-release-"));
function copyTree(source, target) {
  if (!fs.statSync(source).isDirectory()) {
    fs.writeFileSync(target, fs.readFileSync(source));
    return;
  }
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source)) {
    copyTree(path.join(source, entry), path.join(target, entry));
  }
}

const staging = path.join(output, "staging");
fs.mkdirSync(staging);
try {
  for (const entry of ["bin", "src", "package.json", "README.md", "LICENSE"]) {
    copyTree(path.join(root, entry), path.join(staging, entry));
  }
  // Bundle the release CLI and keep the template it copies during init.
  execSync("npm exec --yes --package=esbuild@0.25.12 -- esbuild bin/cupaudit.mjs " +
    "--bundle --platform=node --format=esm --target=node18 --minify --outfile=../cupaudit.mjs --log-level=warning", {
    cwd: staging, stdio: ["ignore", "ignore", "inherit"],
  });
  const guard = fs.readFileSync(path.join(staging, "src", "workflow", "diff-guard.mjs"));
  fs.rmSync(path.join(staging, "src"), { recursive: true });
  fs.mkdirSync(path.join(staging, "src"));
  fs.writeFileSync(path.join(staging, "src", "diff-guard.mjs"), guard);
  copyTree(path.join(output, "cupaudit.mjs"), path.join(staging, "bin", "cupaudit.mjs"));
  fs.unlinkSync(path.join(output, "cupaudit.mjs"));
  const [pack] = JSON.parse(execSync("npm pack --json --pack-destination ..", {
    cwd: staging, encoding: "utf8",
  }));
  const maxPackageSize = 48_000;
  if (pack.size >= maxPackageSize) {
    throw new Error(`Package is ${pack.size} bytes; expected less than ${maxPackageSize}.`);
  }
  console.error("Package size: " + pack.size + " bytes");
  console.log(path.join(output, pack.filename));
} finally {
  fs.rmSync(staging, { recursive: true, force: true });
}
