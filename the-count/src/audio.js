// Everything heard. Each sound has a place, heard through both ears; walls and doors in between muffle it, and every room has its own echo.
import {SOUNDS} from './sounds.js';

// how much gets from one place to another: [highest pitch, loudness], with the way open and shut
const THROUGH = {
  'hall yard': d => d.yard ? [9000, 1] : [4200, .72],         // slats, no glass
  'hall room': d => d.room ? [6500, .9] : [900, .4],
  'room yard': d => d.room ? [1900, .60] : [900, .42],
  'hall store': d => d.store ? [4200, .85] : [750, .5],
  'room store': d => [800, .5],
  'store yard': d => [900, .4],
  'hall north': d => d.north ? [5200, .9] : [800, .45],
  'north room': d => d.north ? [1500, .55] : [600, .35],
  'north yard': d => [900, .4],
};

export class Audio {
  constructor() { this.buffers = {}; this.live = new Set(); this.loops = {}; this.calm = false; this.place = 'hall'; this.open = {}; this.zone = () => 'hall'; this.ear = {x: 0, y: 1.6, z: 0}; }

  async load(progress = () => {}) {
    const c = this.c = new (window.AudioContext || window.webkitAudioContext)({latencyHint: 'interactive'});
    const names = Object.keys(SOUNDS);
    let n = 0;
    await Promise.all(names.map(async k => { this.buffers[k] = await this.fetch(`assets/snd/${k}.mp3`); progress(++n / names.length); }));
    const gain = (v, to) => { const g = c.createGain(); g.gain.value = v; g.connect(to); return g; };
    const limit = this.out = c.createDynamicsCompressor();
    limit.threshold.value = -8; limit.ratio.value = 12; limit.attack.value = .003; limit.release.value = .2;
    limit.connect(c.destination);
    this.master = gain(.9, limit);
    // the wood of the wardrobe, between the ears and everything else
    this.wood = c.createBiquadFilter();
    this.wood.type = 'lowpass'; this.wood.frequency.value = 20000; this.wood.connect(this.master);
    this.dry = gain(1, this.wood);
    this.close = gain(1, this.master);       // the player's own body: never muffled
    this.ambient = gain(1, this.wood);       // wind and wood, which hold their breath when it does
    this.echo = {};
    this.wet = c.createGain();
    for (const [k, d, tone, v] of [['hall', 2.7, 2900, .85], ['room', 1.2, 3000, .5], ['yard', 1.7, 1700, .35]]) {
      const r = c.createConvolver(); r.buffer = this.impulse(d, tone);
      const g = c.createGain(); g.gain.value = 0;
      this.wet.connect(g); g.connect(r); r.connect(gain(v, this.wood));
      this.echo[k] = g;
    }
    this.enter('hall');
  }
  async fetch(url) { const r = await fetch(url); if (!r.ok) throw Error(`missing ${url}`); return this.c.decodeAudioData(await r.arrayBuffer()); }
  impulse(d, tone) {
    const c = this.c, n = Math.floor(c.sampleRate * d), b = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const x = b.getChannelData(ch);
      let y = 0;
      for (let i = 0; i < n; i++) { const t = i / n, k = Math.exp(-2 * Math.PI * tone * (1 - .75 * t) / c.sampleRate); y = y * k + (1 - k) * (Math.random() * 2 - 1); x[i] = y * Math.pow(10, -3 * t) * Math.min(1, t / .01); }
      for (let e = 0; e < 8; e++) x[Math.floor(c.sampleRate * (.008 + .05 * Math.random()))] += (Math.random() < .5 ? -1 : 1) * .3 / (1 + e * .5);
    }
    return b;
  }
  ramp(p, v, t = .1) { p.setTargetAtTime(v, this.c.currentTime, t); }
  enter(zone) { this.place = zone; const e = this.echo[zone] ? zone : 'hall'; for (const k in this.echo) this.ramp(this.echo[k].gain, k === e ? 1 : 0, .3); }
  volume(v) { if (this.master) this.ramp(this.master.gain, v, .05); }
  inside(on) { this.ramp(this.wood.frequency, on ? 3600 : 20000, .18); }
  hush(v, t = 1.2) { this.ramp(this.ambient.gain, v, t / 3); }

  listen(p, f, u) {
    const l = this.c.listener, t = this.c.currentTime;
    this.ear = p;
    if (!l.positionX) { l.setPosition(p.x, p.y, p.z); l.setOrientation(f.x, f.y, f.z, u.x, u.y, u.z); return; }
    for (const [a, v] of [['positionX', p.x], ['positionY', p.y], ['positionZ', p.z], ['forwardX', f.x], ['forwardY', f.y], ['forwardZ', f.z], ['upX', u.x], ['upY', u.y], ['upZ', u.z]]) l[a].setTargetAtTime(v, t, .012);
  }
  through(p) {
    const a = this.zone(this.ear.x, this.ear.z), b = this.zone(p.x, p.z);
    return a === b ? [20000, 1] : (THROUGH[[a, b].sort().join(' ')] || (() => [900, .4]))(this.open);
  }

  /** o: at (where), vol, rate, delay, near (metres at which it is at full loudness), echo, own (the player's body), bed (ambience), from and long (part of the sound), low (cut above) */
  play(name, o = {}) {
    const c = this.c, buffer = typeof name === 'string' ? this.buffers[name] : name;
    const silent = {stop() {}, set() {}, move() {}, silent: true};
    if (!buffer) throw Error(`no sound ${name}`);
    const scary = typeof name === 'string' && SOUNDS[name].scary;
    if (this.calm && scary) return silent;
    const s = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter(), loop = typeof name === 'string' && SOUNDS[name].loop;
    s.buffer = buffer;
    s.playbackRate.value = o.rate ?? (loop || typeof name !== 'string' ? 1 : .95 + Math.random() * .1);
    f.type = 'lowpass'; f.frequency.value = o.low || 20000;
    const v = o.vol ?? 1;
    g.gain.value = loop ? 0 : v;
    s.connect(f); f.connect(g);
    const h = {name, s, g, f, o, at: o.at && {x: o.at.x, y: o.at.y, z: o.at.z}};
    if (o.at) {
      const p = h.p = c.createPanner();
      p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = o.near ?? 1.3; p.rolloffFactor = o.roll ?? 1.2;
      const w = h.w = c.createGain(), e = h.e = c.createGain();
      g.connect(p); p.connect(w); w.connect(this.dry);
      g.connect(e); e.connect(this.wet);
      this.put(h, true);
    } else g.connect(o.own ? this.close : o.bed ? this.ambient : this.dry);
    if (loop) { s.loop = true; s.loopStart = .27; s.loopEnd = .27 + SOUNDS[name].loop; s.start(c.currentTime, s.loopStart + Math.random() * 2); this.ramp(g.gain, v, .5); }
    else s.start(c.currentTime + (o.delay || 0), o.from || 0, o.long || undefined);
    this.live.add(h);
    s.onended = () => this.live.delete(h);
    h.stop = (t = .08) => { try { g.gain.cancelScheduledValues(c.currentTime); this.ramp(g.gain, 0, t / 3 + .004); s.stop(c.currentTime + t + .06); } catch {} };
    h.set = (v, t = .2) => this.ramp(g.gain, v, t);
    h.move = p => { Object.assign(h.at, {x: p.x, y: p.y, z: p.z}); this.put(h); };
    return h;
  }
  put(h, now) {
    const p = h.p, q = h.at, [lp, k] = this.through(q), d = Math.hypot(q.x - this.ear.x, q.z - this.ear.z);
    const S = (a, v) => { if (now) a.value = v; else this.ramp(a, v, .06); };
    if (p.positionX) { S(p.positionX, q.x); S(p.positionY, q.y); S(p.positionZ, q.z); } else p.setPosition(q.x, q.y, q.z);
    S(h.f.frequency, Math.min(h.o.low || 20000, lp));
    S(h.w.gain, k);
    const n = h.o.near ?? 1.3;
    S(h.e.gain, (h.o.echo ?? .4) * k * n / (n + d * .7));
  }
  /** sounds that go on while the player or the sound moves */
  update() { for (const h of this.live) if (h.at) this.put(h); }
  loop(id, name, vol, o = {}) { const l = this.loops[id]; if (l) { l.set(vol, o.over ?? .4); return l; } return this.loops[id] = this.play(name, {...o, vol}); }
  silence(t = .05) { for (const h of [...this.live]) h.stop(t); this.loops = {}; }
}
