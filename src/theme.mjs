export function theme(stream, plain = false) {
  const { NO_COLOR, TERM, FORCE_COLOR, COLORTERM } = process.env;
  const color = !plain && !NO_COLOR && TERM !== "dumb" && FORCE_COLOR !== "0" &&
    (FORCE_COLOR === "1" || Boolean(stream?.isTTY));
  const truecolor = color && /(?:truecolor|24bit)/i.test(COLORTERM || "");
  const esc = (code) => (color ? "\x1b[" + code + "m" : "");
  return {
    RED: esc(31),
    YELLOW: esc(33),
    GREEN: esc(32),
    CYAN: esc(36),
    BRAND: truecolor ? "\x1b[38;2;212;149;94m" : esc(33),
    DIM: esc(2),
    BOLD: esc(1),
    RESET: esc(0),
    ok: color ? "✓" : "[OK]",
    fail: color ? "✗" : "[X]",
    warn: color ? "▲" : "[!]",
    dot: color ? "·" : "|",
  };
}
