export const PRACTICE_BOTS = [
  {id:'practice-rookie',name:'新兵',desc:'慢反应陪练：每 3 拍行动，1.5 秒一次射击机会'},
  {id:'practice-patrol',name:'巡逻兵',desc:'中场巡逻：每 2 拍行动，1.2 秒一次射击机会'},
  {id:'practice-guard',name:'守卫',desc:'基础占位与单步躲弹，每秒一次射击机会'},
];

// Slot 1 can be replaced by a participant; slots 2–4 are the practice trio.
export const PRACTICE_DEFAULTS = ['practice-rookie','practice-rookie','practice-patrol','practice-guard'];
