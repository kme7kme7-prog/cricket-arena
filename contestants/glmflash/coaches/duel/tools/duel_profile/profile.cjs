'use strict';

const fs = require('node:fs');
const {createHmac} = require('node:crypto');

const SCHEMA = 'cricket-arena/duel-runtime/1';
const ID = 'cricket-arena/duel-rc1';
const GENERATOR = 'cricket-arena/topology-rc1';
const ALGORITHM = 'hmac-sha256-pair-entrant-v1/mulberry32';
const CAPS = [600, 1200, 1800, 2400];

function profile(standard, supply) {
  if (![standard, supply].every(value => CAPS.includes(value))) {
    throw new Error('both phase caps must be one of ' + CAPS.join(', '));
  }
  return {schema: SCHEMA, id: ID, map_generator: GENERATOR, caps: {standard, supply}, rng: ALGORITHM};
}

function readProfile(file) {
  const bytes = fs.readFileSync(file);
  const value = JSON.parse(bytes);
  const clean = profile(value.caps?.standard, value.caps?.supply);
  if (value.schema !== clean.schema || value.id !== clean.id ||
      value.map_generator !== clean.map_generator || value.rng !== clean.rng) {
    throw new Error('unsupported duel runtime profile');
  }
  return {bytes, value: clean};
}

function keyFrom(file) {
  const text = fs.readFileSync(file, 'ascii').trim();
  if (!/^[a-f0-9]{64}$/i.test(text)) throw new Error('RNG key must have 32 bytes in hex; use keygen');
  return Buffer.from(text, 'hex');
}

function rngSeeds(key, mode, pair) {
  // Same entrants get the same random stream when seats exchange. Map
  // identity, seed, dimensions and grid data never enter this derivation.
  return [0, 1].map(entrant => createHmac('sha256', key)
    .update(JSON.stringify([ID, ALGORITHM, mode, pair, entrant])).digest().readUInt32LE(0));
}

module.exports = {profile, readProfile, keyFrom, rngSeeds, ID, ALGORITHM};
