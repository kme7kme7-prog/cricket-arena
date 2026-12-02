// Deterministic trigonometry.
//
// Math.sin / Math.cos / Math.atan2 are NOT guaranteed by the ECMAScript spec
// to be bit-identical across engines, so the engine never calls them.
// Headings are integers in [0, ANG) ("binary angle units"); 0 = +x (east),
// increasing heading turns CLOCKWISE on screen (because +y points down).
// The sin/cos tables are built with plain + - * / (IEEE-754 exact rounding)
// and filled using exact symmetries, so e.g. COS[(2048 - h) & 4095] === -COS[h].

export const ANG = 4096;            // units per full turn
export const ANG_MASK = ANG - 1;
export const HALF = ANG / 2;        // 180 degrees
export const QUARTER = ANG / 4;     // 90 degrees
const PI = 3.141592653589793;
export const UNIT_TO_RAD = (2 * PI) / ANG;

function taylorSin(x) { // accurate for |x| <= pi/2
  const x2 = x * x;
  let term = x, sum = x;
  for (let n = 1; n <= 14; n++) {
    term = -term * x2 / ((2 * n) * (2 * n + 1));
    sum += term;
  }
  return sum;
}

export const SIN = new Float64Array(ANG);
export const COS = new Float64Array(ANG);
for (let k = 0; k <= QUARTER; k++) SIN[k] = taylorSin(k * UNIT_TO_RAD);
SIN[QUARTER] = 1;
for (let k = QUARTER + 1; k < HALF; k++) SIN[k] = SIN[HALF - k];
for (let k = HALF; k < ANG; k++) SIN[k] = -SIN[k - HALF];
SIN[0] = 0; SIN[HALF] = 0;
for (let k = 0; k < ANG; k++) COS[k] = SIN[(k + QUARTER) & ANG_MASK];

/** Deterministic atan for any finite z (radians). */
function detAtan(z) {
  let sign = 1;
  if (z < 0) { sign = -1; z = -z; }
  let inv = false;
  if (z > 1) { z = 1 / z; inv = true; }
  // two half-angle reductions: atan(z) = 2 atan(z / (1 + sqrt(1 + z^2)))
  z = z / (1 + Math.sqrt(1 + z * z));
  z = z / (1 + Math.sqrt(1 + z * z));
  const z2 = z * z;
  let term = z, sum = z;
  for (let n = 1; n <= 12; n++) {
    term = -term * z2;
    sum += term / (2 * n + 1);
  }
  let r = 4 * sum;
  if (inv) r = PI / 2 - r;
  return sign * r;
}

/** Deterministic atan2(y, x) in radians, range (-pi, pi]. */
export function detAtan2(y, x) {
  if (x === 0 && y === 0) return 0;
  if (x > 0) return detAtan(y / x);
  if (x < 0) return y >= 0 ? detAtan(y / x) + PI : detAtan(y / x) - PI;
  return y > 0 ? PI / 2 : -PI / 2;
}

/** Heading (integer units) pointing along vector (x, y). */
export function headingOf(x, y) {
  const a = detAtan2(y, x);
  let h = Math.round(a / UNIT_TO_RAD);
  return ((h % ANG) + ANG) & ANG_MASK;
}

/** Signed smallest difference b - a in units, range [-2048, 2047]. */
export function headingDiff(a, b) {
  return ((b - a + HALF) & ANG_MASK) - HALF;
}
