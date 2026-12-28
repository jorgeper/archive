// The page around the game: menus, mouse, keys, and the first click.
import {Game} from './game.js';
import {language, t} from './text.js';

const $ = id => document.getElementById(id);
const DEV = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || /[?&]dev/.test(location.search);
const screen = id => { for (const s of document.querySelectorAll('.screen')) s.classList.toggle('on', s.id === id); };

let said = '', asked = '';
const ui = {
  think(s) { if (s === said) return; said = s; if (s) $('thought').textContent = s; $('thought').style.opacity = s ? 1 : 0; },
  prompt(s, low) {
    const k = s + low;
    if (k === asked) return;
    asked = k;
    if (s) { $('prompt').innerHTML = '<b>E</b>'; $('prompt').append(s); }
    $('prompt').classList.toggle('low', low);
    $('prompt').style.opacity = s ? 1 : 0;
    $('dot').style.opacity = s && !low ? .8 : 0;
  },
  sheet(c) { $('sheet').classList.toggle('on', !!c); if (c && !$('sheet').contains(c)) $('sheet').append(c); },
  over(on) { $('over').textContent = on ? t('caught') : $('over').textContent; $('over').classList.toggle('on', on); },
  won() { document.body.classList.remove('play'); document.exitPointerLock?.(); screen('won'); },
};

function write() {
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
  for (const b of document.querySelectorAll('[data-lang]')) b.classList.toggle('on', b.dataset.lang === language());
  document.title = t('title');
}

let g = null, dev = null, ready = false;
try { g = new Game($('view'), ui); } catch (e) { $('loading').textContent = t('noGraphics'); throw e; }
write();
$('loading').textContent = t('loading');
if (/[?&]dev/.test(location.search)) window.G = g;

// ---- playing: the mouse belongs to the game, and Esc gives it back
const live = () => g.mode === 'play' || g.mode === 'caught' || (g.mode === 'won');
let paused = true, last = 0, tries = 0, filling = -1e9;
const locked = () => document.pointerLockElement === $('view');
async function grab() {
  if (window.NOLOCK) return;
  try { await $('view').requestPointerLock({unadjustedMovement: !window.PLAINMOUSE}); } catch (e) { if (e.name === 'NotSupportedError') try { await $('view').requestPointerLock(); } catch {} }
}
function fill() {        // the browser gives one favour per click: the mouse is asked for first, the whole screen after
  if (document.fullscreenElement || DEV && !window.FILL) return;
  filling = performance.now();
  document.documentElement.requestFullscreen?.({navigationUI: 'hide'})?.catch(() => {});
}
async function go(first) {
  const me = ++tries, asking = grab();
  await g.audio.c.resume();
  document.body.classList.add('play');
  screen(null);
  first?.();
  paused = false; last = performance.now();
  // after Esc the browser refuses the mouse for about a second: keep asking
  for (let i = 0; i < 7; i++) {
    await (i ? grab() : asking);
    if (window.NOLOCK || me !== tries || dev?.open) return;
    if (!locked()) await new Promise(r => setTimeout(r, 350));
    if (locked()) return fill();
  }
  pause();
}
function pause() {
  if (!live()) return;
  tries++;
  paused = true; g.player.keys = {};
  g.audio.c.suspend();
  document.body.classList.remove('play');
  if (!dev?.open) screen('pause');
}
document.addEventListener('pointerlockchange', () => {
  if (locked() || paused || !live()) return;
  if (performance.now() - filling < 900) { filling = -1e9; grab().then(() => { if (!locked()) pause(); }); } else pause();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && live() && !paused) { document.exitPointerLock?.(); pause(); } });
$('view').addEventListener('webglcontextlost', () => { paused = true; g.audio.c?.suspend(); document.exitPointerLock?.(); screen(null); ui.think(t('lost')); });

addEventListener('mousemove', e => { if (locked() && !paused) g.player.turn(e.movementX, e.movementY, .0021 * 2 ** ((g.settings.mouse - 50) / 22)); });
addEventListener('keydown', e => {
  if (paused || !live() || dev?.open) return;
  if (/^(Arrow|Space|Tab)/.test(e.code)) e.preventDefault();
  if (e.repeat) return;
  g.player.keys[e.code] = true;
  if (e.code === 'KeyE') g.use();
  if (e.code === 'KeyH') g.hints.ask();
  if (e.code === 'Escape' && window.NOLOCK) pause();
});
addEventListener('keyup', e => { delete g.player.keys[e.code]; });
addEventListener('mousedown', e => { if (!paused && live() && !dev?.open) { if (locked() || window.NOLOCK) { if (e.button === 0) g.use(); } else grab(); } });
addEventListener('blur', () => { g.player.keys = {}; });

function frame(now) {
  requestAnimationFrame(frame);
  if (window.HOLD) return;
  const dt = Math.min(.05, (now - last) / 1000);
  last = now;
  if (!ready) return;
  if (!paused) g.frame(dt);
}

// ---- the menus
let from = 'menu';
const settings = where => { from = where; for (const k of ['lang', 'volume', 'brightness', 'mouse', 'quality']) $(k).value = g.settings[k]; screen('settings'); };
for (const k of ['lang', 'volume', 'brightness', 'mouse', 'quality']) $(k).addEventListener(/^(volume|brightness|mouse)$/.test(k) ? 'input' : 'change', e => {
  g.settings[k] = e.target.type === 'range' ? +e.target.value : e.target.value;
  g.apply(); write(); g.draw();
});
for (const b of document.querySelectorAll('[data-lang]')) b.onclick = () => { g.settings.lang = b.dataset.lang; if (ready) g.apply(); write(); if (!ready) { localStorage.setItem('the-count.settings', JSON.stringify(g.settings)); } };
const begin = () => go(() => g.begin());
$('play').onclick = $('again').onclick = begin;
$('resume').onclick = () => go();
$('askHint').onclick = () => go(() => g.hints.ask());
$('toSettings').onclick = () => settings('menu');
$('pauseSettings').onclick = () => settings('pause');
$('back').onclick = () => screen(from);
$('quit').onclick = () => location.reload();

if (DEV) import('./dev.js').then(m => { dev = m.mount(g, {go, pause, screen, live, get paused() { return paused; }}); });
g.load(p => { $('loading').textContent = `${t('loading')} ${Math.round(p * 100)} %`; }).then(() => {
  ready = true;
  g.mode = 'menu';
  g.apply(); write();
  // behind the menu, the corridor
  g.fade = .35; g.fadeTo = .35;
  g.step(.001); g.fade = .35; g.draw();
  $('loading').hidden = true;
  $('play').hidden = $('toSettings').hidden = false;
  $('play').focus({preventScroll: true});
  document.body.dataset.ready = '1';
}, e => { console.error(e); $('loading').textContent = t('failed'); });
requestAnimationFrame(frame);
