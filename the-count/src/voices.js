// The voice. It has one file for each language, with every number and every line one after another.
// Made by tools/voices.py.
export const VOICES = [
  {id: 'child', es: 'Un niño', en: 'A child', note: 'A small voice, close to a real child. Patient.'},
];
export const FIRST = 'child';
export const LINES = ['ready', 'where', 'nothere', 'heard', 'gone', 'seen', 'again', 'laugh', 'laugh2', 'hum'];

export class Voice {
  constructor(audio) { this.au = audio; this.cache = {}; this.now = null; }
  async load(id, lang) {
    const k = `${id}-${lang}`;
    this.want = k;
    this.cache[k] ??= Promise.all([this.au.fetch(`assets/voice/${k}.mp3`), fetch(`assets/voice/${k}.json`).then(r => r.json())]);
    try {
      const [buffer, parts] = await this.cache[k];
      if (this.want === k) Object.assign(this, {buffer, parts, id, lang});
    } catch (e) { delete this.cache[k]; throw e; }
  }
  /** what: a number, or one of LINES. Gives back how long it lasts. */
  say(what, at, o = {}) {
    const p = this.parts[what];
    if (!p) throw Error(`the voice ${this.id} has no ${what}`);
    if (this.au.calm && o.scary) return 0;
    this.now = this.au.play(this.buffer, {at, near: 4.5, roll: 1, echo: .55, ...o, from: p[0], long: p[1]});
    this.now.until = this.au.c.currentTime + p[1];
    return p[1];
  }
  hush(t = .05) { this.now?.stop(t); this.now = null; }
}
