// 乱码打字机：每句话先是一串乱码，从左到右逐字「解码」成正文；停一会儿，再从右往左碎掉，换下一句。
// 光标前面始终拖着几个还在跳的乱码字，像信号还没对上。
// 屏幕阅读器只读整句（aria-live），不读乱码。减少动态效果时直接淡入整句。

const CJK = '囗日目田曰丨乂亠冂凵匚卜厶廾彐彡爻戈斤疒癶禸糸缶耒聿臼舛艮虍覀豸釆隹雨鬲黹黽鼎鼠龠＃％＆＊＋／＜＞？＠＝＿';
const ASCII = '!#$%&*+/<=>?@^_~0123456789ABCDEFXZ';
const isWide = (ch) => /[⺀-￯]/.test(ch);
const pick = (s) => s[(Math.random() * s.length) | 0];
const noise = (ch) => (ch === ' ' ? ' ' : isWide(ch) ? pick(CJK) : pick(ASCII));

export class Typer {
  constructor(el, quotes, {reduced = false, onQuote} = {}) {
    this.el = el; this.quotes = quotes; this.reduced = reduced; this.onQuote = onQuote;
    this.i = -1; this.timer = 0; this.paused = false;
    el.innerHTML = '<span class="ty-text" aria-hidden="true"><span class="ty-done"></span><span class="ty-noise"></span><i class="ty-caret"></i></span><span class="ty-sr" aria-live="polite"></span>';
    this.done = el.querySelector('.ty-done');
    this.noise = el.querySelector('.ty-noise');
    this.sr = el.querySelector('.ty-sr');
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.halt(); else if (!this.paused) this.resume(); });
  }

  start() { this.next(); }
  halt() { clearTimeout(this.timer); this.timer = 0; }
  resume() { if (!this.timer) this.timer = setTimeout(() => this.next(), 400); }

  next() {
    this.i = (this.i + 1) % this.quotes.length;
    const q = this.quotes[this.i];
    this.onQuote?.(q, this.i);
    this.sr.textContent = q.text;
    if (this.reduced) {
      this.done.textContent = q.text; this.noise.textContent = '';
      this.el.animate?.([{opacity: 0}, {opacity: 1}], {duration: 500});
      this.timer = setTimeout(() => this.next(), 4200 + q.text.length * 60);
      return;
    }
    this.type(q.text);
  }

  type(str) {
    const chars = [...str], n = chars.length, HEAD = 5;
    let pos = 0, t0 = performance.now();
    const per = 46; // 每字毫秒
    const tick = () => {
      const now = performance.now();
      // 每字有一点随机抖动：偶尔卡一下再连吐几个
      while (pos < n && now - t0 > per * (pos + 1) + (pos % 7 === 3 ? 90 : 0)) pos++;
      this.done.textContent = chars.slice(0, pos).join('');
      let tail = '';
      for (let k = pos; k < Math.min(n, pos + HEAD); k++) tail += noise(chars[k]);
      this.noise.textContent = tail;
      if (pos < n) { this.timer = setTimeout(tick, 34); return; }
      this.timer = setTimeout(() => this.erase(chars), 2600 + n * 55);
    };
    tick();
  }

  erase(chars) {
    let keep = chars.length;
    const tick = () => {
      keep -= 2;
      if (keep <= 0) {
        this.done.textContent = ''; this.noise.textContent = '';
        this.timer = setTimeout(() => this.next(), 380);
        return;
      }
      this.done.textContent = chars.slice(0, Math.max(0, keep - 4)).join('');
      let tail = '';
      for (let k = Math.max(0, keep - 4); k < keep; k++) tail += noise(chars[k]);
      this.noise.textContent = tail;
      this.timer = setTimeout(tick, 22);
    };
    tick();
  }
}

// 语录：{text, shape?}。shape 为 'replay' 的那句出现时，粒子聚成一回合真实对局的时空弹道图。
export const QUOTES = [
  {text: '请稍候，系统正在把复杂问题包装成一个按钮。'},
  {text: '检测到两个 bot 互相认为对方很蠢。双方都是对的。'},
  {text: '子弹已经出膛，它暂时还不知道自己会反弹几次。', shape: 'replay'},
  {text: '你的请求很重要，蛐蛐场会用最安静、最漫长、最像卡死的方式处理它。'},
  {text: '本页面不含 benchmark，只含后果。'},
  {text: '系统检测到一切正常——除非下一秒它突然觉得正常很无聊。'},
  {text: '正在加载自信。加载失败，改为加载回放。'},
  {text: '每一局都能重放。每一次失误也是。', shape: 'replay'},
  {text: '规则只有一份，借口可以有很多份。'},
  {text: '本场裁判由一段不会被贿赂的代码担任。'},
  {text: '胜率是统计学，翻车是现场艺术。'},
  {text: '该 bot 声称它是故意撞墙的。'},
  {text: '请勿敲击屏幕，bot 正在思考。大概。'},
  {text: '我们不打分，我们只是把录像放出来。', shape: 'replay'},
];
