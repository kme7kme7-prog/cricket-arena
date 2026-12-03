'use strict';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (isPlainObject(a) || isPlainObject(b)) {
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    const ak = Object.keys(a);
    const bk = Object.keys(b);
    if (ak.length !== bk.length) return false;
    for (const key of ak) {
      if (!Object.prototype.hasOwnProperty.call(b, key) || !deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = cloneJson(child);
    return out;
  }
  return value;
}

function frameCells(frame) {
  return frame && Array.isArray(frame.cells) ? frame.cells : null;
}


class DeltaFrameEncoder {
  constructor(firstFrame) {
    if (!firstFrame || !Array.isArray(firstFrame.cells)) throw new Error('delta-v1 first frame has no cells');
    this.frameBase = cloneJson(firstFrame);
    this.frameDeltas = [];
    this.previous = firstFrame;
    this.count = 1;
    this.cellCount = firstFrame.cells.length;
  }

  push(frame) {
    if (!frame || !Array.isArray(frame.cells) || frame.cells.length !== this.cellCount) throw new Error('delta-v1 frame cell count changed');
    const changes = [];
    for (let cellIndex = 0; cellIndex < frame.cells.length; cellIndex++) {
      if (!deepEqual(frame.cells[cellIndex], this.previous.cells[cellIndex])) {
        changes.push([cellIndex, cloneJson(frame.cells[cellIndex])]);
      }
    }
    const delta = {turn: frame.turn, changes};
    const fields = {};
    let fieldCount = 0;
    for (const key of Object.keys(frame)) {
      if (key === 'turn' || key === 'cells') continue;
      if (!deepEqual(frame[key], this.previous[key])) {
        fields[key] = cloneJson(frame[key]);
        fieldCount++;
      }
    }
    if (fieldCount) delta.fields = fields;
    this.frameDeltas.push(delta);
    this.previous = frame;
    this.count++;
  }

  finish() {
    return {
      frameEncoding: 'delta-v1',
      frameBase: this.frameBase,
      frameDeltas: this.frameDeltas,
      frameCount: this.count,
    };
  }
}

function encodeDeltaFrames(frames) {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error('delta-v1 requires at least one frame');
  const firstCells = frameCells(frames[0]);
  if (!firstCells) throw new Error('delta-v1 first frame has no cells');
  const frameBase = cloneJson(frames[0]);
  const frameDeltas = [];
  let previous = frames[0];

  for (let i = 1; i < frames.length; i++) {
    const frame = frames[i];
    const cells = frameCells(frame);
    if (!cells || cells.length !== firstCells.length) throw new Error('delta-v1 frame cell count changed');
    const changes = [];
    for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
      if (!deepEqual(cells[cellIndex], previous.cells[cellIndex])) {
        changes.push([cellIndex, cloneJson(cells[cellIndex])]);
      }
    }
    const delta = {turn: frame.turn, changes};
    const fields = {};
    let fieldCount = 0;
    for (const key of Object.keys(frame)) {
      if (key === 'turn' || key === 'cells') continue;
      if (!deepEqual(frame[key], previous[key])) {
        fields[key] = cloneJson(frame[key]);
        fieldCount++;
      }
    }
    if (fieldCount) delta.fields = fields;
    frameDeltas.push(delta);
    previous = frame;
  }

  return {
    frameEncoding: 'delta-v1',
    frameBase,
    frameDeltas,
    frameCount: frames.length,
  };
}

function expandDeltaFrames(frameBase, frameDeltas) {
  if (!frameBase || !Array.isArray(frameBase.cells)) return [];
  if (!Array.isArray(frameDeltas)) return [];
  const frames = [cloneJson(frameBase)];
  let previous = frames[0];
  for (const delta of frameDeltas) {
    if (!delta || !Array.isArray(delta.changes)) return [];
    const next = {...previous, ...cloneJson(delta.fields || {}), turn: delta.turn, cells: previous.cells.slice()};
    for (const change of delta.changes) {
      if (!Array.isArray(change) || change.length !== 2) return [];
      const index = change[0];
      if (!Number.isInteger(index) || index < 0 || index >= next.cells.length) return [];
      next.cells[index] = cloneJson(change[1]);
    }
    frames.push(next);
    previous = next;
  }
  return frames;
}

function hasDeltaFrames(match) {
  return Boolean(match && match.frameEncoding === 'delta-v1' && match.frameBase && Array.isArray(match.frameDeltas));
}

module.exports = {
  deepEqual,
  cloneJson,
  DeltaFrameEncoder,
  encodeDeltaFrames,
  expandDeltaFrames,
  hasDeltaFrames,
};
