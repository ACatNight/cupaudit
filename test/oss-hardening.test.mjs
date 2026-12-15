import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateFileChange } from "../src/core/analyzer.mjs";
import { evaluateSourceGuards } from "../src/core/source-guard.mjs";
import { isTestOrSnapFile } from "../src/core/git.mjs";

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

  it("recognizes legacy test/ and tests/ JS directories while ignoring fixtures and helpers", () => {
    assert.equal(isTestOrSnapFile("test/unit/ajax.js"), true);
    assert.equal(isTestOrSnapFile("test/app.js"), true);
    assert.equal(isTestOrSnapFile("tests/router.mjs"), true);
    assert.equal(isTestOrSnapFile("test/fixtures/sample.js"), false);
    assert.equal(isTestOrSnapFile("test/helpers/mock.js"), false);
    assert.equal(isTestOrSnapFile("test/support/env.js"), false);
  });

  it("supports QUnit.test / QUnit.skip and JUnit 4 @Test(expected = ...)", () => {
    const qunitFindings = evaluateFileChange({
      filePath: "test/unit/ajax.js",
      status: "M",
      beforeSource: `QUnit.test("loads", function(assert) {
  assert.strictEqual(1, 1);
});
`,
      afterSource: `QUnit.skip("loads", function(assert) {
  assert.strictEqual(1, 1);
});
`,
    });
    assert.ok(qunitFindings.some((f) => f.rule === "NEW_SKIP_ADDED"));

    const junit4Findings = evaluateFileChange({
      filePath: "src/test/java/LegacyTest.java",
      status: "M",
      beforeSource: `class LegacyTest {
  @Test
  public void ok() { assertEquals(1, 1); }
}
`,
      afterSource: `class LegacyTest {
  @Test
  public void ok() { assertEquals(1, 1); }
  @Test(expected = IllegalArgumentException.class)
  public void throwsOnBadInput() { parse(null); }
}
`,
    });
    assert.equal(junit4Findings.length, 0);
  });

  it("propagates same-file assertion helpers across JS/TS, Go, Java, and Python while still catching truly empty tests", () => {
    const tsFindings = evaluateFileChange({
      filePath: "src/compile.test.ts",
      status: "M",
      beforeSource: `function differential(x) { expect(x).toBe(1); }
function noop() { return 1; }
test("a", () => { expect(1).toBe(1); });
`,
      afterSource: `function differential(x) { expect(x).toBe(1); }
function noop() { return 1; }
test("a", () => { expect(1).toBe(1); });
test("uses helper", () => { differential(1); });
test("still empty", () => { noop(); });
`,
    });
    assert.equal(tsFindings.length, 1);
    assert.equal(tsFindings[0].rule, "EMPTY_TEST_ADDED");
    assert.match(tsFindings[0].message, /still empty/);

    const goFindings = evaluateFileChange({
      filePath: "args_test.go",
      status: "M",
      beforeSource: `package p
func expectSuccess(t *testing.T, err error) { if err != nil { t.Errorf("err") } }
func TestOld(t *testing.T) { expectSuccess(t, nil) }
`,
      afterSource: `package p
func expectSuccess(t *testing.T, err error) { if err != nil { t.Errorf("err") } }
func TestOld(t *testing.T) { expectSuccess(t, nil) }
func TestNew(t *testing.T) { expectSuccess(t, nil) }
`,
    });
    assert.equal(goFindings.length, 0);

    const javaFindings = evaluateFileChange({
      filePath: "src/test/java/ReaderTest.java",
      status: "M",
      beforeSource: `class ReaderTest {
  private void checkRead(String s) { assertThat(s).isNotEmpty(); }
  @Test public void oldTest() { checkRead("a"); }
}
`,
      afterSource: `class ReaderTest {
  private void checkRead(String s) { assertThat(s).isNotEmpty(); }
  @Test public void oldTest() { checkRead("a"); }
  @Test public void newTest() { checkRead("b"); }
}
`,
    });
    assert.equal(javaFindings.length, 0);

    const pyFindings = evaluateFileChange({
      filePath: "tests/test_cli.py",
      status: "M",
      beforeSource: `def verify_out(val):
    assert val == "ok"
def test_old():
    verify_out("ok")
`,
      afterSource: `def verify_out(val):
    assert val == "ok"
def test_old():
    verify_out("ok")
def test_new():
    verify_out("ok")
`,
    });
    assert.equal(pyFindings.length, 0);
  });

  it("recognizes Rust assert_cmd .assert() and Spring MockMvc .andExpect() / WebTestClient .expect()", () => {
    const rustFindings = evaluateFileChange({
      filePath: "tests/integration_tests.rs",
      status: "M",
      beforeSource: `#[test]
fn old_cli() { assert_eq!(1, 1); }
`,
      afterSource: `#[test]
fn old_cli() { assert_eq!(1, 1); }
#[test]
fn bat_cli() {
    bat().args(["--color=never"]).assert().code(1);
}
`,
    });
    assert.equal(rustFindings.length, 0);

    const springFindings = evaluateFileChange({
      filePath: "src/test/java/OwnerControllerTests.java",
      status: "M",
      beforeSource: `class OwnerControllerTests {
  @Test void ok() { assertEquals(1, 1); }
}
`,
      afterSource: `class OwnerControllerTests {
  @Test void ok() { assertEquals(1, 1); }
  @Test void validatesCity() throws Exception {
    mockMvc.perform(post("/owners/new")).andExpect(status().isOk());
  }
  @Test void webClientCheck() {
    webTestClient.get().uri("/api").exchange().expectStatus().isOk();
    client.get().expect(res -> {});
  }
}
`,
    });
    assert.equal(springFindings.length, 0);
  });

  it("OSS-12: recognizes test-d/ type-test directories as test files", () => {
    assert.equal(isTestOrSnapFile("test-d/client-types.ts"), true);
    assert.equal(isTestOrSnapFile("packages/sdk/test-d/hooks.ts"), true);
    assert.equal(isTestOrSnapFile("test-d/fixtures/sample.ts"), false);
    assert.equal(isTestOrSnapFile("packages/sdk/test-d/helpers/sample.mts"), false);
  });

  it("OSS-13: downgrades guarded Go t.Skip with reason to warn while blocking unconditional t.Skip", () => {
    const guarded = evaluateFileChange({
      filePath: "env_probe_test.go",
      status: "M",
      beforeSource: `package demo
import "testing"
func TestBase(t *testing.T) {
	if false { t.Fatal("fail") }
}
`,
      afterSource: `package demo
import "testing"
func TestBase(t *testing.T) {
	if false { t.Fatal("fail") }
}
func TestOptionalTool(t *testing.T) {
	if !hasOptionalBinary() {
		t.Skip("optional binary missing")
	}
	if !runCheck() { t.Fatal("fail") }
}
`,
    });
    assert.equal(guarded.length, 1);
    assert.equal(guarded[0].rule, "NEW_SKIP_ADDED");
    assert.equal(guarded[0].severity, "warn");

    const beforeSource = "func TestBase(t *testing.T) {\n  if !check() { t.Fatal(\"failed\") }\n}\n";
    for (const [statement, severity] of [
      ["if err := probe(); err != nil { t.Skipf(\"probe failed: %v\", err) }", "warn"],
      ["if ready() { runTool() } else { t.Skip(\x60optional tool missing\x60) }", "warn"],
      ["if !ready() { t.Skip(/* check */ \"optional tool missing\") }", "warn"],
      ["if ready() { runTool() }\n  t.Skip(\"flaky\")", "error"],
      ["t.Skip(\"flaky\")", "error"],
      ["if true { t.Skip(\"flaky\") }", "error"],
      ["if !ready() { t.Skip(\"   \") }", "error"],
      ["if !ready() { t.Skip( // \"comment only\"\n  ) }", "error"],
      ["if !ready() { t.Skip() }", "error"],
      ["if !ready() { t.SkipNow() }", "error"],
    ]) {
      const findings = evaluateFileChange({
        filePath: "env_probe_test.go",
        status: "M",
        beforeSource,
        afterSource: beforeSource.replace("  if !check()", `  ${statement}\n  if !check()`),
      });
      assert.equal(findings.length, 1, statement);
      assert.equal(findings[0].rule, "NEW_SKIP_ADDED");
      assert.equal(findings[0].severity, severity, statement);
    }

    const guardedSource = beforeSource.replace("  if !check()", "  if !ready() {\n    t.Skip(\"optional tool missing\")\n  }\n  if !check()");
    const moved = evaluateFileChange({
      filePath: "env_probe_test.go",
      status: "M",
      beforeSource: guardedSource,
      afterSource: guardedSource.replace("  if !ready() {\n", "").replace("\n  }\n", "\n"),
    });
    assert.equal(moved.find((finding) => finding.rule === "NEW_SKIP_ADDED")?.severity, "error");
  });

  it("OSS-14: recognizes Rust custom test/check/verify assertion macros while still flagging empty tests", () => {
    const findings = evaluateFileChange({
      filePath: "src/parser_tests.rs",
      status: "M",
      beforeSource: `#[test]
fn existing_case() { assert_eq!(1, 1); }
`,
      afterSource: `#[test]
fn existing_case() { assert_eq!(1, 1); }
#[test]
fn macro_checked_case() {
    test_parse_error!("bad_input", ParseError::Invalid);
}
#[test]
fn genuinely_empty_case() {
    let _x = 42;
}
`,
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, "EMPTY_TEST_ADDED");
    assert.match(findings[0].message, /genuinely_empty_case/);
    assert.doesNotMatch(findings[0].message, /macro_checked_case/);
  });

  it("OSS-15: ignores Java catch blocks with 'not supported' fallback comments while keeping empty catch flagged", () => {
    const cleanFallback = evaluateSourceGuards({
      filePath: "src/main/java/com/example/NumericValue.java",
      status: "M",
      beforeSource: "class NumericValue {}\n",
      afterSource: `class NumericValue {
  boolean eq(NumericValue other) {
    try {
      return toBigDecimal().compareTo(other.toBigDecimal()) == 0;
    } catch (NumberFormatException e) {
      // Lazy number representation is not supported by BigDecimal; compare as double
    }
    return Double.compare(asDouble(), other.asDouble()) == 0;
  }
}
`,
    });
    assert.equal(cleanFallback.filter((f) => f.rule === "SILENT_ERROR_SWALLOWED").length, 0);

    const silentEmpty = evaluateSourceGuards({
      filePath: "src/main/java/com/example/NumericValue.java",
      status: "M",
      beforeSource: "class NumericValue {}\n",
      afterSource: `class NumericValue {
  void parse() {
    try { doWork(); } catch (Exception e) { /* ignore */ }
  }
}
`,
    });
    assert.equal(silentEmpty.filter((f) => f.rule === "SILENT_ERROR_SWALLOWED").length, 1);
  });
});
