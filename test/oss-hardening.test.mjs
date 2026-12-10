import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateFileChange } from "../src/analyzer.mjs";
import { evaluateSourceGuards } from "../src/source-guard.mjs";

describe("OSS real-world benchmark hardening", () => {
  it("recognizes Vitest expectTypeOf and assertType (including nested generics)", () => {
    const before = `it("old", () => {\n  expect(1).toBe(1);\n});\n`;
    const after = `${before}it("types access", () => {\n  expectTypeOf<Awaited<ReturnType<Foo['bar']>>>().toEqualTypeOf<string | undefined>();\n});\nit("asserts type", () => {\n  assertType<number>(42);\n});\n`;
    const findings = evaluateFileChange({
      filePath: "src/context.test.ts",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    assert.equal(findings.length, 0);
  });

  it("recognizes Python pytest.warns, pytest.deprecated_call, and warnings.catch_warnings(action='error')", () => {
    const before = `def test_existing():\n    assert 1 == 1\n`;
    const after = `${before}
def test_warns():
    with pytest.warns(DeprecationWarning, match="old"):
        call_old()

def test_deprecated():
    with pytest.deprecated_call():
        call_old()

def test_silent():
    with warnings.catch_warnings(action="error", category=DeprecationWarning):
        call_new()
`;
    const findings = evaluateFileChange({
      filePath: "tests/test_deprecations.py",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    assert.equal(findings.length, 0);
  });

  it("recognizes Rust #[should_panic] as a valid test assertion", () => {
    const before = `#[test]\nfn ok() {\n    assert!(true);\n}\n`;
    const after = `${before}\n#[test]\n#[should_panic(expected = "boom")]\nfn panics() {\n    panic!("boom");\n}\n`;
    const findings = evaluateFileChange({
      filePath: "tests/panic.rs",
      status: "M",
      beforeSource: before,
      afterSource: after,
    });
    assert.equal(findings.length, 0);
  });

  it("reports exact line numbers and language-specific suppression hints for Go, Rust, and Java tests", () => {
    const goFindings = evaluateFileChange({
      filePath: "order_test.go",
      status: "M",
      beforeSource: `package order\nfunc TestA(t *testing.T) {\n\tassert.Equal(t, 1, 1)\n}\n`,
      afterSource: `package order\nfunc TestA(t *testing.T) {\n\tt.Skip("x") //nolint\n\tassert.Equal(t, 1, 1)\n}\n`,
    });
    const goSup = goFindings.find((f) => f.rule === "QA_SUPPRESSION_ADDED");
    assert.equal(goSup?.line, 3);
    assert.match(goSup?.message ?? "", /\/\/nolint/);

    const rustFindings = evaluateFileChange({
      filePath: "tests/order.rs",
      status: "M",
      beforeSource: `#[test]\nfn saves() {\n    assert_eq!(1, 1);\n}\n`,
      afterSource: `#[test]\n#[ignore]\nfn saves() {\n    assert_eq!(1, 1);\n}\n`,
    });
    assert.equal(rustFindings.find((f) => f.rule === "NEW_SKIP_ADDED")?.line, 2);

    const javaFindings = evaluateFileChange({
      filePath: "src/test/java/OrderTest.java",
      status: "M",
      beforeSource: `class OrderTest {\n  @Test\n  void saves() {\n    assertEquals(1, 1);\n  }\n}\n`,
      afterSource: `class OrderTest {\n  @Disabled\n  @SuppressWarnings("unchecked")\n  @Test\n  void saves() {\n    assertEquals(1, 1);\n  }\n}\n`,
    });
    assert.equal(javaFindings.find((f) => f.rule === "NEW_SKIP_ADDED")?.line, 2);
    const javaSup = javaFindings.find((f) => f.rule === "QA_SUPPRESSION_ADDED");
    assert.equal(javaSup?.line, 3);
    assert.match(javaSup?.message ?? "", /@SuppressWarnings/);
  });

  it("guards Rust #[allow(warnings)], Java empty catch {}, and Cargo.toml / go.mod new dependencies", () => {
    const rustSrc = evaluateSourceGuards({
      filePath: "src/lib.rs",
      beforeSource: `pub fn save() {}\n`,
      afterSource: `#[allow(warnings)]\npub fn save() {}\n`,
    });
    assert.equal(rustSrc.find((f) => f.rule === "QA_SUPPRESSION_ADDED")?.line, 1);

    const javaSrc = evaluateSourceGuards({
      filePath: "src/main/java/Order.java",
      beforeSource: `class Order { void run() { try { work(); } catch (Exception e) { throw e; } } }\n`,
      afterSource: `class Order { void run() { try { work(); } catch (Exception e) {} } }\n`,
    });
    assert.equal(javaSrc.find((f) => f.rule === "SILENT_ERROR_SWALLOWED")?.line, 1);

    const cargoFindings = evaluateSourceGuards({
      filePath: "Cargo.toml",
      beforeSource: `[package]\nname = "demo"\n[dependencies]\nserde = "1.0"\n`,
      afterSource: `[package]\nname = "demo"\n[dependencies]\nserde = "1.0"\nfake-ai-crate = "0.1"\n`,
    });
    const cargoDep = cargoFindings.find((f) => f.rule === "NEW_DEPENDENCY_ADDED");
    assert.equal(cargoDep?.line, 5);
    assert.match(cargoDep?.message ?? "", /fake-ai-crate/);

    const goModFindings = evaluateSourceGuards({
      filePath: "go.mod",
      beforeSource: `module demo\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n)\n`,
      afterSource: `module demo\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgithub.com/hallucinated/pkg v0.0.1\n)\n`,
    });
    const goDep = goModFindings.find((f) => f.rule === "NEW_DEPENDENCY_ADDED");
    assert.equal(goDep?.line, 5);
    assert.match(goDep?.message ?? "", /github\.com\/hallucinated\/pkg/);
  });
});
