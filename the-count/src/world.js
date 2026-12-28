// The school: its surfaces, its light, its doors, and what is solid.
import * as THREE from 'three';
import {GLTFLoader} from '../vendor/three/loaders/GLTFLoader.js';
import {SEATS, NAMES, YOURS} from './puzzle.js';
import {t} from './text.js';

const loader = new GLTFLoader();
const images = new THREE.TextureLoader();
export const loadModel = url => new Promise((ok, no) => loader.load(url, ok, undefined, no));

// shared by every surface. uGi: the baked light, times this. uLift: developer mode's bright rooms
export const light = {uGi: {value: 2.2}, uLift: {value: 0}};

const pending = [];
function texture(file, srgb) {
  let done;
  pending.push(new Promise((ok, no) => (done = [ok, no])));
  const x = images.load(`assets/${file}.webp`, done[0], undefined, () => done[1](Error(`missing ${file}`)));
  x.wrapS = x.wrapT = THREE.RepeatWrapping;
  x.flipY = false;
  x.anisotropy = 8;
  x.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return x;
}

/** What has bounced was baked into the vertices, as the attribute irr. The moon and the bulb are drawn live. */
export function lit(m) {
  m.dithering = true;
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, light);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 irr;varying vec3 vIrr;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvIrr=irr;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vIrr;uniform float uGi,uLift;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        vec3 gi=vIrr*vIrr*.5*uGi;
        reflectedLight.indirectDiffuse+=diffuseColor.rgb*(gi+uLift*(.6+.4*normal.y));
        // a little of the room in what is polished
        float fr=pow(1.-saturate(dot(normal,normalize(vViewPosition))),4.);
        reflectedLight.indirectSpecular+=gi*fr*.35*(1.-material.roughness);`);
  };
  m.customProgramCacheKey = () => 'lit';
  return m;
}

function materials() {
  const S = (name, o = {}, nor = name, rgh = name) => lit(new THREE.MeshStandardMaterial({
    map: texture(`tex/${name}_col`, true), normalMap: texture(`tex/${nor}_nor`), roughnessMap: texture(`tex/${rgh}_rgh`), roughness: 1, metalness: 0, ...o}));
  const C = (color, roughness, o = {}) => lit(new THREE.MeshStandardMaterial({color, roughness, ...o}));
  const n = v => ({normalScale: new THREE.Vector2(v, v)});
  return {
    cream: S('cream'), green: S('green', {}, 'cream'), ceiling: S('cream', {color: 0xa8a294}), tiles: S('tiles'), border: S('border'), yard: S('tiles', {color: 0x8b8f92, roughness: 1.35}),
    wood: S('wood', n(.8)), desk: S('desk', n(.7)), stone: S('stone'), paint: S('paint', n(.6)), slats: S('paint', {color: 0xbfd0c8, ...n(.5)}), roof: C(0x3a2a20, .9), cloth: S('cloth', {color: 0x9b9384, side: THREE.DoubleSide}),
    smock: S('cloth', {color: 0x4c4a48, side: THREE.DoubleSide}), skin: C(0x2f2b28, .7),
    brass: C(0x6a5530, .36, {metalness: .6}), iron: C(0x1b1c1d, .5, {metalness: .3}), black: C(0x0b0d0c, .7), board: C(0x0b0d0c, .8), globe: C(0x9b9a92, .16), paper: C(0x9c9078, .9), leaf: C(0x3d2b18, .9, {side: THREE.DoubleSide}),
    glass: new THREE.MeshStandardMaterial({color: 0x0c1012, roughness: .08, transparent: true, opacity: .45, depthWrite: false}),
    bulb: new THREE.MeshBasicMaterial({color: new THREE.Color(9, 5.2, 2.1)}),
  };
}

const INSIDE = {hall: 2.1, slats_hall: 2.1, room: 3.1, slats_room: 2.4, dark: 2.1};    // in the square root that irr is kept in

export class World {
  constructor() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x000000);
    this.parts = {};    // everything that moves, by name
    this.doors = {};
  }

  async load(progress = () => {}) {
    const [plan, model] = await Promise.all([fetch('src/plan.json').then(r => r.json()), loadModel('assets/school.glb')]);
    this.plan = plan;
    const M = this.materials = materials();
    const total = pending.length;
    let n = 0;
    for (const p of pending) p.then(() => progress(++n / total));
    for (const o of [...model.scene.children]) {
      const g = new THREE.Group();
      g.name = o.name;
      for (const m of o.isMesh ? [o] : [...o.children]) {
        const name = m.material.name;
        const q = new THREE.Mesh(m.geometry, M[name] || M.black);
        const c = q.geometry.attributes.color;
        if (c) {
          // inside, the eye is given more of the bounced light than there is, against the moon on the floor
          const k = INSIDE[o.name] || 1, a = new Float32Array(c.count * 3);
          for (let i = 0; i < c.count; i++) { a[i * 3] = c.getX(i) * k * .86; a[i * 3 + 1] = c.getY(i) * k * .95; a[i * 3 + 2] = c.getZ(i) * k * 1.12; }
          q.geometry.setAttribute('irr', new THREE.BufferAttribute(a, 3));
          q.geometry.deleteAttribute('color');
        }
        q.name = name;
        q.castShadow = !/^(glass|bulb|leaf|globe)$/.test(name);
        q.receiveShadow = true;
        g.add(q);
      }
      this.parts[o.name] = g;
      const at = plan.parts[o.name];
      if (at) {
        g.position.fromArray(at.at);
        g.rotation.y = at.turn;
        if (at.slope) g.rotation.x = at.slope;
      }
      this.scene.add(g);
    }
    for (const k in plan.parts) this.ambient(this.parts[k], plan.parts[k].at);
    // light leaves through the backs of things otherwise
    for (const k in M) M[k].shadowSide = THREE.DoubleSide;
    this.parts.key.visible = false;
    this.hang();
    this.moonlight();
    this.sky();
    this.draw();
    this.dust();
    await Promise.all(pending);
  }

  /** A moving part has no baked light of its own: it takes the average of what is around it. */
  ambient(group, at, radius = 1.6, more = 1) {
    const sum = [0, 0, 0];
    let n = 0;
    for (const k of ['hall', 'room', 'yard', 'dark']) this.parts[k].traverse(o => {
      const p = o.geometry?.attributes.position, c = o.geometry?.attributes.irr;
      if (!c) return;
      for (let i = 0; i < p.count; i += 3) {
        const x = p.getX(i) - at[0], y = p.getY(i) - at[1] - 1, z = p.getZ(i) - at[2];
        if (x * x + z * z < radius * radius && Math.abs(y) < 1.4) { sum[0] += c.getX(i); sum[1] += c.getY(i); sum[2] += c.getZ(i); n++; }
      }
    });
    const v = sum.map(s => s / (n || 1) * more);
    group.traverse(o => { if (o.isMesh) this.glow(o, v); });
    return v;
  }
  glow(mesh, v) {
    const n = mesh.geometry.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set(v, i * 3);
    mesh.geometry.setAttribute('irr', new THREE.BufferAttribute(a, 3));
  }

  // ---- doors: each has one or two leaves and turns by easing towards where it is told to be
  hang() {
    const D = (id, leaves, open, wide, along) => {
      const c = this.plan.doors[id] || [0, 0];
      this.doors[id] = {id, leaves: leaves.map(([p, s]) => ({g: this.parts[p], base: this.parts[p].rotation.y, s})), angle: 0, target: 0, speed: 1, open, x: c[0], z: c[1], wide, along};
    };
    D('yard', [['yard_a', -1], ['yard_b', 1]], 1.75, 1.6, 'z');       // both open into the corridor
    D('room', [['class', 1]], 1.9, 1.05, 'z');                         // into the classroom
    D('store', [['store', 1]], 1.9, 1.05, 'z');
    D('north', [['north_a', -1], ['north_b', 1]], 1.7, 1.6, 'x');
    D('wardrobe', [['ward_a', -1], ['ward_b', 1]], 1.75, 1.3, 'z');
    // a leaf that opens towards the player swings the other way round its hinge
    this.lids = this.plan.marks.desks.map((_, i) => ({g: this.parts['lid_' + i], base: this.parts['lid_' + i].rotation.x, angle: 0, target: 0}));
  }
  /** amount: 0 shut, 1 wide open */
  swing(id, amount, speed = 1, now = false) {
    const d = this.doors[id];
    d.target = amount * d.open;
    d.speed = speed;
    if (now) { d.angle = d.target; this.turn(d); }
  }
  turn(d) {
    for (const l of d.leaves) l.g.rotation.y = l.base + l.s * d.angle;
    this.stale = true;
  }
  shut(id) { return this.doors[id].angle < .5; }
  lift(i, open, now = false) {
    const l = this.lids[i];
    l.target = open ? -1.95 : 0;       // past upright, or it hides what is inside from the aisle
    if (now) { l.angle = l.target; l.g.rotation.x = l.base + l.angle; this.stale = true; }
  }

  update(dt, eye) {
    for (const k in this.doors) {
      const d = this.doors[k], e = d.target - d.angle;
      if (Math.abs(e) > .002) {
        const v = Math.sign(e) * Math.min(Math.abs(e) * 3.2 + .12, 1.5) * d.speed;     // slows as it arrives, like something heavy
        d.angle = Math.abs(v * dt) > Math.abs(e) ? d.target : d.angle + v * dt;
        this.turn(d);
      }
    }
    for (const l of this.lids) if (Math.abs(l.target - l.angle) > .002) {
      l.angle += (l.target - l.angle) * Math.min(1, dt * 4.5);
      l.g.rotation.x = l.base + l.angle;
      this.stale = true;
    }
    this.time = (this.time || 0) + dt;
    this.motes.uniforms.uT.value = this.time;
    this.motes.uniforms.uC.value.copy(eye);
    // the bulb hangs in the wind
    const s = Math.sin(this.time * 1.1) * .02 + Math.sin(this.time * .37) * .025;
    this.parts.bulb.rotation.x = s;
    this.lamp.position.z = this.plan.marks.bulb[2] + s * .8;
    if (this.stale) { this.moon.shadow.needsUpdate = this.moon2.shadow.needsUpdate = true; this.stale = false; }
  }

  // ---- light
  moonlight() {
    const {moon, moon2, bulb} = this.plan.marks, blue = new THREE.Color(.50, .72, 1);
    const L = this.moon = new THREE.DirectionalLight(blue, Math.PI);
    const mid = new THREE.Vector3(-7.5, 2, -14), to = new THREE.Vector3(...moon);
    L.position.copy(mid).addScaledVector(to, 60);
    L.target.position.copy(mid);
    L.castShadow = true;
    // the smallest frame that holds the whole school, seen from the moon
    const cam = new THREE.OrthographicCamera();
    cam.position.copy(L.position);
    cam.lookAt(mid);
    cam.updateMatrixWorld();
    const inv = cam.matrixWorld.clone().invert(), b = new THREE.Box3();
    for (const x of [-24, 9]) for (const y of [0, 6.8]) for (const z of [-34.5, 4]) b.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(inv));
    Object.assign(L.shadow.camera, {left: b.min.x, right: b.max.x, bottom: b.min.y, top: b.max.y, near: -b.max.z - 1, far: -b.min.z + 1});
    L.shadow.normalBias = .012;
    L.shadow.bias = -.0002;
    L.shadow.radius = 1.4;
    const S = this.moon2 = new THREE.SpotLight(blue, Math.PI * .8, 24, .36, .15, 0);
    S.position.fromArray(moon2.at);
    S.target.position.fromArray(moon2.to);
    S.castShadow = true;
    Object.assign(S.shadow.camera, {near: 6, far: 26});
    S.shadow.normalBias = .012;
    S.shadow.bias = -.0004;
    for (const l of [L, S]) { l.shadow.autoUpdate = false; l.shadow.needsUpdate = true; }
    const P = this.lamp = new THREE.PointLight(new THREE.Color(1, .60, .26), 2.6, 10.5, 1.7);
    P.position.set(bulb[0] + .02, bulb[1] - .02, bulb[2]);
    this.scene.add(L, L.target, S, S.target, P);
  }
  quality(high) {
    for (const [l, n] of [[this.moon, high ? 4096 : 2048], [this.moon2, high ? 2048 : 1024]]) {
      l.shadow.mapSize.set(n, n);
      l.shadow.map?.dispose();
      l.shadow.map = null;
      l.shadow.needsUpdate = true;
    }
  }

  sky() {
    const g = new THREE.SphereGeometry(70, 32, 16);
    const m = this.skyMat = new THREE.ShaderMaterial({side: THREE.BackSide, depthWrite: false, uniforms: {uM: {value: new THREE.Vector3(...this.plan.marks.moon)}}, vertexShader: 'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader: `varying vec3 d;uniform vec3 uM;
        float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
        float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);}
        float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*n(p);p=p*2.07+3.1;a*=.5;}return s;}
        void main(){vec3 v=normalize(d);float c=dot(v,uM);
          vec2 p=v.xz/(v.y+.35);float cl=smoothstep(.42,.78,fbm(p*1.7+4.));
          float ang=acos(clamp(c,-1.,1.));float disc=smoothstep(.0215,.0195,ang);
          vec3 q=normalize(cross(uM,vec3(0,1,0))),r=cross(q,uM);vec2 s=vec2(dot(v,q),dot(v,r))*46.;
          float sea=.72+.28*smoothstep(.35,.62,fbm(s*2.2+9.));
          vec3 col=mix(vec3(.0016,.0030,.0062),vec3(.0032,.0050,.0085),smoothstep(.5,0.,v.y));
          float halo=exp(-ang*9.)*.030+exp(-ang*42.)*.10;
          col+=vec3(.55,.75,1.)*halo*(.35+cl);
          col+=vec3(.010,.014,.021)*cl*(.3+1.6*exp(-ang*3.));
          float st=step(.9988,h(floor(v.xz/(v.y+.6)*420.)))*(1.-cl)*smoothstep(.05,.3,v.y);col+=vec3(.035)*st*step(.10,ang);
          col=mix(col,vec3(.80,.90,1.)*.95*sea,disc*(1.-.55*cl));
          gl_FragColor=vec4(col,1.);}`});
    const s = new THREE.Mesh(g, m);
    s.position.set(-8, 0, -12);
    this.scene.add(s);
  }

  // ---- what is drawn on the surfaces
  mark(file, w, h, at, turn, flat, o = {}) {
    const x = typeof file === 'string' ? texture(`dec/${file}`, true) : file;
    x.flipY = true;
    const m = lit(new THREE.MeshStandardMaterial({map: x, transparent: true, depthWrite: false, roughness: .9, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, ...o}));
    const q = new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
    q.position.fromArray(at);
    q.rotation.set(flat ? -Math.PI / 2 : 0, flat ? 0 : turn, flat ? turn : 0);
    q.receiveShadow = true;
    this.ambient(q, [at[0], at[1] - 1, at[2]], 1.2);
    this.scene.add(q);
    return q;
  }
  draw() {
    const {pillar: [px, pz], board, desks} = this.plan.marks, E = Math.PI / 2;
    this.mark('hand', .82, .82, [px + .553, 2.42, pz], E, false);
    this.mark('hands', 1.05, .55, [px + .553, 1.08, pz], E, false);
    this.mark('hopscotch', 1.5, 3.75, [px + 4.1, .006, pz + .1], E, true);
    this.mark('tally', 1.0, .5, [8.394, 1.75, -13.92], -E, false);
    this.chalk = document.createElement('canvas');
    this.chalk.width = 2048; this.chalk.height = 854;
    this.board = new THREE.CanvasTexture(this.chalk);
    this.board.colorSpace = THREE.SRGBColorSpace;
    this.board.anisotropy = 8;
    this.mark(this.board, board[3], board[4], [board[0], board[1], board[2]], 0, false, {roughness: .95});
    // scratched into the wood, where only whoever opens that desk will see it
    const c = this.scratch = document.createElement('canvas');
    c.width = 512; c.height = 256;
    this.scratches = new THREE.CanvasTexture(c);
    this.scratches.colorSpace = THREE.SRGBColorSpace;
    // in the bottom of it, since nobody can stand where the bench is
    const [dx, dz] = desks[SEATS.indexOf(YOURS)], s = this.mark(this.scratches, .44, .22, [dx + .03, .4585, dz + .11], 0, true);
    this.ambient(s, [dx, 0, dz], 1.6, 2.3);       // the eyes of somebody bent over it have time
    // the plan of the class, on the teacher's desk
    const p = this.sheet = document.createElement('canvas');
    p.width = 900; p.height = 1160;
    this.sheetTex = new THREE.CanvasTexture(p);
    this.sheetTex.colorSpace = THREE.SRGBColorSpace;
    const q = this.mark(this.sheetTex, .26, .335, this.plan.marks.plan, 0, true, {transparent: false, color: 0xd8cfb8});
    q.rotation.set(-E, 0, Math.PI + .12);
    this.write();
  }
  /** Everything written in the school, in the language of the moment. */
  write() {
    const hand = '"Reenie Beanie"', R = seeded(7);
    let g = this.chalk.getContext('2d'), W = 2048, H = 854;
    g.clearRect(0, 0, W, H);
    for (let i = 0; i < 26; i++) {      // where it was wiped
      const x = R() * W, y = R() * H, r = 120 + R() * 260, k = g.createRadialGradient(x, y, 0, x, y, r);
      k.addColorStop(0, 'rgba(150,160,155,.045)'); k.addColorStop(1, 'rgba(150,160,155,0)');
      g.fillStyle = k; g.fillRect(0, 0, W, H);
    }
    g.fillStyle = g.strokeStyle = 'rgba(214,214,204,.92)';
    g.font = `132px ${hand}`; g.textAlign = 'center';
    g.fillText(t('board'), W / 2, 140);
    g.lineWidth = 5; g.lineCap = 'round';
    g.beginPath(); g.moveTo(W / 2 - 430, 172); g.quadraticCurveTo(W / 2, 160 + R() * 20, W / 2 + 440, 168); g.stroke();
    g.font = `118px ${hand}`; g.textAlign = 'left';
    NAMES.forEach((n, i) => {
      const x = 170 + Math.floor(i / 4) * 640 + R() * 26, y = 330 + (i % 4) * 150 + R() * 16;
      g.fillStyle = `rgba(214,214,204,${.72 + R() * .22})`;
      g.fillText(n, x, y);
      if (n === YOURS) return;
      const w = g.measureText(n).width;
      g.strokeStyle = `rgba(222,222,212,${.75 + R() * .2})`;
      for (let k = 0; k < 2; k++) { g.lineWidth = 5 + R() * 3; g.beginPath(); g.moveTo(x - 24 - R() * 12, y - 34 + R() * 24); g.quadraticCurveTo(x + w / 2, y - 42 + R() * 30, x + w + 22 + R() * 14, y - 42 + R() * 26); g.stroke(); }
    });
    g.globalCompositeOperation = 'destination-out';     // chalk skips over the grain
    for (let i = 0; i < 26000; i++) { g.fillStyle = `rgba(0,0,0,${R() * .8})`; g.fillRect(R() * W, R() * H, 1 + R() * 2.4, 1 + R() * 2); }
    g.globalCompositeOperation = 'source-over';
    this.board.needsUpdate = true;

    g = this.scratch.getContext('2d');
    g.clearRect(0, 0, 512, 256);
    for (const [c, d] of [['rgba(20,12,7,.9)', 2], ['rgba(196,158,112,.95)', 0]]) {
      g.fillStyle = c; g.font = `128px ${hand}`; g.textAlign = 'center';
      t('scratched').split('\n').forEach((l, i, a) => g.fillText(l, 256 + d, 152 + d + (i - (a.length - 1) / 2) * 84));
    }
    this.scratches.needsUpdate = true;

    g = this.sheet.getContext('2d'); W = 900; H = 1160;
    g.fillStyle = '#cdbf9c'; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 60; i++) { const x = R() * W, y = R() * H, r = 40 + R() * 200, k = g.createRadialGradient(x, y, 0, x, y, r); k.addColorStop(0, `rgba(96,66,28,${R() * .09})`); k.addColorStop(1, 'rgba(96,66,28,0)'); g.fillStyle = k; g.fillRect(0, 0, W, H); }
    g.fillStyle = '#2a2a38'; g.strokeStyle = 'rgba(42,42,56,.85)'; g.textAlign = 'center';
    g.font = '58px "Homemade Apple"'; g.fillText(t('sheet'), W / 2, 130);
    g.lineWidth = 3; g.strokeRect(230, 200, 440, 62);
    g.font = '34px "Homemade Apple"'; g.fillText(t('sheetBoard'), W / 2, 244);
    SEATS.forEach((n, i) => {
      const x = 50 + (i % 4) * 204, y = 380 + Math.floor(i / 4) * 220;
      g.strokeRect(x + R() * 4, y + R() * 4, 188, 120);
      g.font = '33px "Homemade Apple"'; g.fillText(n, x + 94, y + 76);
    });
    this.sheetTex.needsUpdate = true;
  }

  dust() {
    const n = 900, p = new Float32Array(n * 3), a = new Float32Array(n);
    for (let i = 0; i < n * 3; i++) p[i] = Math.random();
    for (let i = 0; i < n; i++) a[i] = Math.random();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('a', new THREE.BufferAttribute(a, 1));
    // motes, lit only where the moon comes through: each one asks the moon's own shadow map
    const m = this.motes = new THREE.ShaderMaterial({transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {uT: {value: 0}, uC: {value: new THREE.Vector3()}, uH: {value: 900}, uA: {value: .5}},
      vertexShader: `attribute float a;uniform float uT,uH;uniform vec3 uC;varying float b;const float L=5.;
        void main(){vec3 d=vec3(sin(a*40.+uT*.11),-.3+.4*sin(a*90.+uT*.07),cos(a*70.+uT*.09))*.012*uT+.03*vec3(sin(uT*.5+a*50.),sin(uT*.4+a*80.),cos(uT*.45+a*20.));
          vec3 q=fract(position+(d-uC)/L)*L-L*.5+uC;vec4 v=viewMatrix*vec4(q,1.);float z=max(-v.z,.02);gl_Position=projectionMatrix*v;
          gl_PointSize=clamp((.0014+.0018*a)*uH/z,1.,5.);b=smoothstep(2.6,1.2,z)*smoothstep(.15,.5,z)*(.3+.7*a);}`,
      fragmentShader: `uniform float uA;varying float b;void main(){float r=length(gl_PointCoord-.5)*2.;gl_FragColor=vec4(vec3(.5,.7,1.)*b*uA*.014*smoothstep(1.,.2,r),1.);}`});
    const s = new THREE.Points(g, m);
    s.frustumCulled = false;
    this.scene.add(s);
  }

  // ---- what is solid
  zone(x, z) {
    for (const k in this.plan.rooms) { const r = this.plan.rooms[k]; if (x >= r[0] && x <= r[1] && z >= r[2] && z <= r[3]) return k; }
    if (x > 1.5 && x < 2) return Math.abs(z - this.doors.store.z) < 1 ? 'store' : 'room';
    if (x < -1.5 && x > -2.1) return 'yard';
    return z < -30 ? 'north' : 'hall';
  }
  /** the boxes in the way at this moment: walls, furniture, and doors that are shut */
  *boxes(sight = false) {
    if (!sight) yield* this.plan.solids;
    else for (const b of this.plan.solids) if (b.tall ?? (b.tall = this.tall(b))) yield b;
    for (const k of ['yard', 'room', 'store', 'north']) {
      const d = this.doors[k];
      if (!this.shut(k)) continue;
      yield d.along === 'z' ? [d.x - .2, d.x + .2, d.z - d.wide / 2, d.z + d.wide / 2] : [d.x - d.wide / 2, d.x + d.wide / 2, d.z - .2, d.z + .2];
    }
  }
  tall([a, b, c, d]) { return !this.plan.marks.desks.some(([x, z]) => x > a && x < b && z > c && z < d) && !(a > 5 && b < 7 && c < -20 && d < -20); }
  /** pushes a circle out of everything solid */
  collide(p, r) {
    for (let k = 0; k < 3; k++) for (const [a, b, c, d] of this.boxes()) {
      const x = Math.max(a, Math.min(b, p.x)), z = Math.max(c, Math.min(d, p.z)), dx = p.x - x, dz = p.z - z, l = Math.hypot(dx, dz);
      if (l >= r) continue;
      if (l > 1e-6) { p.x = x + dx / l * r; p.z = z + dz / l * r; continue; }
      const out = [[p.x - a, -1, 0], [b - p.x, 1, 0], [p.z - c, 0, -1], [d - p.z, 0, 1]].sort((u, v) => u[0] - v[0])[0];
      p.x += out[1] * (out[0] + r); p.z += out[2] * (out[0] + r);
    }
  }
  /** can one point be seen from another, over the desks but not through walls or doors */
  sees(x0, z0, x1, z1, sight = true) {
    const dx = x1 - x0, dz = z1 - z0;
    for (const [a, b, c, d] of this.boxes(sight)) {
      let t0 = 0, t1 = 1, hit = true;
      for (const [o, v, lo, hi] of [[x0, dx, a, b], [z0, dz, c, d]]) {
        if (Math.abs(v) < 1e-9) { if (o < lo || o > hi) hit = false; continue; }
        const p = (lo - o) / v, q = (hi - o) / v;
        t0 = Math.max(t0, Math.min(p, q)); t1 = Math.min(t1, Math.max(p, q));
      }
      if (hit && t0 < t1) return false;
    }
    return true;
  }
  floor(x, z) { const p = this.plan.marks.platform; return x > p[0] && x < p[1] && z > p[2] && z < p[3] ? p[4] : 0; }
}

function seeded(s) { return () => (s = (s * 16807) % 2147483647) / 2147483647; }
