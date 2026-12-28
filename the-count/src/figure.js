// The body of the thing that counts: how it stands, skips, runs, and holds on to things. What it wants is in seeker.js.
import * as THREE from 'three';
import {loadModel, lit} from './world.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z), Q = () => new THREE.Quaternion();
const q1 = Q(), q2 = Q(), e1 = new THREE.Euler();
const mix = (a, b, k) => a + (b - a) * k;
const near = (v, to, dt, rate) => v + (to - v) * Math.min(1, dt * rate);
const wander = (t, s) => Math.sin(t * .73 + s * 5.1) * .6 + Math.sin(t * 1.71 + s * 2.3) * .4;

export class Figure {
  constructor(world) {
    this.world = world;
    this.root = new THREE.Group();
    this.root.visible = false;
    this.pos = V(); this.yaw = 0; this.speed = 0; this.phase = 0; this.t = 0;
    this.pose = {skip: 0, run: 0, count: 0, trail: 0, hold: 0, tilt: 0, stoop: .2, side: 1};
    this.want = {...this.pose};
    this.hand = V();           // what it holds on to, when hold is up
    this.onStep = null;        // (foot, hop) each time a foot comes down
  }
  async load() {
    const g = await loadModel('assets/figure.glb'), M = this.world.materials;
    this.model = g.scene;
    this.root.add(g.scene);
    this.skin = lit(new THREE.MeshStandardMaterial({color: M.skin.color, roughness: .62}));
    this.meshes = [];
    g.scene.traverse(o => {
      if (!o.isMesh) return;
      o.material = o.material.name === 'smock' ? M.smock : this.skin;
      o.castShadow = o.receiveShadow = true;
      o.frustumCulled = false;
      this.meshes.push(o);
      this.world.glow(o, [0, 0, 0]);
    });
    this.root.updateMatrixWorld(true);
    this.bones = {};
    this.order = [];
    g.scene.traverse(o => {
      if (!o.isBone) return;
      this.order.push(o.name);
      this.bones[o.name] = {o, name: o.name, parent: o.parent.isBone ? o.parent.name : null, base: o.parent.getWorldQuaternion(Q()), rest: o.getWorldQuaternion(Q()), at: o.getWorldPosition(V()), now: Q()};
    });
    const to = (a, b) => { const d = this.bones[b].at.clone().sub(this.bones[a].at); this.bones[a].len = d.length(); this.bones[a].dir = d.normalize(); };
    for (const s of ['L', 'R']) {
      to('thigh' + s, 'shin' + s); to('shin' + s, 'foot' + s); to('foot' + s, 'toe' + s); to('uarm' + s, 'farm' + s); to('farm' + s, 'farmb' + s); to('farmb' + s, 'hand' + s); to('hand' + s, 'f20' + s);
      this.bones['toe' + s].dir = this.bones['foot' + s].dir.clone();
      for (const f of ['th', 'f1', 'f2', 'f3', 'f4']) { to(f + 0 + s, f + 1 + s); to(f + 1 + s, f + 2 + s); this.bones[f + 2 + s].dir = this.bones[f + 1 + s].dir.clone(); }
    }
    this.world.scene.add(this.root);
  }

  // every bone is given its direction in the figure's own space, facing +z
  set(n, q) { const b = this.bones[n]; b.now.copy(q); b.o.quaternion.copy(q1.copy(b.parent ? this.bones[b.parent].now : b.base).invert()).multiply(q); }
  aim(n, d) { const b = this.bones[n]; this.set(n, q2.setFromUnitVectors(b.dir, d.normalize()).multiply(b.rest)); }

  place(x, z, yaw) { this.pos.set(x, this.world.floor(x, z), z); this.yaw = yaw; Object.assign(this.pose, this.want); this.lit = null; }

  update(dt) {
    if (!this.root.visible) return;
    this.t += dt;
    const p = this.pose, w = this.want, T = this.t;
    for (const k in p) p[k] = near(p[k], w[k], dt, k === 'run' ? 5 : 3.2);
    const stride = mix(mix(1.25, 1.05, p.skip), 1.7, p.run), before = this.phase;
    this.phase += this.speed * dt / stride * Math.PI;
    // a skipping child puts each foot down twice: a step, then a hop on the same foot
    const half = Math.floor(this.phase / Math.PI);
    if (half !== Math.floor(before / Math.PI)) this.onStep?.(half & 1, false);
    if (p.skip > .5 && Math.floor(this.phase / Math.PI - .64) !== Math.floor(before / Math.PI - .64)) this.onStep?.(half & 1, true);
    const go = Math.min(1, this.speed / .8), ph = this.phase;

    this.root.position.copy(this.pos);
    this.root.rotation.y = this.yaw;
    const cum = Q(), bend = (n, x, y, z) => { cum.multiply(q1.setFromEuler(e1.set(x, y, z, 'YXZ'))); this.set(n, q2.copy(cum).multiply(this.bones[n].rest)); };
    const sway = Math.sin(ph) * go, stoop = p.stoop + p.run * .35 + p.count * .22, idle = 1 - go;
    bend('hips', stoop * .18, sway * .12, sway * .05 + idle * .03 * wander(T, 1));
    const hips = cum.clone();
    bend('spine1', stoop * .25, -sway * .10, -sway * .05);
    bend('spine2', stoop * .30 + .012 * Math.sin(T * 1.5), -sway * .08, idle * .03 * wander(T, 2) + p.tilt * .10);
    bend('chest', stoop * .30, 0, p.tilt * .12);
    const chest = cum.clone();
    bend('neck', -stoop * .35 + p.count * .35, 0, p.tilt * .35);
    bend('head', -stoop * .25 + p.count * .30, .12 * wander(T * .8, 3) * (1 - p.count), p.tilt * .55 + .05 * wander(T, 4));

    for (const [s, sg, off] of [['L', 1, 0], ['R', -1, Math.PI]]) {
      const f = ph + off, swing = Math.sin(f) * go, lifted = Math.max(0, Math.cos(f)) * go;
      const reach = mix(mix(.40, .52, p.skip), .78, p.run), knee = lifted * mix(mix(.75, 1.35, p.skip), 1.55, p.run) + .06;
      const a = swing * reach + lifted * p.skip * .35, side = .07 * sg;
      const thigh = V(side, -Math.cos(a), Math.sin(a)).applyQuaternion(q1.identity().slerp(hips, .4));
      const b = a - knee;
      this.aim('thigh' + s, thigh);
      this.aim('shin' + s, V(side * .6, -Math.cos(b), Math.sin(b)));
      this.aim('foot' + s, V(.15 * sg, -.55 - lifted * .7, 1 - lifted * .3));
      this.aim('toe' + s, V(.15 * sg, -.1 - lifted * .5, 1));

      const clav = this.bones['clav' + s];
      this.set('clav' + s, q2.copy(chest).multiply(clav.rest));
      const sw = -Math.sin(f) * go * mix(.35, .75, p.skip), o = .06 * wander(T, sg * 3 + 7);
      const U = V(sg * (.20 + .12 * p.skip), -1, .10 + sw + o), F = V(sg * .06, -1, .30 + sw * 1.2 + Math.abs(sw) * .5), H = V(sg * -.05, -1, .25);
      // leaning on its arms, eyes covered, the way one counts
      U.lerp(V(sg * .75, .55, .62), p.count); F.lerp(V(sg * -.55, .72, .30), p.count); H.lerp(V(sg * -.85, .30, .12), p.count);
      // running with both hands out
      U.lerp(V(sg * .32, -.32 + sw * .15, 1), p.run); F.lerp(V(sg * .05, .05, 1), p.run); H.lerp(V(sg * -.1, .05, 1), p.run);
      let curl = mix(.22, .05, p.run);
      if (sg === p.side || (p.side > 0) === (sg > 0)) {        // one hand along the wall
        U.lerp(V(sg * 1, -.42, -.12), p.trail); F.lerp(V(sg * 1, -.10, -.30), p.trail); H.lerp(V(sg * .55, .15, -.75), p.trail);
      }
      if (p.hold > .01 && (p.side > 0) === (sg > 0)) {
        this.root.updateMatrixWorld(true);
        const from = this.bones['uarm' + s].o.getWorldPosition(V()), A = this.bones['uarm' + s].len, B = this.bones['farm' + s].len + this.bones['farmb' + s].len;
        const d = this.hand.clone().sub(from), L = Math.min(d.length(), (A + B) * .995), u = d.normalize().applyAxisAngle(V(0, 1, 0), -this.yaw);
        const x = (A * A - B * B + L * L) / (2 * L), h = Math.sqrt(Math.max(0, A * A - x * x)), pole = V(sg * .8, -.6, -.3).addScaledVector(u, -V(sg * .8, -.6, -.3).dot(u)).normalize();
        const el = u.clone().multiplyScalar(x).addScaledVector(pole, h), f2 = u.clone().multiplyScalar(L).sub(el).normalize();
        U.lerp(el.normalize(), p.hold); F.lerp(f2, p.hold); H.lerp(V(0, .55, 1), p.hold);
        curl = mix(curl, .55, p.hold);
      }
      this.aim('uarm' + s, U); this.aim('farm' + s, F.clone()); this.aim('farmb' + s, F); this.aim('hand' + s, H);
      const hand = this.bones['hand' + s], turn = q2.copy(hand.now).multiply(q1.copy(hand.rest).invert()).clone(), palm = p.hold > .3 ? V(0, -.2, -1) : V(-sg * .4, -.3, -.5);
      ['th', 'f1', 'f2', 'f3', 'f4'].forEach((f, k) => {
        const d = this.bones[f + 0 + s].dir.clone().applyQuaternion(turn);
        for (let i = 0; i < 3; i++) { d.addScaledVector(palm, (curl + .07 * wander(T * 1.3, k + sg)) * (i ? .9 : .3)).normalize(); this.aim(f + i + s, d.clone()); }
      });
    }
    // on the ground, whatever the legs are doing; a skip leaves it for a moment
    this.model.position.y = 0;
    this.root.updateMatrixWorld(true);
    let low = 9;
    for (const s of ['L', 'R']) low = Math.min(low, this.bones['foot' + s].o.getWorldPosition(q3).y - .10, this.bones['toe' + s].o.getWorldPosition(q3).y - .03);
    const hop = Math.pow(Math.abs(Math.sin((ph / Math.PI - .32) * Math.PI)), 2) * .15 * p.skip * go;
    this.model.position.y = this.pos.y - low + hop;
    this.root.updateMatrixWorld(true);
    this.shade();
    this.world.stale = true;
  }
  head(o = V()) { return this.bones.head.o.getWorldPosition(o); }

  /** It is as dark as the place it stands in, and a little darker the nearer it gets: nobody sees it well. */
  shade() {
    const z = this.world.zone(this.pos.x, this.pos.z), k = z + Math.round(this.pos.z / 3) + Math.round(this.pos.x / 3);
    if (k !== this.lit) {
      this.lit = k;
      const v = this.world.ambient(new THREE.Group(), [this.pos.x, .4, this.pos.z], 2.2).map(x => x * .8);
      for (const m of this.meshes) { const a = m.geometry.attributes.irr; for (let i = 0; i < a.count; i++) a.setXYZ(i, ...v); a.needsUpdate = true; }
    }
  }
}
const q3 = V();
