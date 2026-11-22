// As in the classic observer, the log stops at the current turn. Record each
// seat's historical visibility so switching perspectives also switches logs.
(function () {
  'use strict';
  const sides = ['蓝方', '红方'];
  function eventsFor(match) {
    const events = [];
    for (let frame = 1; frame < match.frames.length; frame++) {
      const before = match.frames[frame - 1].cells;
      const after = match.frames[frame].cells;
      const changes = new Map();
      for (let i = 0; i < after.length; i++) {
        const was = before[i], now = after[i], owner = now.owner;
        if (owner < 0) continue;
        const generalTaken = was.terrain === 'general' && owner !== was.owner;
        if (generalTaken || (now.terrain === 'city' && owner !== was.owner)) {
          const text = sides[owner] + (generalTaken ? '攻下对方主城' : '占领城市');
          events.push({frame, cell:i, text, seen:now.visible.map((v, seat) => v && was.visible[seat])});
        } else if (match.rules !== 'standard' && was.owner === owner && was.supplied !== now.supplied) {
          const key = owner + '/' + now.supplied;
          const group = changes.get(key) || {cell:i, count:0, owner, supplied:now.supplied};
          if (now.terrain === 'city') group.cell = i;
          group.count++;
          changes.set(key, group);
        }
      }
      for (const {owner, supplied, cell, count} of changes.values()) {
        const text = sides[owner] + ' ' + count + ' 格' + (supplied ? '恢复补给' : '失去补给');
        events.push({frame, cell, text, seen:[owner === 0, owner === 1]});
      }
    }
    return events;
  }
  function recent(events, frame, view, limit = 8) {
    let low = 0, high = events.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (events[middle].frame <= frame) low = middle + 1;
      else high = middle;
    }
    const result = [];
    for (let i = low - 1; i >= 0 && result.length < limit; i--) {
      if (view < 0 || events[i].seen[view]) result.push(events[i]);
    }
    return result;
  }
  window.CricketReport = {eventsFor, recent};
})();
