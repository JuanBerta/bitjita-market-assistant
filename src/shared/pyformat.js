// Number formatting that matches Python's format() behaviour.
//
// JavaScript's toFixed() rounds exact ties half-up (1.25 -> "1.3") while
// Python rounds them half-to-even (1.25 -> "1.2"). The original application
// was written in Python, so values such as "1.2k" distances are reproduced the
// same way here.

function incrementDigitString(digits) {
  const chars = digits.split("");
  let i = chars.length - 1;
  while (i >= 0) {
    if (chars[i] === "9") {
      chars[i] = "0";
      i -= 1;
    } else {
      chars[i] = String(Number(chars[i]) + 1);
      return chars.join("");
    }
  }
  return "1" + chars.join("");
}

function groupThousands(intDigits) {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Equivalent of Python's f"{value:.{digits}f}" (or f"{value:,.{digits}f}"
 * when `comma` is true).
 */
export function pyFixed(value, digits = 0, comma = false) {
  const x = Number(value);
  if (!Number.isFinite(x)) {
    if (Number.isNaN(x)) return "nan";
    return x < 0 ? "-inf" : "inf";
  }

  const negative = x < 0 || Object.is(x, -0);
  const abs = Math.abs(x);

  // toFixed() gives the exact decimal expansion of the double, so a tail of
  // "5000..." really is an exact tie.
  const probeDigits = Math.min(100, digits + 30);
  const long = abs.toFixed(probeDigits);
  const dot = long.indexOf(".");
  const intPart = dot === -1 ? long : long.slice(0, dot);
  const frac = dot === -1 ? "" : long.slice(dot + 1);

  let kept = intPart + frac.slice(0, digits);
  const rest = frac.slice(digits);

  let roundUp = false;
  if (rest.length > 0) {
    const first = rest[0];
    if (first > "5") {
      roundUp = true;
    } else if (first === "5") {
      if (/[1-9]/.test(rest.slice(1))) {
        roundUp = true;
      } else {
        roundUp = Number(kept[kept.length - 1]) % 2 === 1; // tie -> even
      }
    }
  }
  if (roundUp) kept = incrementDigitString(kept);

  let intDigits = digits > 0 ? kept.slice(0, kept.length - digits) : kept;
  const fracDigits = digits > 0 ? kept.slice(kept.length - digits) : "";
  if (intDigits === "") intDigits = "0";
  if (comma) intDigits = groupThousands(intDigits);

  let out = fracDigits ? `${intDigits}.${fracDigits}` : intDigits;
  const isZero = /^[0.,]*$/.test(out);
  if (negative && !isZero) out = "-" + out;
  else if (negative && isZero && Object.is(x, -0)) out = "-" + out;
  return out;
}

/** f"{value:,.0f}" */
export function fmtInt(value) {
  return pyFixed(value, 0, true);
}

/** f"{value:,.{digits}f}" */
export function fmtComma(value, digits = 0) {
  return pyFixed(value, digits, true);
}

/** Python's round-half-to-even for integers (used by int(round(x))). */
export function roundHalfEven(x) {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/** Python's round(x, ndigits) followed by float conversion. */
export function roundTo(x, digits) {
  return Number(pyFixed(x, digits, false));
}
