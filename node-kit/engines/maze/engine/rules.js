// All gameplay constants. Units: distance in "world units" (one maze cell is
// CELL units wide), time in ticks (TPS ticks per second), angles in heading
// units (4096 per full turn, see detmath.js).
//
// Bump RULES_VERSION whenever anything here or in the simulation changes
// behaviour: replays record it and refuse to replay under a different version.

export const RULES_VERSION = 'maze-tanks-1.3.0';

export const RULES = Object.freeze({
  tps: 50,
  ang: 4096,

  // --- maze ---
  cell: 60,
  wallThickness: 6,
  // maze size ranges (inclusive), by player count
  mazeSize: Object.freeze({
    2: Object.freeze({ minCols: 7, maxCols: 10, minRows: 6, maxRows: 8 }),
    3: Object.freeze({ minCols: 7, maxCols: 10, minRows: 6, maxRows: 8 }),
    4: Object.freeze({ minCols: 7, maxCols: 10, minRows: 7, maxRows: 10 }), // square for 4p
  }),
  extraWallRemoval: 0.38,    // fraction of remaining inner walls knocked out after the spanning pass

  // --- tank ---
  tankLength: 26,            // hitbox along the barrel direction
  tankWidth: 20,             // hitbox across
  barrelLength: 17,          // distance from tank centre to muzzle
  tankSpeed: 2.7,            // units / tick forward  (= 2.25 cells/s)
  tankReverseSpeed: 2.2,     // units / tick backward
  tankTurn: 64,              // heading units / tick  (exact divisor of 4096 -> 64 crisp angles, ~281 deg/s)

  // --- normal gun ---
  bulletSpeed: 4.6,
  bulletRadius: 3.2,
  bulletLife: 240,           // ticks (4.8 s, ~18.4 cells travel)
  bulletBounces: 5,          // wall bounces a normal bullet survives; the next wall contact absorbs it
  maxBullets: 5,             // live normal bullets per tank
  fireCooldown: 8,           // ticks between any two shots of the same tank

  // --- power-ups ---
  crateRadius: 12,
  crateFirstTick: 150,       // first spawn 3 s into the round
  crateInterval: 300,        // then every 6 s
  maxCratesPerPlayer: 2,
  weapons: Object.freeze(['gatling', 'laser', 'frag', 'missile', 'mine']),

  gatlingShots: 20,
  gatlingInterval: 3,
  gatlingSpeed: 5.8,
  gatlingRadius: 2,
  gatlingLife: 90,           // ticks (1.8 s, ~8.7 cells)
  gatlingBounces: 2,         // wall bounces survived; 3rd wall contact absorbs it
  gatlingSpread: 12,         // +/- heading units of deterministic fan sweep

  laserChargeTicks: 18,      // 0.36 s telegraph lock-on before firing (beam preview visible to all)
  laserLength: 480,          // total ray length (8 cells)
  laserBounces: 4,           // max wall reflections along the beam
  laserRadius: 1.5,
  laserShowTicks: 20,        // purely visual afterglow

  fragSpeed: 4.0,
  fragRadius: 5,
  fragLife: 200,             // shell auto-detonates when this runs out
  fragBounces: 3,            // mother shell wall bounce cap
  fragArmTicks: 10,          // shell must be this old before a 2nd fire press detonates it
  fragPieces: 16,
  fragPieceRadius: 1.6,
  fragPieceSpeedMin: 4.0,
  fragPieceSpeedMax: 7.0,
  fragPieceLife: 40,
  fragPieceBounces: 1,       // shrapnel survives 1 wall bounce; 2nd wall contact absorbs it

  missileSpeed: 3.4,
  missileRadius: 4,
  missileLife: 200,          // ticks (4.0 s, ~11 cells travel)
  missileBounces: 0,         // crashes & destroys on 1st wall impact (can also be shot down by bullets)
  missileStraightTicks: 12,  // short straight launch segment before homing starts
  missileOwnerSafeTicks: 150,// legacy field kept for compatibility; homing never actively targets owner
  missileTurn: 56,           // heading units / tick (tight corners can shake it into a wall)

  mineCharges: 3,
  mineRadius: 12,
  mineArmTicks: 75,
  mineLife: 1500,

  // --- round / match ---
  roundMaxTicks: 2250,       // 45 s; alive survivor with most round kills wins (tie -> draw)
  postRoundTicks: 150,       // 3 s of play after the last-man-standing moment
  drawTailTicks: 60,         // when nobody is left alive, the round still runs this long (1.2 s) before ending as a draw
  defaultRounds: 7,
  maxBouncesPerTick: 8,      // safety cap for projectile collision iterations
});

/** Action bitmask bits (also the replay encoding). */
export const ACT = Object.freeze({ FWD: 1, BACK: 2, LEFT: 4, RIGHT: 8, FIRE: 16 });
