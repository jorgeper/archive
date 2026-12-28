// Opens the real game in Chrome, on a port of its own, for the checks and for taking pictures.
import {chromium} from 'playwright-core';
import {serve} from './serve.mjs';

export async function open({dev = true, lock = false, size = [1280, 720], lang = 'en', settings = {}} = {}) {
  const server = await serve(), url = process.env.URL || `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch({channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu', '--autoplay-policy=no-user-gesture-required', '--mute-audio']});
  const page = await (await browser.newContext({viewport: {width: size[0], height: size[1]}})).newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.stack.slice(0, 600)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 400)); });
  page.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  // PLAINMOUSE: raw movement would come from the hand of whoever is using this computer, even into a hidden browser
  await page.addInitScript(([lock, s]) => { window.PLAINMOUSE = 1; if (!lock) window.NOLOCK = 1; if (!localStorage.getItem('the-count.settings')) localStorage.setItem('the-count.settings', JSON.stringify(s)); }, [lock, {lang, ...settings}]);
  await page.goto(url + (dev ? '?dev' : ''));
  await page.waitForFunction(() => document.body.dataset.ready || /could not|No se ha/.test(document.querySelector('#loading').textContent), null, {timeout: 40000});
  if (!await page.evaluate(() => document.body.dataset.ready)) { errors.push('did not load'); }
  const close = async () => { await browser.close(); server.close(); };
  /** plays on without waiting: the game's own clock, no drawing. Stops early when until() is true, and says so */
  const forward = (seconds, until = 'false', keys = {}) => page.evaluate(([s, u, k]) => {
    const test = new Function('g', `return (${u})`);
    window.HOLD = true;
    Object.assign(G.player.keys, k);
    let n = 0, done = false;
    for (; n < s * 60; n++) { if (test(G)) { done = true; break; } G.step(1 / 60); }
    for (const q in k) delete G.player.keys[q];
    return {done, took: +(n / 60).toFixed(1), state: G.seeker.state, mode: G.mode};
  }, [seconds, until, keys]);
  /** presses Play and holds the clock at the first moment of the round */
  const begin = async () => { await page.evaluate(() => { window.HOLD = true; document.querySelector('#play').click(); }); await page.waitForFunction(() => G.mode === 'play'); };
  /** walks the player to a place, as somebody with the keys would */
  const walk = (x, z, {run = true, s = 14} = {}) => page.evaluate(([x, z, run, s]) => {
    for (let i = 0; i < s * 60; i++) {
      const p = G.player.pos;
      if (Math.hypot(x - p.x, z - p.z) < .25 || G.mode !== 'play') break;
      G.player.yaw = Math.atan2(p.x - x, p.z - z); G.player.keys = {KeyW: true, ShiftLeft: run};
      G.step(1 / 60);
    }
    G.player.keys = {};
    return `${G.player.pos.x.toFixed(1)},${G.player.pos.z.toFixed(1)} ${G.mode} ${G.seeker.state}`;
  }, [x, z, run, s]);
  const shot = async file => { await page.evaluate(() => { window.HOLD = true; G.draw(); }); await page.screenshot({path: file}); };
  return {page, browser, errors, close, forward, begin, walk, shot, url};
}

/** a check: says what is wrong, and fails when something is */
export async function check(name, options, body) {
  const t = Date.now(), wrong = [];
  let g;
  try {
    g = await open(options);
    await body(g, (ok, what) => { if (!ok) wrong.push(what); });
    wrong.push(...g.errors);
  } catch (e) { wrong.push(e.message.slice(0, 500)); } finally { await g?.close(); }
  console.log(`${wrong.length ? 'WRONG' : 'ok   '} ${name} (${((Date.now() - t) / 1000).toFixed(0)} s)` + wrong.map(w => `\n      ${w}`).join(''));
  if (wrong.length) process.exitCode = 1;
}
