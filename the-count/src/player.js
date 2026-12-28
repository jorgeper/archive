// The player's body: walking, looking, and being led by the hand when something has to be seen to happen.
import * as THREE from 'three';

const ease = k => k * k * (3 - 2 * k);
export class Player {
  constructor(game) {
    this.g = game;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.eye = new THREE.Vector3();
    this.yaw = this.pitch = 0;
    this.keys = {};
    this.bob = 0;
    this.height = 1.62;
    this.limits = null;        // how far the head turns while hiding
    this.moves = [];
  }
  place(x, z, yaw, pitch = 0) { this.pos.set(x, this.g.world.floor(x, z), z); this.vel.set(0, 0, 0); this.yaw = yaw; this.pitch = pitch; this.limits = null; this.moves = []; this.height = 1.62; this.y = this.pos.y; }
  turn(dx, dy, k) {
    if (this.moves.length) return;
    this.yaw -= dx * k; this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - dy * k));
    const l = this.limits;
    if (l) { this.yaw = Math.max(l.yaw - l.x, Math.min(l.yaw + l.x, this.yaw)); this.pitch = Math.max(-l.y, Math.min(l.y, this.pitch)); }
  }
  get busy() { return this.moves.length > 0; }
  /** led to a place, seen all the way. then: what to do on arrival */
  lead(to, seconds, then) { this.moves.push({to, seconds, then, t: 0}); }

  update(dt) {
    const {g, keys} = this, m = this.moves[0];
    this.moving = this.running = false;
    if (m) {
      if (!m.t) m.from = {x: this.pos.x, z: this.pos.z, yaw: this.yaw, pitch: this.pitch, h: this.height};
      m.t += dt;
      const k = ease(Math.min(1, m.t / m.seconds)), a = m.from, b = m.to;
      this.pos.x = a.x + ((b.x ?? a.x) - a.x) * k; this.pos.z = a.z + ((b.z ?? a.z) - a.z) * k;
      if (b.yaw != null) this.yaw = a.yaw + Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw)) * k;
      if (b.pitch != null) this.pitch = a.pitch + (b.pitch - a.pitch) * k;
      if (b.h != null) this.height = a.h + (b.h - a.h) * k;
      if (m.t >= m.seconds) { this.moves.shift(); m.then?.(); }
    } else if (g.mode === 'play' && !g.hidden) {
      const f = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0), s = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0), l = Math.hypot(f, s) || 1;
      const run = (keys.ShiftLeft || keys.ShiftRight) && f > 0, v = (run ? 3.5 : 1.9) * (g.dev.fast ? 1.9 : 1);
      const sn = Math.sin(this.yaw), cs = Math.cos(this.yaw), tx = (-sn * f + cs * s) / l * v, tz = (-cs * f - sn * s) / l * v, k = Math.min(1, dt * 9);
      this.vel.x += (tx - this.vel.x) * k; this.vel.z += (tz - this.vel.z) * k;
      const x = this.pos.x, z = this.pos.z;
      this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
      g.world.collide(this.pos, .21);
      const d = Math.hypot(this.pos.x - x, this.pos.z - z), was = this.bob;
      this.moving = d > .3 * dt; this.running = this.moving && run && d > 2.2 * dt;
      this.bob += d / (this.running ? 1.05 : .74);
      if (Math.floor(this.bob) !== Math.floor(was)) g.audio.play((g.zone === 'yard' ? 'leaf' : 'step') + Math.floor(Math.random() * 6), {own: true, vol: this.running ? .42 : .20, rate: .92 + Math.random() * .14});
    } else this.vel.set(0, 0, 0);
    const y = g.world.floor(this.pos.x, this.pos.z);
    this.y += (y - this.y) * Math.min(1, dt * 9);
    this.pos.y = this.y;
    const b = Math.sin(this.bob * Math.PI), a = Math.min(1, Math.hypot(this.vel.x, this.vel.z) / 1.9);
    this.eye.set(this.pos.x + Math.cos(this.yaw) * Math.sin(this.bob * Math.PI) * .012 * a, this.y + this.height - Math.abs(b) * .035 * a + Math.sin(g.clock * 1.4) * .004, this.pos.z - Math.sin(this.yaw) * Math.sin(this.bob * Math.PI) * .012 * a);
  }
}
