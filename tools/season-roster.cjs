'use strict';
// Shared loader for the verified season-1 contestant store.
//
// entries/season-1/roster.json is the only manifest.  This module resolves its
// relative paths, re-checks each source hash before handing the code to any
// runner, and centralizes the legacy-roster policy so the distributed scheduler
// and the game-specific roster adapters cannot drift apart.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const SEASON_DIR = path.join(ROOT, 'entries', 'season-1');
const ROSTER_FILE = path.join(SEASON_DIR, 'roster.json');
const MAX_SOURCE_BYTES = 256 * 1024;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function includeLegacyRoster() {
  return /^(1|true|yes)$/i.test(String(process.env.NODE_INCLUDE_LEGACY_ROSTER || '0'));
}

function manifest() {
  if (!fs.existsSync(ROSTER_FILE)) return null;
  try {
    const row = JSON.parse(fs.readFileSync(ROSTER_FILE, 'utf8'));
    return row && row.schema === 'cricket-arena/season-roster/1' && Array.isArray(row.entries) ? row : null;
  } catch {
    return null;
  }
}

function rowsForTrack(track) {
  const roster = manifest();
  if (!roster) return [];
  return roster.entries.filter((row) => row && row.track === track && row.active !== false);
}

// Return executable source rows.  A hash mismatch is treated exactly like the
// older roster loaders treat it: the file is not executed and not returned.
function sourcesForTrack(track) {
  const out = [];
  for (const row of rowsForTrack(track)) {
    if (!row || typeof row.relPath !== 'string' || !row.relPath) continue;
    const file = path.join(ROOT, ...row.relPath.split('/'));
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    if (!bytes.length || bytes.length > MAX_SOURCE_BYTES) continue;
    const digest = sha256(bytes);
    if (row.sha256 && row.sha256 !== digest) continue;
    out.push({
      id: row.id,
      name: row.name || row.id,
      track,
      file,
      code: bytes.toString('utf8'),
      kind: 'season-1',
      season: 'season-1',
      sha256: digest,
      bytes: bytes.length,
      sourceSha256: row.sourceSha256 || null,
      sourceZip: row.sourceZip || null,
    });
  }
  return out;
}

function idsForTrack(track) {
  return new Set(sourcesForTrack(track).map((row) => row.id));
}

function mergeUnique(primary, extra) {
  const out = [];
  const seen = new Set();
  for (const row of [...(primary || []), ...(extra || [])]) {
    if (!row || !row.id || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}

module.exports = {
  ROOT,
  SEASON_DIR,
  ROSTER_FILE,
  MAX_SOURCE_BYTES,
  includeLegacyRoster,
  manifest,
  rowsForTrack,
  sourcesForTrack,
  idsForTrack,
  mergeUnique,
};
