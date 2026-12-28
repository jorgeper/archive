// What it does: counts at the pillar, comes in to look, passes the room the player hides in, searches another one, and goes back to count.
// It keeps to the rules. While it counts it does not move, and it never comes into the room somebody is hiding in.
const pick = a => a[Math.floor(Math.random() * a.length)];
const turnTo = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export const FIRST_COUNT = 50, NEXT_COUNT = 20;
const DOORWAY = {x: .45, z: -14.9}, AWAY = {x: 0, z: -32.6};

export class Seeker {
  constructor(game) {
    this.g = game;
    this.body = game.figure;
    this.state = 'off';      // off, count, away, search, still, chase
    this.where = '';         // said in developer mode
    this.body.onStep = (foot, hop) => this.step(foot, hop);
  }
  get pos() { return this.body.pos; }
  get distance() { const p = this.g.player.pos; return Math.hypot(p.x - this.pos.x, p.z - this.pos.z); }
  get mouth() { return {x: this.pos.x, y: this.state === 'count' ? 2.2 : 2.35, z: this.pos.z}; }

  /** counts down from a number; at: the number it has got to */
  start(from = FIRST_COUNT, at = from) { this.stop(); this.script = this.round(from, at); this.wait = 0; }
  stop() {
    this.script = null; this.path = null; this.state = 'off'; this.aware = 0; this.n = 0; this.told = false;
    this.show(false);
    Object.assign(this.body.want, {skip: 0, run: 0, count: 0, trail: 0, hold: 0, tilt: 0, stoop: .2});
    this.body.speed = 0;
  }
  show(on) { this.body.root.visible = on && !this.g.dev.calm; this.shown = on; this.g.world.stale = true; }
  say(what, o) { return this.g.voice.say(what, this.mouth, o); }

  /** the whole round, in order. It yields seconds to wait, or something to wait for. */
  *round(from, at = from) {
    const {g, body} = this, {pillar: [px, pz]} = g.world.plan.marks, w = body.want;
    for (;;) {
      // ---- the count
      this.state = 'count'; this.where = 'counting at the pillar';
      this.show(true);
      Object.assign(w, {skip: 0, run: 0, count: 1, trail: 0, hold: 0, tilt: 0, stoop: .35});
      body.place(px - 1.12, pz, Math.PI / 2);
      g.audio.hush(1, 4);
      for (this.n = at; this.n >= 1; ) {
        const long = this.say(this.n);
        g.counted(this.n, from);
        // once nobody is left running about it loses patience, and cheats as any child does: by tens, and then three, two, one
        const alone = g.hiddenFor > 1, leap = alone && this.n > 3;
        yield alone ? long + .25 : Math.max(long + .3, 2.2 + Math.random() * .25);
        this.n = leap ? (this.n > 10 ? Math.ceil(this.n / 10) * 10 - 10 : 3) : this.n - 1;
      }
      from = at = NEXT_COUNT;
      yield .6;
      yield this.say('ready') + .2;

      // ---- the part to be afraid of
      this.state = 'away'; this.where = 'coming in by the far end of the corridor';
      g.audio.hush(.10, 3);
      g.quiet();
      Object.assign(w, {count: 0, skip: 1, stoop: .15});
      yield .5;
      yield* this.go([[px - 1.6, pz - 3], [px + .5, -19.5], [px + 2.2, -23]], 3.4);
      this.show(false);
      yield .8;
      body.place(AWAY.x, AWAY.z, 0);
      g.swing('north', 1, .55, 'slow');
      yield 1.2;

      // ---- down the corridor
      this.state = 'search'; this.where = 'in the corridor, coming towards the classroom';
      this.show(true);
      Object.assign(w, {skip: 1, stoop: .2});
      yield* this.go([[0, -29], [.2, -25.2]], 2.8);
      w.skip = 0; w.tilt = .7;
      yield .8;
      yield this.say('where') + .8;
      // slowly now, one hand along the wall
      Object.assign(w, {trail: 1, side: -1, tilt: .2});
      body.pose.side = -1;
      yield* this.go([[.62, -22.5], [.62, -17.2]], 1.35, true);
      w.trail = 0;

      // ---- outside the classroom
      this.where = 'standing at the classroom door: do not move';
      yield* this.go([[DOORWAY.x, DOORWAY.z]], .95);
      yield* this.lookIn(3.6);
      this.where = 'going past';
      Object.assign(w, {skip: 1, hold: 0, tilt: 0});
      yield* this.go([[.2, -12.5], [.3, -6.2], [.9, -4.7]], 2.8);
      g.wentBy();

      // ---- the other room. This is the player's moment
      w.skip = 0;
      g.swing('store', 1, .8, 'open');
      yield 1.5;
      yield* this.go([[1.75, -4.6], [3.4, -4.6]], 1.0);
      this.where = 'searching another room: go now';
      this.state = 'busy';
      yield* this.rummage(24);
      this.state = 'search'; this.where = 'coming back up the corridor';
      yield* this.go([[1.75, -4.6], [.5, -5]], 1.0);
      g.swing('store', 0, 1, 'shut');
      yield 1.2;
      yield this.say('gone') + .8;
      w.skip = 1;
      yield* this.go([[.2, -13], [.1, -29], [AWAY.x, AWAY.z]], 2.2);
      this.show(false);
      g.swing('north', 0, .9, 'shut');
      this.state = 'away'; this.where = 'on its way back to the pillar';
      yield 5;
      g.swing('yard', 0, 1, null);
    }
  }
  *lookIn(seconds) {
    const {g, body} = this, w = body.want;
    body.hand.set(1.60, 1.78, -14.40);
    Object.assign(w, {hold: 1, side: 1, tilt: .8, stoop: .5});
    body.pose.side = 1;
    yield* this.face(Math.PI / 2, 1.1);
    g.audio.play('fingers', {at: {x: 1.6, y: 1.8, z: -14.4}, vol: .55, near: 1.6});
    yield seconds * .45;
    g.audio.play('breathin', {at: this.mouth, vol: .5, near: 1.8});
    yield seconds * .55;
    yield this.say('nothere', {vol: .75}) + .9;
    w.hold = 0;
    yield .5;
  }
  *rummage(seconds) {
    const g = this.g, end = g.clock + seconds, noises = ['knock0', 'knock1', 'lidshut', 'board0', 'board1', 'drag0', 'drag1', 'lidopen'];
    let k = 0;
    while (g.clock < end) {
      const at = {x: 2.4 + Math.random() * 3, y: .8, z: -6.8 + Math.random() * 3.8};
      if (k === 2) yield this.say('hum', {vol: .8}) * .6;
      else if (k === 6) yield this.say(pick(['laugh', 'laugh2'])) + .6;
      else g.audio.play(pick(noises), {at, vol: .9, near: 1.8});
      k++;
      yield 1.1 + Math.random() * 1.6;
    }
  }
  *face(yaw, seconds) { this.turning = yaw; yield seconds; }
  *go(points, speed, fingers = false) {
    this.path = points.map(p => Array.isArray(p) ? {x: p[0], z: p[1]} : p); this.speed = speed; this.fingers = fingers;
    while (this.path) yield 0;
    this.fingers = false;
  }

  // ---- being noticed
  /** Somebody has been seen, or heard. Nothing happens for a moment, which is the worst part. */
  *spot(delay) {
    const {g, body} = this;
    this.state = 'still'; this.where = 'it has noticed you: run to the pillar, or hide';
    this.path = null; body.speed = 0;
    g.voice.hush(.15);
    g.audio.hush(.05, .3);
    Object.assign(body.want, {skip: 0, trail: 0, hold: 0, tilt: .9});
    this.turning = null;
    this.stare = true;
    yield delay;
    yield this.say('seen') * .7;
    this.stare = false;
    Object.assign(body.want, {run: 1, tilt: .1, stoop: .3});
    this.state = 'chase'; this.where = 'chasing you: get to the pillar';
    let lost = 0;
    for (;;) {
      if (g.hidden || g.hiding) {        // it knows which room, and does not go in
        lost++;
        this.where = 'at the classroom door: it will not come in';
        yield* this.go(this.route(DOORWAY), 2.6);
        Object.assign(body.want, {run: 0});
        this.state = 'search'; this.aware = 0;
        yield* this.lookIn(6);
        yield this.say('heard', {vol: .8}) + 1;
        break;
      }
      const p = g.player.pos;
      this.path = this.route(p); this.speed = 4.3 - .35 * Math.min(2, g.mercy);
      if (this.distance < 1.0) {
        if (g.dev.god) { g.spared(); break; }
        g.caught();
        return;
      }
      yield .12;
    }
    // back to the beginning: it counts again
    Object.assign(body.want, {run: 0, skip: 1, tilt: 0});
    this.state = 'search'; this.aware = 0;
    yield* this.go(this.route(AWAY), 2.2);
    this.show(false);
    g.swing('north', 0, .9, 'shut'); g.swing('store', 0, 1, null); g.swing('yard', 0, 1, null);
    this.state = 'away';
    yield 4;
    yield* this.round(NEXT_COUNT);
  }
  noticed(delay = 1.0) {
    if (this.state !== 'search' && this.state !== 'busy') return;
    if (this.state === 'busy' || this.g.world.zone(this.pos.x, this.pos.z) === 'store') { this.g.swing('store', 1, 3, null); }
    this.script = this.spot(delay + .5 * this.g.mercy);
    this.wait = 0;
  }
  look(dt) {
    const {g} = this, p = g.player.pos;
    if (this.state !== 'search' && this.state !== 'busy') { this.aware = 0; return; }
    if (g.hidden || g.mode !== 'play') { this.aware = Math.max(0, this.aware - dt); return; }
    const d = this.distance, a = Math.abs(turnTo(this.body.yaw, Math.atan2(p.x - this.pos.x, p.z - this.pos.z)));
    const range = (g.player.running ? 13 : g.player.moving ? 9 : 6.5) * (a > 1.75 ? .4 : 1);
    let k = d < range && g.world.sees(this.pos.x, this.pos.z, p.x, p.z) ? 1.6 + 2 * (1 - d / range) : -.5;
    if (g.player.running && d < 11 && g.world.zone(p.x, p.z) !== 'yard') k = Math.max(k, .55);
    this.aware = Math.max(0, this.aware + k * dt);
    if (this.aware >= 1) this.noticed(.8);
  }

  /** by way of the doors: everything opens on to the corridor */
  route(to) {
    const w = this.g.world, a = w.zone(this.pos.x, this.pos.z), b = w.zone(to.x, to.z), out = [];
    const gate = {
      yard: [[-1.1, -9], [-2.7, -9]], room: [[1.1, -14.9], [2.5, -14.9]], store: [[1.0, -4.6], [2.5, -4.6]], north: [[0, -29.3], [0, -31]]};
    // through a door in two points; the first is left out by whoever is already past it
    const through = ([p, q]) => { const d = Math.hypot(this.pos.x - q[0], this.pos.z - q[1]), whole = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d > whole - .15) out.push(p); out.push(q); };
    if (a !== b) {
      if (gate[a]) through([...gate[a]].reverse());
      if (gate[b]) through(gate[b]);
    }
    return [...out.map(([x, z]) => ({x, z})), {x: to.x, z: to.z}];
  }

  update(dt) {
    const {body, g} = this;
    if (this.script) {
      this.wait -= dt;
      // the script goes on when its time is up, and at once while it waits for its feet
      let guard = 0;
      while (this.script && this.wait <= 0 && guard++ < 8) {
        const s = this.script, r = s.next();
        if (s !== this.script) continue;
        if (r.done) { this.script = null; break; }
        this.wait = Math.max(this.wait, 0) + r.value;
        if (r.value === 0) break;
      }
    }
    this.look(dt);
    this.walk(dt);
    if (this.stare) this.turning = Math.atan2(g.player.pos.x - this.pos.x, g.player.pos.z - this.pos.z);
    if (this.turning != null) { const e = turnTo(body.yaw, this.turning); body.yaw += e * Math.min(1, dt * 3); if (Math.abs(e) < .02 && !this.stare) this.turning = null; }
    body.update(dt);
    if (g.voice.now?.move && this.state !== 'count' && this.shown) g.voice.now.move(this.mouth);
  }
  walk(dt) {
    const b = this.body;
    if (!this.path) { b.speed = 0; return; }
    const n = this.path[0];
    if (!n) { this.path = null; b.speed = 0; return; }
    const dx = n.x - b.pos.x, dz = n.z - b.pos.z, d = Math.hypot(dx, dz);
    if (d < .12) { this.path.shift(); if (!this.path.length) { this.path = null; b.speed = 0; } return; }
    this.turning = null;
    const e = turnTo(b.yaw, Math.atan2(dx, dz)), v = this.speed * Math.max(.3, 1 - Math.abs(e) * .5);
    b.yaw += e * Math.min(1, dt * (this.speed > 3 ? 11 : 6));
    b.speed = v;
    const m = Math.min(d, v * dt);
    b.pos.x += dx / d * m; b.pos.z += dz / d * m;
    if (this.state === 'chase') this.g.world.collide(b.pos, .28);
    b.pos.y = this.g.world.floor(b.pos.x, b.pos.z);
    // its feet and its fingers are heard whether or not it is drawn
    if (!b.root.visible) { b.phase += v * dt / 1.2 * Math.PI; const h = Math.floor(b.phase / Math.PI); if (h !== this.lastHalf) { this.lastHalf = h; this.step(h & 1, false); if (b.want.skip) this.g.audio.play('foot' + Math.floor(Math.random() * 6), {at: b.pos, vol: .5, near: 2, delay: .22, echo: .5}); } }
    if (this.fingers && (this.tap = (this.tap || 0) - v * dt) <= 0) { this.tap = .16 + Math.random() * .1; this.g.audio.play('tap' + Math.floor(Math.random() * 4), {at: {x: 1.55, y: 1.35, z: b.pos.z}, vol: .34, near: 1.6}); }
  }
  step(foot, hop) {
    const run = this.state === 'chase';
    this.g.audio.play('foot' + Math.floor(Math.random() * 6), {at: {x: this.pos.x, y: .05, z: this.pos.z}, vol: (run ? 1.15 : hop ? .55 : .8), near: 2, echo: .5, rate: run ? 1.05 : hop ? 1.15 : .9 + Math.random() * .1});
  }
}
