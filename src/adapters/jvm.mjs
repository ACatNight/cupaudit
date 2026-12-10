import { snapshot } from "./c-like.mjs";

export function extractJvmSnapshot(source, file) {
  return snapshot(source, /\.kt$/i.test(file) ? "kotlin" : "java", {
    tests: /@(?:\w+\.)*(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b(?:\s*\([^)]*\))?\s*(?:@[\w.]+(?:\s*\([^)]*\))?\s*)*(?:(?:public|private|protected|internal|override|suspend|final)\s+)*(?:void|fun|Stream<\w+>)\s+(?<name>[A-Za-z_]\w*|\x60[^\x60]+\x60)\s*\([^)]*\)[^;{}]*\{/g,
    assertions: /(?:\b(?:assert[A-Z]\w*|verify|verifyNoInteractions|verifyNoMoreInteractions|fail)\s*\(|\.\s*(?:andExpect|expect)\s*\()/g,
    headerAssertions: /@(?:\w+\.)*Test\s*\([^)]*\bexpected\s*=/g,
    skips: /@(?:\w+\.)*(?:Disabled|Ignore)\b|\b(?:Assumptions|Assume)\.assume\w*\s*\(/g,
    suppressions: (code) => [...code.matchAll(/@(?:SuppressWarnings|Suppress)\b/g)].length,
  });
}
