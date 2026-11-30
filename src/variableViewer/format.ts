// Decoding and number formatting for the variable viewer grid. No VS Code or DOM dependency (unit-tested).

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) { t[B64.charCodeAt(i)] = i; }
  return t;
})();

/** Decode base64 (as written by Octave's base64_encode) into bytes; whitespace and padding are skipped. */
export function decodeBase64(s: string): Uint8Array {
  const out = new Uint8Array(Math.floor(s.length * 3 / 4));
  let n = 0, acc = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) { continue; }
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = (acc >> bits) & 0xff; }
  }
  return out.subarray(0, n);
}

/** Little-endian float64 values from base64 (x86 Octave writes its native byte order). */
export function decodeDoubles(s: string): Float64Array {
  const bytes = decodeBase64(s);
  const n = Math.floor(bytes.length / 8);
  const copy = new Uint8Array(n * 8);  // aligned copy: Float64Array needs an offset that is a multiple of 8
  copy.set(bytes.subarray(0, n * 8));
  const dv = new DataView(copy.buffer);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) { out[i] = dv.getFloat64(i * 8, true); }
  return out;
}

/** Running statistics of the finite values of one column, which decide how the column is formatted. */
export interface ColStats { maxAbs: number; minAbs: number; allInt: boolean; }

export function newStats(): ColStats { return { maxAbs: 0, minAbs: Infinity, allInt: true }; }

export function addToStats(s: ColStats, v: number): void {
  if (!Number.isFinite(v)) { return; }
  const a = Math.abs(v);
  if (a > s.maxAbs) { s.maxAbs = a; }
  if (a > 0 && a < s.minAbs) { s.minAbs = a; }
  if (s.allInt && !Number.isInteger(v)) { s.allInt = false; }
}

/** int: whole numbers; fixed: `decimals` after the point; exp: mantissa with 4 decimals, like Octave's short e. */
export type NumFormat = { kind: 'int' } | { kind: 'fixed'; decimals: number } | { kind: 'exp' };

/**
 * A column format in the spirit of Octave's `format short` (5 significant digits), but chosen per column and
 * without a common scale factor ("1.0e+03 *"), which would be easy to miss when scrolling:
 * whole numbers print as integers; values from 0.001 to 99999 as fixed point with 5 significant digits of the
 * largest value (1 to 4 decimals); larger, smaller or widely spread values in exponent form.
 */
export function chooseFormat(s: ColStats, integerClass = false): NumFormat {
  if (integerClass) { return { kind: 'int' }; }
  if (s.allInt && s.maxAbs < 1e10) { return { kind: 'int' }; }
  if (s.maxAbs >= 1e5 || s.maxAbs < 1e-3 || (s.minAbs < Infinity && s.maxAbs / s.minAbs >= 1e5)) { return { kind: 'exp' }; }
  const intDigits = Math.max(1, Math.floor(Math.log10(s.maxAbs)) + 1);
  return { kind: 'fixed', decimals: Math.min(4, Math.max(1, 5 - intDigits)) };
}

export function formatNumber(v: number, f: NumFormat): string {
  if (Number.isNaN(v)) { return 'NaN'; }
  if (!Number.isFinite(v)) { return v > 0 ? 'Inf' : '-Inf'; }
  switch (f.kind) {
    case 'int': return Number.isInteger(v) && Math.abs(v) < 1e21 ? v.toFixed(0) : expForm(v);
    case 'fixed': return v.toFixed(f.decimals);
    case 'exp': return expForm(v);
  }
}

/** 1.2346e+05 / 1.2346e-07: Octave's exponent form (at least two exponent digits). */
function expForm(v: number): string {
  if (v === 0) { return '0'; }
  const [m, e] = v.toExponential(4).split('e');
  const sign = e[0] === '-' ? '-' : '+';
  const digits = e.replace(/^[+-]/, '');
  return `${m}e${sign}${digits.length < 2 ? '0' + digits : digits}`;
}

/** A complex value as "re + imi" / "re - imi" with both parts in the column's format. */
export function formatComplex(re: number, im: number, f: NumFormat): string {
  const neg = im < 0 || Object.is(im, -0);
  return `${formatNumber(re, f)} ${neg ? '-' : '+'} ${formatNumber(Math.abs(im), f)}i`;
}

/** Full precision (shortest text that reads back as the same double), for the status line and copying. */
export function fullValue(re: number, im?: number): string {
  const one = (v: number) => Number.isNaN(v) ? 'NaN' : !Number.isFinite(v) ? (v > 0 ? 'Inf' : '-Inf') : String(v);
  if (im === undefined) { return one(re); }
  const neg = im < 0 || Object.is(im, -0);
  return `${one(re)}${neg ? '-' : '+'}${one(Math.abs(im))}i`;
}

/** A char code as shown in a cell: control characters as escapes so the grid stays one line per row. */
export function charCell(code: number): string {
  switch (code) {
    case 0: return '\\0';
    case 9: return '\\t';
    case 10: return '\\n';
    case 13: return '\\r';
  }
  return code < 32 ? `\\x${code.toString(16).padStart(2, '0')}` : String.fromCharCode(code);
}
