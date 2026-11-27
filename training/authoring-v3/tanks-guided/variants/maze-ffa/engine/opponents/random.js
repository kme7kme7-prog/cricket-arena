// provenance: games/maze-tanks/bots/random.mjs
// random — the chaos baseline.
// Holds a random (move, turn) for a random number of ticks and fires with a
// fixed probability. Uses Math.random(), which the runner replaces with a
// seeded per-seat generator, so even this bot is reproducible.
// Useful as a fuzzer and as the "floor" every real bot should beat.

export const name = 'random';

let hold = 0, move = 0, turn = 0;

export function reset() { hold = 0; move = 0; turn = 0; }

export function act(view) {
  if (hold-- <= 0) {
    hold = 5 + Math.floor(Math.random() * 30);
    move = Math.floor(Math.random() * 3) - 1;
    turn = Math.floor(Math.random() * 3) - 1;
  }
  return { move, turn, fire: Math.random() < 0.08 };
}
