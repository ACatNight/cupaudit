import { mask, snapshot } from "./c-like.mjs";

const TEST = /#\[\s*(?:\w+::)*test(?:\([^)]*\))?\s*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub\s+)?(?:async\s+)?fn\s+(?<name>\w+)\s*\([^)]*\)[^{;]*\{/g;

export function hasRustTests(source) {
  return !mask(source, "rust").code.matchAll(TEST).next().done;
}

export function extractRustSnapshot(source) {
  return snapshot(source, "rust", {
    tests: TEST,
    assertions: /(?:\b(?:debug_)?assert(?:_eq|_ne|_matches)?!\s*[(\[{]|\b(?:test|check|verify|expect)_[a-z0-9_]+!\s*[(\[{]|\.\s*assert\s*\(\s*\))/g,
    headerAssertions: /#\[\s*should_panic(?:\s*\([^)]*\))?\s*\]/g,
    skips: /#\[\s*ignore(?:\s*=\s*[^\]]*)?\s*\]/g,
    suppressions: (code) => [...code.matchAll(/#!?\[\s*allow\s*\(\s*(?:warnings|dead_code|unused\w*|clippy::all)\b/g)].length,
  });
}
