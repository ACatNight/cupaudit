/**
 * Comment-driven bonus guard (from The Third Cup's 62 comments):
 * Flags async UI submit/loading handlers in changed JS/TS source files that lock
 * a button or set submitting/loading state without a `finally` block to unlock on error.
 */
export function evaluateSourceAsyncGuards({ filePath, afterSource }) {
  const findings = [];
  if (!afterSource || !/\.[cm]?[jt]sx?$/i.test(filePath)) return findings;
  if (/cupaudit-ignore\b/i.test(afterSource)) return findings;

  // Match async functions that mention submitting/loading/disabled lock AND await fetch/submit
  const hasAsync = /\basync\b/.test(afterSource);
  const locksSubmit =
    /\b(?:setIsSubmitting|setSubmitting|setLoading|isSubmitting\s*=|\.disabled\s*=)\s*\(?\s*true\b/.test(
      afterSource
    );
  const hasFinally = /\bfinally\s*\{/.test(afterSource);

  if (hasAsync && locksSubmit && !hasFinally) {
    findings.push({
      rule: "MISSING_FINALLY_UNLOCK",
      severity: "warn",
      filePath,
      message:
        "Async submit/loading lock detected without a `finally` block — error paths may leave the button permanently frozen.",
    });
  }

  return findings;
}
