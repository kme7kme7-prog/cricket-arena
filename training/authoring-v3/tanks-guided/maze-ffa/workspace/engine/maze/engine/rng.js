// Seeded deterministic PRNG (sfc32) + seed hashing.
// Only 32-bit integer ops (Math.imul, >>>, |, ^, +) are used, so the output is
// bit-identical on every JS engine. The generator state is a plain array of
// four uint32 numbers so it can live inside the JSON-serializable game state.

/** Hash an arbitrary string/number seed into a uint32 (cyrb-style mix). */
export function hashSeed(seed) {
  const s = String(seed);
  let h1 = 0xdeadbeef ^ s.length, h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return ((h1 ^ h2) >>> 0);
}

/** Create a fresh RNG state (array of 4 uint32) from any seed. */
export function rngCreate(seed, stream = 0) {
  let x = (hashSeed(seed) ^ Math.imul(stream + 1, 0x9e3779b9)) >>> 0;
  // splitmix32 to fill the four words
  const st = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    x = (x + 0x9e3779b9) >>> 0;
    let z = x;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    st[i] = (z ^ (z >>> 16)) >>> 0;
  }
  if ((st[0] | st[1] | st[2] | st[3]) === 0) st[0] = 1;
  for (let i = 0; i < 12; i++) rngU32(st); // warm up
  return st;
}

/** Next uint32. Mutates `st` in place. */
export function rngU32(st) {
  let a = st[0], b = st[1], c = st[2], d = st[3];
  const t = (((a + b) >>> 0) + d) >>> 0;
  d = (d + 1) >>> 0;
  a = b ^ (b >>> 9);
  b = (c + (c << 3)) >>> 0;
  c = (c << 21) | (c >>> 11);
  c = (c + t) >>> 0;
  st[0] = a >>> 0; st[1] = b; st[2] = c; st[3] = d;
  return t;
}

/** Uniform float in [0, 1). */
export function rngFloat(st) {
  return rngU32(st) / 4294967296;
}

/** Uniform integer in [lo, hi] (inclusive). */
export function rngInt(st, lo, hi) {
  const span = hi - lo + 1;
  return lo + (rngU32(st) % span);
}

/** Fisher-Yates shuffle in place. */
export function rngShuffle(st, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = rngU32(st) % (i + 1);
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

/** A Math.random-compatible function backed by its own private state. */
export function makeRandomFn(seed, stream) {
  const st = rngCreate(seed, stream);
  return () => rngU32(st) / 4294967296;
}
