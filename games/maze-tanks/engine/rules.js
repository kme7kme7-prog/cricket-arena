// All gameplay constants. Units: distance in "world units" (one maze cell is
// CELL units wide), time in ticks (TPS ticks per second), angles in heading
// units (4096 per full turn, see detmath.js).
//
// Bump RULES_VERSION whenever anything here or in the simulation changes
// behaviour: replays record it and refuse to replay under a different version.

export const RULES_VERSION = 'maze-tanks-1.1.0';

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
  extraWallRemoval: 0.30,    // fraction of remaining inner walls knocked out after the spanning pass

  // --- tank ---
  tankLength: 28,            // hitbox along the barrel direction
  tankWidth: 22,             // hitbox across
  barrelLength: 18,          // distance from tank centre to muzzle
  tankSpeed: 2.7,            // units / tick forward  (= 2.25 cells/s)
  tankReverseSpeed: 1.9,     // units / tick backward
  tankTurn: 52,              // heading units / tick  (~229 deg/s)

  // --- normal gun ---
  bulletSpeed: 4.6,
  bulletRadius: 3.2,
  bulletLife: 500,           // ticks (10 s)
  bulletBounces: 6,          // wall bounces a normal bullet survives; the next wall contact absorbs it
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
  gatlingLife: 110,
  gatlingSpread: 48,         // +/- heading units of random jitter

  laserLength: 720,          // total ray length (12 cells)
  laserRadius: 1.5,
  laserShowTicks: 20,        // purely visual afterglow

  fragSpeed: 4.0,
  fragRadius: 5,
  fragLife: 200,             // shell auto-detonates when this runs out
  fragArmTicks: 10,          // shell must be this old before a 2nd fire press detonates it
  fragPieces: 24,
  fragPieceRadius: 1.6,
  fragPieceSpeedMin: 4.0,
  fragPieceSpeedMax: 7.0,
  fragPieceLife: 40,

  missileSpeed: 4.2,
  missileRadius: 4,
  missileLife: 600,
  missileStraightTicks: 25,  // flies straight before homing starts
  missileOwnerSafeTicks: 150,// will not choose its owner as target before this age
  missileTurn: 64,           // heading units / tick

  mineCharges: 3,
  mineRadius: 10,
  mineArmTicks: 75,
  mineLife: 1500,

  // --- round / match ---
  roundMaxTicks: 3000,       // 60 s; then the round is a draw
  postRoundTicks: 150,       // 3 s of play after the last-man-standing moment
  drawTailTicks: 60,         // when nobody is left alive, the round still runs this long (1.2 s) before ending as a draw
  defaultRounds: 7,
  maxBouncesPerTick: 8,      // safety cap for projectile collision iterations
});

/** Action bitmask bits (also the replay encoding). */
export const ACT = Object.freeze({ FWD: 1, BACK: 2, LEFT: 4, RIGHT: 8, FIRE: 16 });
