// The first round: walk in, find the key while it counts, hide, listen to it go by, and get to the pillar.
import * as THREE from 'three';
import {World} from './world.js';
import {Figure} from './figure.js';
import {Seeker, FIRST_COUNT, NEXT_COUNT} from './seeker.js';
import {Player} from './player.js';
import {Audio} from './audio.js';
import {Voice, FIRST} from './voices.js';
import {Hints} from './hints.js';
import {Post} from './post.js';
import {light} from './world.js';
import {SEATS, YOURS} from './puzzle.js';
import {speak, t} from './text.js';

const STORE = 'the-count.settings';
const DESK = SEATS.indexOf(YOURS);
const random = (a, b) => a + Math.random() * (b - a);

export class Game {
  /** ui: think(text), prompt(text), sheet(canvas or null), over(), won() */
  constructor(canvas, ui) {
    this.ui = ui;
    this.settings = {lang: /^es/i.test(navigator.language) ? 'es' : 'en', quality: 'high', volume: 80, brightness: 50, mouse: 50, voice: FIRST};
    try { Object.assign(this.settings, JSON.parse(localStorage.getItem(STORE) || '{}')); } catch {}
    this.settings.voice = FIRST;       // the only one: an older save may name another
    speak(this.settings.lang);
    const r = this.renderer = new THREE.WebGLRenderer({canvas, antialias: false, powerPreference: 'high-performance'});
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.info.autoReset = false;
    this.post = new Post(r);
    this.camera = new THREE.PerspectiveCamera(66, 1, .035, 160);
    this.camera.rotation.order = 'YXZ';
    this.world = new World();
    this.audio = new Audio();
    this.voice = new Voice(this.audio);
    this.figure = new Figure(this.world);
    this.player = new Player(this);
    this.dev = {calm: false, bright: false, god: false, fast: false};
    this.mode = 'menu';        // menu, play, caught, won
    this.clock = 0; this.fade = 1; this.fadeTo = 0;
    this.mercy = 0;
    this.seen = {};
    this.hidden = false; this.hiddenFor = 0;
    this.timers = [];
    addEventListener('resize', () => this.resize());
  }

  async load(progress) {
    const share = {world: 0, sound: 0};
    const say = () => progress(share.world * .7 + share.sound * .3);
    await Promise.all([
      this.world.load(p => { share.world = p; say(); }).then(() => this.figure.load()),
      this.audio.load(p => { share.sound = p; say(); }),
      document.fonts.load('40px "Reenie Beanie"'), document.fonts.load('40px "Homemade Apple"')]);
    this.world.write();
    this.audio.zone = (x, z) => this.world.zone(x, z);
    this.hints = new Hints(this);
    this.seeker = new Seeker(this);
    await this.voice.load(this.settings.voice, this.settings.lang);
    this.apply();
    this.resize();
    this.reset();
    // everything is drawn once now, so that nothing stutters the first time it is seen
    this.figure.root.visible = true;
    this.figure.place(0, -10, 0); this.figure.update(.016);
    this.renderer.compile(this.world.scene, this.camera);
    this.draw();
    this.figure.root.visible = false;
  }

  apply() {
    const s = this.settings;
    localStorage.setItem(STORE, JSON.stringify(s));
    speak(s.lang);
    this.audio.volume((s.volume / 100) ** 1.5 * 1.25);
    this.gain = 2 ** ((s.brightness - 50) / 25);
    if (this.quality !== s.quality) { this.quality = s.quality; this.world.quality(s.quality === 'high'); this.resize(); }
    if (this.voice.buffer && (this.voice.id !== s.voice || this.voice.lang !== s.lang)) this.voice.load(s.voice, s.lang).catch(e => console.error(e));
    this.world.write();
  }
  resize() {
    const w = innerWidth, h = innerHeight, high = this.settings.quality === 'high', k = Math.min(devicePixelRatio, high ? 2 : 1), cap = Math.min(1, Math.sqrt((high ? 3.7e6 : 1.1e6) / (w * h * k * k)));
    this.renderer.setPixelRatio(k * cap);
    this.renderer.setSize(w, h, false);
    const c = this.renderer.domElement;
    this.post.size(c.width, c.height);
    this.world.motes && (this.world.motes.uniforms.uH.value = c.height);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  setDev(k, v) {
    this.dev[k] = v;
    light.uLift.value = this.dev.bright ? .055 : 0;
    this.audio.calm = this.dev.calm;
    if (k === 'calm' && this.seeker) this.seeker.show(this.seeker.shown);
  }

  // ---- beginnings
  reset() {
    this.timers = [];
    this.mode = 'play';
    this.key = false; this.seen = {}; this.hidden = this.hiding = false; this.hiddenFor = 0;
    this.reading = false; this.ui.sheet(null); this.ui.over(false);
    for (const d of ['yard', 'store', 'north', 'wardrobe']) this.world.swing(d, 0, 1, true);
    this.world.swing('room', .14, 1, true);
    for (let i = 0; i < 12; i++) this.world.lift(i, false, true);
    this.opened = new Set();
    this.unlocked = false;
    this.hangKey();
    this.audio.inside(false);
    this.world.lamp.intensity = 2.6;
    this.player.place(0, -1.5, 0);
    this.iris = 11;
    this.fade = 1; this.fadeTo = 0; this.fadeSpeed = .45;
    this.hints.reset();
    this.think('');
  }
  begin() {
    this.mercy = 0;
    this.reset();
    this.beds();
    this.think(t('move'), 5, 1.5);
    this.after(2.5, () => this.seeker.start(FIRST_COUNT));
    this.seeker.stop();
  }
  /** caught: the same round, from the classroom door, and what was found stays found */
  retry() {
    const {key, seen, opened} = this;
    this.audio.silence();
    this.seeker.stop();
    this.reset();
    Object.assign(this, {key, seen});
    this.world.swing('room', 1, 1, true);
    if (key) { this.opened = new Set(opened); this.world.lift(DESK, true, true); this.world.parts.key.visible = false; }
    this.player.place(0, -12.6, 0);
    this.beds();
    this.after(1.2, () => this.seeker.start(NEXT_COUNT));
  }
  beds() {
    this.audio.silence();
    this.audio.hush(1, .2);
    this.audio.loop('wind', 'wind', .34, {bed: true});
    this.audio.loop('house', 'house', .30, {bed: true});
    this.audio.loop('buzz', 'buzz', .10, {at: new THREE.Vector3(...this.world.plan.marks.bulb), near: 1.2, roll: 2, echo: 0});
    this.next = 9;
  }
  hangKey() {
    const [x, z] = this.world.plan.marks.desks[DESK], k = this.world.parts.key;
    k.position.set(x - .06, .462, z + .02);
    k.rotation.set(0, .5, 0);
    k.visible = true;
    this.world.ambient(k, [x, 0, z], 1.6, 3.4);
  }

  // ---- small services
  after(s, f) { this.timers.push({at: this.clock + s, f}); }
  think(text, seconds = 4, delay = 0) { this.thought = {text, from: this.clock + delay, to: this.clock + delay + seconds}; }
  get zone() { return this.world.zone(this.player.pos.x, this.player.pos.z); }
  /** a door that somebody moves, with its sound. how: slow, open, shut, or null for silence */
  swing(id, amount, speed, how) {
    this.world.swing(id, amount, speed);
    const d = this.world.doors[id];
    if (how) this.audio.play({slow: 'doorslow', open: 'dooropen', shut: 'doorshut'}[how], {at: {x: d.x, y: 1.2, z: d.z}, vol: .95, near: 2.4, echo: .6});
  }
  quiet() { this.next = 1e9; }                     // the building holds its breath
  counted(n, from) {
    this.next = Math.min(this.next, random(4, 12));
    if (n === from - 2 && from === FIRST_COUNT && !this.seen.count) { this.seen.count = true; this.think(t('counting'), 4.5); }
    if (n === from && from === NEXT_COUNT && this.seen.count && this.clock > 60) this.think(t('countsAgain'), 4);
    if (n === 12 && !this.hidden) this.think(t('hideSoon'), 5);
  }
  wentBy() { if (this.hidden) this.think(t('goneBy'), 4, 1); }
  spared() { this.ui.spared?.(); }

  // ---- things to use
  *things() {
    const w = this.world, m = w.plan.marks, D = w.doors, V = (x, y, z) => ({x, y, z});
    if (this.zone === 'yard') { if (this.seeker.state !== 'count') yield {at: V(m.pillar[0] + .5, 1.6, m.pillar[1]), reach: 2.0, wide: .7, text: 'touchIt', use: () => this.win()}; return; }
    if (D.room.target < 1) yield {at: V(D.room.x, 1.2, D.room.z), reach: 2.3, wide: .5, text: 'open', use: () => { this.swing('room', 1, .9, 'open'); }};
    if (!this.unlocked) yield {at: V(D.yard.x + .3, 1.2, D.yard.z), reach: 2.3, wide: .55, text: 'open', use: () => this.yardDoor()};
    if (this.zone !== 'room') return;
    yield {at: V(m.plan[0], m.plan[1], m.plan[2]), reach: 2.3, wide: .30, text: 'read', use: () => this.read()};
    yield {at: V(ROOM_EAST, 1.3, -14.9), reach: 2.6, wide: .45, text: 'hide', use: () => this.hide()};
    for (let i = 0; i < 12; i++) {
      const [x, z] = m.desks[i];
      if (!this.opened.has(i)) yield {at: V(x, .66, z), reach: 1.75, wide: .26, text: 'lift', use: () => this.lift(i)};
      else if (i === DESK && !this.key && w.lids[i].angle < -.7) yield {at: V(x, .5, z), reach: 1.9, wide: .4, text: 'take', use: () => this.take()};
    }
  }
  aim() {
    if (this.mode !== 'play' || this.player.busy) return null;
    if (this.reading) return {text: 'close', use: () => this.read()};
    if (this.hidden) return {text: 'leave', use: () => this.leave()};
    const e = this.player.eye, y = this.player.yaw, p = this.player.pitch, f = [-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)];
    let best = null, score = 1;
    for (const q of this.things()) {
      const dx = q.at.x - e.x, dy = q.at.y - e.y, dz = q.at.z - e.z, d = Math.hypot(dx, dy, dz);
      if (d > q.reach) continue;
      const a = Math.acos(Math.min(1, (dx * f[0] + dy * f[1] + dz * f[2]) / d)) / q.wide;
      if (a < score) { score = a; best = q; }
    }
    return best;
  }
  use() { if (this.mode === 'play') this.aim()?.use(); }

  read() {
    this.reading = !this.reading;
    this.audio.play(this.reading ? 'paper' : 'paperdown', {own: true, vol: .5});
    this.ui.sheet(this.reading ? this.world.sheet : null);
    if (this.reading) this.seen.sheet = true;
  }
  lift(i) {
    const [x, z] = this.world.plan.marks.desks[i], at = {x, y: .7, z};
    this.opened.add(i);
    this.world.lift(i, true);
    this.audio.play('lidopen', {at, vol: .7, near: 1.5});
    if (i === DESK) return;
    this.think(t('empty'), 1.8, .5);
    this.after(2.2, () => { this.world.lift(i, false); this.after(.55, () => { this.audio.play('lidshut', {at, vol: .55, near: 1.5}); this.opened.delete(i); }); });
  }
  take() {
    this.key = true;
    this.world.parts.key.visible = false;
    this.world.stale = true;
    this.audio.play('keys', {own: true, vol: .5});
    this.think(t('gotKey'), 5);
  }
  yardDoor() {
    const D = this.world.doors.yard, at = {x: D.x + .3, y: 1.1, z: D.z};
    if (!this.key) { this.audio.play('locked', {at, vol: .8, near: 1.5}); return this.think(t('yardLocked'), 5); }
    if (this.seeker.state === 'count' || this.seeker.state === 'away' || this.seeker.state === 'off') return this.think(t('yardWait'), 4);
    this.unlocked = true;
    this.audio.play('unlock', {at, vol: .8, near: 1.6});
    this.after(1.05, () => {
      this.swing('yard', 1, 1.7, 'open');
      this.think(t('touch'), 5, .3);
      // in the silence, that is heard everywhere
      this.seeker.noticed(1.5);
    });
  }

  hide() {
    this.hiding = true;
    const h = this.world.plan.marks.hide, w = this.world, p = this.player;
    this.audio.play('wardrobe', {own: true, vol: .55});
    w.swing('wardrobe', 1, 1.5);
    const turn = Math.atan2(h.eye[0] - this.world.doors.room.x, h.eye[2] - this.world.doors.room.z);      // facing the classroom door
    p.lead({x: h.out[0], z: h.out[1], yaw: -Math.PI / 2, pitch: -.05}, .75);
    p.lead({x: h.eye[0], z: h.out[1], yaw: -Math.PI / 2}, .65, () => { w.swing('wardrobe', 0, 1.7); this.audio.inside(true); this.hidden = true; this.hiding = false; this.hiddenFor = 0; });
    p.lead({x: h.eye[0], z: h.eye[2], yaw: turn, pitch: -.02, h: h.eye[1] + .0}, .75, () => {
      p.limits = {yaw: turn, x: .62, y: .40};
      this.audio.play('cloth', {own: true, vol: .25});
      this.audio.loop('breath', 'breath', .11, {own: true, over: 1});
    });
  }
  leave() {
    const h = this.world.plan.marks.hide, w = this.world, p = this.player;
    p.limits = null;
    this.audio.play('wardrobe', {at: {x: h.eye[0], y: 1.2, z: h.eye[2]}, vol: .4, near: 1.5});
    this.audio.inside(false);
    this.audio.loops.breath?.stop(.6); delete this.audio.loops.breath;
    w.swing('wardrobe', 1, 1.6);
    p.lead({z: h.out[1], yaw: h.look, pitch: -.05}, .45);
    p.lead({x: h.out[0] - .15, z: h.out[1], h: 1.62}, .7, () => { this.hidden = false; this.hiddenFor = 0; w.swing('wardrobe', 0, 1.2); });
  }

  // ---- endings
  caught() {
    if (this.mode !== 'play') return;
    this.mode = 'caught';
    this.mercy++;
    this.reading = false; this.ui.sheet(null);
    this.seeker.script = null; this.seeker.path = null; this.seeker.body.speed = 0;
    // no scream and no face. The light goes, and something has a hand on your shoulder
    this.fadeTo = 1; this.fadeSpeed = 2.6;
    this.audio.hush(0, .3);
    const y = this.player.yaw, e = this.player.eye, behind = {x: e.x + Math.sin(y) * .45 + Math.cos(y) * .2, y: e.y + .35, z: e.z + Math.cos(y) * .45 - Math.sin(y) * .2};
    this.audio.play('cloth', {own: true, vol: .5, delay: .25});
    this.after(.9, () => this.audio.play('breathin', {at: behind, vol: .55, near: .8, echo: .1}));
    this.after(2.1, () => this.voice.say('again', behind, {near: .8, echo: .15, vol: .8}));
    this.after(2.4, () => this.ui.over(true));
    this.after(4.2, () => this.retry());
  }
  win() {
    if (this.mode !== 'play') return;
    this.mode = 'won';
    const [px, pz] = this.world.plan.marks.pillar, p = this.player, s = this.seeker;
    s.script = null; s.path = null; s.body.speed = 0;
    this.voice.hush(.1);
    const near = {x: Math.max(px + 1.12, Math.min(px + 1.25, p.pos.x)), z: pz + Math.max(-.2, Math.min(.2, p.pos.z - pz))};
    const away = {x: p.pos.x < px ? px - 1.2 : near.x, z: Math.abs(p.pos.z - pz) > 1 ? p.pos.z : near.z};
    p.moves = []; p.limits = null;
    const at = Math.abs(p.pos.x - near.x) < 1.6 ? near : {x: away.x, z: away.z};
    p.lead({...at, yaw: Math.atan2(at.x - px, at.z - pz), pitch: .58}, .5, () => this.audio.play('touch', {own: true, vol: 1}));
    s.show(false);
    this.audio.hush(.25, 2);
    // it is quiet for as long as it takes to believe it. Then, from the dark behind
    this.after(4.2, () => {
      const y = p.yaw, e = p.eye, at = {x: e.x + Math.sin(y) * 5 - Math.cos(y) * 2.4, y: 2.1, z: e.z + Math.cos(y) * 5 + Math.sin(y) * 2.4};
      const say = (w, d) => this.after(d, () => this.voice.say(w, at, {near: 2.4}));
      say('again', 0); say(FIRST_COUNT, 2.6); say(FIRST_COUNT - 1, 4.9);
      this.after(5.2, () => { this.fadeTo = 1; this.fadeSpeed = .55; });
      say(FIRST_COUNT - 2, 7.2);
      this.after(9.6, () => { this.mode = 'over'; this.audio.silence(1); this.ui.won(); });
    });
  }

  // ---- the noises of an empty building
  noises() {
    if (this.clock < this.nextAt || this.next > 1e8) return;
    this.nextAt = this.clock + this.next; this.next = random(7, 19);
    if (this.mode !== 'play' || this.seeker.state !== 'count') return;
    const p = this.player.pos, a = Math.random() * 6.28, d = random(5, 11), at = {x: p.x + Math.cos(a) * d, y: random(.5, 4), z: p.z + Math.sin(a) * d}, i = Math.random();
    const L = {near: 1.6, echo: .6};
    if (i < .42) this.audio.play('board' + Math.floor(Math.random() * 6), {at, vol: .34, ...L, low: 2600});
    else if (i < .66) this.audio.play('shutter', {at: {x: -1.9, y: 2, z: p.z + random(-9, 9)}, vol: .42, ...L});
    else if (i < .84) this.audio.play('tick' + Math.floor(Math.random() * 3), {at, vol: .3, ...L});
    else if (i < .94 && !this.seen.marble) { this.seen.marble = true; this.audio.play('marble', {at: {x: p.x + 1, y: 4.6, z: p.z - 3}, vol: .5, ...L, low: 1500}); }
    else this.audio.play('bell', {at: {x: -45, y: 12, z: -50}, vol: .5, near: 9, echo: .1, low: 1400});
  }

  // ---- every frame
  step(dt) {
    this.clock += dt;
    this.nextAt ??= 0;
    for (const x of this.timers.filter(x => x.at <= this.clock)) { this.timers.splice(this.timers.indexOf(x), 1); x.f(); }
    if (this.hidden) this.hiddenFor += dt;
    this.player.update(dt);
    if (this.mode === 'play') {
      this.seeker.update(dt);
      const z = this.zone, p = this.player.pos, [px, pz] = this.world.plan.marks.pillar;
      if (z === 'room') this.seen.room = true;
      if (z === 'yard' && this.seeker.state !== 'count' && Math.max(Math.abs(p.x - px), Math.abs(p.z - pz)) < 1.12) this.win();
      if (z === 'room' && !this.seen.board) { const b = this.world.plan.marks.board, e = this.player.eye, a = Math.atan2(e.x - b[0], e.z - b[2]), d = Math.atan2(Math.sin(a - this.player.yaw), Math.cos(a - this.player.yaw)); if (Math.abs(d) < .4 && e.z < -15.5) this.looked = (this.looked || 0) + dt; if (this.looked > 1.5) { this.seen.board = true; this.looked = 0; } }
      this.hints.update(dt);
      this.noises();
      // the heart, when it is close and nothing can be done about it
      const d = this.seeker.distance, near = this.seeker.state !== 'count' && this.seeker.shown ? Math.max(0, 1 - d / 11) : 0;
      if ((this.beat = (this.beat || 0) - dt) <= 0) { this.beat = 1.05 - near * .42; if (near > .05 && !this.dev.calm) this.audio.play('heart', {own: true, vol: near * .5, rate: 1}); }
    }
    this.world.update(dt, this.player.eye);
    const e = this.player.eye, c = this.camera;
    c.position.copy(e);
    c.rotation.set(this.player.pitch, this.player.yaw, Math.sin(this.player.bob * Math.PI) * .0025);
    c.updateMatrixWorld();
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(c.quaternion), u = new THREE.Vector3(0, 1, 0).applyQuaternion(c.quaternion);
    const D = this.world.doors;
    this.audio.open = {yard: !this.world.shut('yard'), room: D.room.angle > .2, store: D.store.angle > .3, north: D.north.angle > .3};
    this.audio.listen({x: e.x, y: e.y, z: e.z}, f, u);
    this.audio.enter(this.zone);
    this.audio.update();
    // the eye opens slowly in the corridor, and closes quickly in the courtyard
    const want = this.zone === 'yard' ? 2.6 : 11;
    this.iris += (want - this.iris) * Math.min(1, dt * (want < this.iris ? 1.6 : .8));
    const s = Math.sign(this.fadeTo - this.fade);
    if (s) { this.fade += s * (this.fadeSpeed || 1) * dt; if (s !== Math.sign(this.fadeTo - this.fade)) this.fade = this.fadeTo; }
    const q = this.thought;
    this.ui.think(q && this.clock >= q.from && this.clock < q.to ? q.text : '');
    const a = this.aim();
    this.ui.prompt(a ? t(a.text) : '', this.reading || this.hidden);
  }
  draw() { this.renderer.info.reset(); this.post.render(this.world.scene, this.camera, {exposure: this.gain * this.iris, dark: this.fade, time: this.clock % 100}); }
  frame(dt) { this.step(dt); this.draw(); }
}
const ROOM_EAST = 7.74;
