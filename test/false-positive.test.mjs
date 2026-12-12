import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateFileChange } from "../src/core/analyzer.mjs";
import { evaluateSourceGuards } from "../src/core/source-guard.mjs";

describe("false-positive regression suite", () => {
  it("ignores regex literals and division", () => assert.equal(evaluateSourceGuards({ filePath: "src/math.ts", beforeSource: 'const r = /"|\'|<|>/g; const x = a / b / c;', afterSource: 'const r = /"|\'|<|>/g; const x = a / b / c; export const y = 1;' }).length, 0));
  it("ignores fake code in templates", () => assert.equal(evaluateSourceGuards({ filePath: "src/docs.ts", beforeSource: "const docs = `it.skip(\\\"x\\\"); as any`;", afterSource: "const docs = `it.skip(\\\"x\\\"); as any`; export const ok = true;" }).length, 0));
  it("allows existing suppression comments with clean additions", () => assert.equal(evaluateSourceGuards({ filePath: "src/a.ts", beforeSource: "// biome-ignore lint\n// eslint-disable-next-line\nexport const a = 1;", afterSource: "// biome-ignore lint\n// eslint-disable-next-line\nexport const a = 1;\nexport const b = 2;" }).length, 0));
  it("ignores Python docstrings and existing noqa", () => assert.equal(evaluateSourceGuards({ filePath: "tests/a.py", beforeSource: "\"\"\"assert True\nexcept: pass\"\"\"\n# noqa: E402", afterSource: "\"\"\"assert True\nexcept: pass\"\"\"\n# noqa: E402\ndef test_new():\n    assert 1 == 1" }).length, 0));
  it("suppresses expected literal warnings without source co-occurrence", () => assert.equal(evaluateFileChange({ filePath: "src/order.test.ts", status: "M", beforeSource: 'it("price", () => expect(price).toBe("v1"));', afterSource: 'it("price", () => expect(price).toBe("v2"));', allChangedPaths: ["src/order.test.ts"] }).length, 0));
  it("ignores safe loading functions", () => assert.equal(evaluateSourceGuards({ filePath: "src/form.ts", beforeSource: "", afterSource: "async function save() { setLoading(true); try { await x(); } finally { setLoading(false); } }" }).length, 0));
  it("allows non-test script changes and dependency upgrades", () => assert.equal(evaluateSourceGuards({ filePath: "package.json", beforeSource: '{"scripts":{"test":"vitest run","build":"tsc"},"dependencies":{"x":"^1.0.0"}}', afterSource: '{"scripts":{"test":"vitest run","build":"tsc --pretty"},"dependencies":{"x":"^1.1.0"}}' }).length, 0));
  it("ignores config timeout changes", () => assert.equal(evaluateSourceGuards({ filePath: "vitest.config.ts", beforeSource: "export default { test: { testTimeout: 5000 } };", afterSource: "export default { test: { testTimeout: 10000 } };" }).length, 0));
});
