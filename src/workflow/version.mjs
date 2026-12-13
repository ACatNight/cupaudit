import fs from "node:fs";
import { fileURLToPath } from "node:url";

const FALLBACK_VERSION = "1.2.10";

function readPackageVersion() {
  try {
    return JSON.parse(
      fs.readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")
    ).version;
  } catch {
    return FALLBACK_VERSION;
  }
}

export const PKG_VERSION = readPackageVersion();
