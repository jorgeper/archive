// Developer mode, Ctrl+D. Only on this machine or with ?dev in the address. In English, because it is not part of the game.
// It is there so that somebody who finds the game too frightening can still test all of it.
import {goal} from './hints.js';
import {VOICES} from './voices.js';
import {NEXT_COUNT, FIRST_COUNT} from './seeker.js';

const SWITCHES = [
  ['calm', 'No scares', 'The figure is not drawn, and its steps, taps and breathing are not heard. The voice still counts.'],
  ['bright', 'Bright rooms', ''],
  ['god', 'Cannot be caught', 'It gives up when it reaches you. Turns itself off when the page is reloaded.'],
  ['fast', 'Walk fast', '']];

const JUMPS = {
  'Start': g => g.begin(),
  'In the classroom': g => at(g, 3.2, -14.9, -Math.PI / 2, {from: 45}),
  'With the key': g => at(g, 5.6, -16.2, Math.PI, {from: 30, key: 1}),
  'Hidden, last numbers': g => at(g, 7.2, -14.9, -Math.PI / 2, {from: 6, key: 1, hide: 1}),
  'It is at the classroom door': g => { at(g, 7.2, -14.9, -Math.PI / 2, {key: 1, hide: 1}); skip(g, () => g.seeker.where.startsWith('standing')); },
  'It is in the other room: go': g => { at(g, 7.2, -14.9, -Math.PI / 2, {key: 1, hide: 1}); skip(g, () => g.seeker.state === 'busy'); },
  'Chased, at the courtyard door': g => { at(g, -.6, -9, Math.PI / 2, {key: 1}); g.seeker.start(1); g.unlocked = true; g.world.swing('yard', 1, 1, true); skip(g, () => g.seeker.state === 'busy', true); g.seeker.noticed(1.5); },
  'Caught': g => { at(g, 0, -12, 0, {key: 1}); g.after(1.5, () => g.caught()); },
  'The pillar': g => { at(g, -8, -9, Math.PI / 2, {key: 1}); g.seeker.stop(); g.seeker.state = 'search'; }};

function at(g, x, z, yaw, o) {
  g.begin(); g.timers = []; g.fade = 0;
  g.player.place(x, z, yaw);
  g.world.swing('room', 1, 1, true);
  Object.assign(g.seen, {room: true, count: true});
  if (o.key) { g.key = true; g.seen.board = g.seen.sheet = true; g.world.parts.key.visible = false; }
  g.seeker.start(FIRST_COUNT, o.from || FIRST_COUNT);
  if (o.hide) g.hide();
}
/** runs the round forward without drawing or sound, until something is so */
function skip(g, until, alone) {
  const play = g.audio.play, say = g.voice.say, quiet = {stop() {}, set() {}, move() {}};
  const mode = g.hidden;
  g.audio.play = () => quiet;
  g.voice.say = function (w) { return this.parts[w][1]; };
  for (let i = 0; i < 60 * 240 && !until(); i++) {
    if (alone) { g.clock += 1 / 60; g.hidden = true; g.seeker.update(1 / 60); g.hidden = mode; g.world.update(1 / 60, g.player.eye); } else g.step(1 / 60);
  }
  g.audio.play = play; g.voice.say = say;
  if (g.hidden) g.audio.inside(true);
  g.audio.hush(.1, .2);
}

export function mount(g, page) {
  const css = document.createElement('style');
  css.textContent = `#dev{position:fixed;inset:0;display:none;background:rgba(4,6,8,.96);z-index:5;overflow:auto;font:15px/1.45 system-ui,sans-serif;color:#c9d2d8}#dev.on{display:block}#dev>div{width:min(760px,92vw);margin:5vh auto}
    #dev h2{font-size:20px;font-weight:600;margin:0 0 .8em}#dev h3{font-size:14px;font-weight:600;margin:1.6em 0 .5em;color:#8fa0ab}#dev label{display:grid;grid-template-columns:1.7em 1fr;align-items:start;padding:.2em 0;cursor:pointer}#dev small{grid-column:2;color:#8fa0ab}
    #dev .row{display:flex;flex-wrap:wrap;gap:.45em}#dev button{border:1px solid #4b5963;border-radius:4px;padding:.3em .8em}#dev button.on{background:#c9d2d8;color:#0a0d10}#dev table{border-spacing:0 .35em;text-align:left}#dev td{padding-right:.9em;vertical-align:middle}#dev p{max-width:none}
    #badge{position:fixed;left:10px;bottom:8px;font:13px system-ui,sans-serif;color:#8fa0ab;z-index:4;pointer-events:none;text-shadow:0 0 4px #000}`;
  const box = document.createElement('div'), badge = document.createElement('div');
  box.id = 'dev'; badge.id = 'badge';
  box.innerHTML = `<div><h2>Developer mode</h2><p><b>What to do now:</b> <span id="now"></span></p><p><b>What it is doing:</b> <span id="it"></span></p>
    <h3>Switches</h3>${SWITCHES.map(([k, n, d]) => `<label><input type="checkbox" data-switch="${k}"><span>${n}</span>${d && `<small>${d}</small>`}</label>`).join('')}
    <h3>Jump to</h3><div class="row">${Object.keys(JUMPS).map(k => `<button data-jump="${k}">${k}</button>`).join('')}</div>
    <h3>The voice</h3><table>${VOICES.map(v => `<tr><td><button data-voice="${v.id}">${v.en}</button></td><td><button data-hear="${v.id}">Listen</button></td><td><button data-far="${v.id}">Far away</button></td><td><small>${v.note}</small></td></tr>`).join('')}</table>
    <p><small>Listen to it near, and from far away.</small></p>
    <h3></h3><div class="row"><button data-close>Back to the game (Ctrl+D)</button></div></div>`;
  document.head.append(css);
  document.body.append(box, badge);
  const me = {open: false}, $ = s => box.querySelector(s);
  const keep = () => localStorage.setItem('the-count.dev', JSON.stringify(g.dev));
  const label = () => { const on = SWITCHES.filter(([k]) => g.dev[k]).map(s => s[1].toLowerCase()); badge.textContent = on.length ? 'DEV: ' + on.join(' · ') : ''; };
  try { const was = JSON.parse(localStorage.getItem('the-count.dev') || '{}'); for (const [k] of SWITCHES) if (was[k] && k !== 'god') g.setDev(k, true); } catch {}
  label();
  // with the safety on, say when it was needed
  g.ui.spared = () => { badge.textContent = 'DEV: IT WOULD HAVE CAUGHT YOU HERE'; badge.style.color = '#ffd070'; setTimeout(() => { badge.style.color = ''; label(); }, 2500); };
  let crashed = false;
  const crash = m => { if (crashed) return; crashed = true; const e = badge.cloneNode(); e.style.cssText = 'color:#ff7a6a;bottom:28px;white-space:pre-wrap;z-index:9'; e.textContent = 'CRASH: ' + m; document.body.append(e); };
  addEventListener('error', e => crash(e.error?.stack || e.message));
  addEventListener('unhandledrejection', e => crash(e.reason?.stack || e.reason));
  // with no scares on, what it does is written down in place of being heard
  setInterval(() => { if (g.dev.calm && page.live() && !page.paused) badge.textContent = `DEV: no scares · it is ${g.seeker.where} · ${goal(g)[1]}`; }, 400);

  const marks = () => { for (const b of box.querySelectorAll('[data-voice]')) b.classList.toggle('on', b.dataset.voice === g.settings.voice); };
  const open = () => {
    if (!g.seeker) return;
    me.open = true;
    if (page.live()) { page.pause(); document.exitPointerLock?.(); }
    page.screen(null);
    document.body.classList.remove('play');
    for (const i of box.querySelectorAll('[data-switch]')) i.checked = g.dev[i.dataset.switch];
    $('#now').textContent = page.live() ? goal(g)[1] : 'Press Play, or jump somewhere below.';
    $('#it').textContent = page.live() && g.seeker.where || 'nothing yet';
    marks();
    box.classList.add('on');
  };
  const shut = () => { me.open = false; box.classList.remove('on'); label(); };
  const close = () => { shut(); if (page.live()) page.go(); else page.screen(g.mode === 'over' ? 'won' : 'menu'); };
  box.addEventListener('change', e => { const k = e.target.dataset.switch; if (k) { g.setDev(k, e.target.checked); keep(); label(); } });
  box.addEventListener('click', async e => {
    const d = e.target.dataset;
    if (d.jump) { shut(); page.go(() => JUMPS[d.jump](g)); }
    else if (d.voice) { g.settings.voice = d.voice; g.apply(); marks(); }
    else if (d.hear || d.far) {
      await g.audio.c.resume();
      for (const s of sample) s.stop(.1);
      const {buffer, parts} = await hear(d.hear || d.far);
      sample = [5, 4, 3, 2, 1].map((n, i) => g.audio.play(buffer, {from: parts[n][0], long: parts[n][1], delay: i * 1.5, vol: d.far ? .35 : .9, low: d.far ? 3000 : 0}));
    } else if ('close' in d) close();
  });
  let sample = [];
  const hear = async id => { const k = `${id}-${g.settings.lang}`, [buffer, parts] = await (g.voice.cache[k] ??= Promise.all([g.audio.fetch(`assets/voice/${k}.mp3`), fetch(`assets/voice/${k}.json`).then(r => r.json())])); return {buffer, parts}; };
  addEventListener('keydown', e => {
    if (e.code === 'KeyD' && (e.ctrlKey || e.metaKey) && !e.altKey) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) me.open ? close() : open(); }
    else if (me.open) { e.stopImmediatePropagation(); if (e.code === 'Escape') close(); }
  }, true);
  me.jumps = JUMPS; me.skip = skip;
  if (window.G) window.D = me;
  return me;
}
