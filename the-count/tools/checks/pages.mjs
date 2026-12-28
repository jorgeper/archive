// The menus in both languages and at phone width, developer mode and who may open it, and how long a frame takes.
import {check} from '../drive.mjs';

await Promise.all([
  check('menus in Spanish, phone width, no developer mode away from this machine', {dev: false, lang: 'es', size: [390, 844]}, async ({page, url}, ok) => {
    ok(await page.textContent('#play') === 'Jugar', `Play is "${await page.textContent('#play')}"`);
    const wide = async () => page.evaluate(() => [...document.querySelectorAll('.screen.on *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > innerWidth + 1); }).map(e => e.id || e.tagName));
    ok(!(await wide()).length, `the menu is wider than a phone: ${await wide()}`);
    await page.click('#toSettings');
    ok(!(await wide()).length, `the settings are wider than a phone: ${await wide()}`);
    await page.selectOption('#lang', 'en');
    ok(await page.textContent('#back') === 'Back', 'the language does not change');
    // the same page by another name is not this machine
    await page.goto(url.replace('localhost', 'the-count.localhost'));
    await page.waitForFunction(() => document.body.dataset.ready, null, {timeout: 40000});
    await page.keyboard.press('Control+KeyD');
    ok(!await page.locator('#dev').count(), 'developer mode opens away from this machine without ?dev');
  }),
  check('developer mode: opens, every jump works', {}, async ({page, forward}, ok) => {
    await page.keyboard.press('Control+KeyD');
    ok(await page.locator('#dev.on').count(), 'Ctrl+D does not open it');
    for (const j of await page.evaluate(() => Object.keys(D.jumps))) {
      const r = await page.evaluate(k => { try { window.HOLD = true; D.jumps[k](G); for (let i = 0; i < 120; i++) G.step(1 / 60); return G.mode; } catch (e) { return e.stack; } }, j);
      ok(/^(play|caught|won)$/.test(r), `the jump "${j}": ${r}`);
    }
    await page.evaluate(() => { G.setDev('god', true); G.setDev('calm', true); D.jumps['With the key'](G); G.player.place(0, -12, 0); });
    const f = await forward(130, 'g.mode !== "play"');
    ok(!f.done, 'it catches somebody who cannot be caught');
    ok(await page.evaluate(() => !G.figure.root.visible), 'the figure is drawn with "no scares" on');
  })]);
const ms = {};
await check('a frame is quick enough', {size: [1920, 1080]}, async ({page, begin}, ok) => {
  await begin();
  for (const [name, x, z, yaw] of [['corridor', 0, -1.5, 0], ['classroom', 2.7, -14.6, -.6], ['courtyard', -2.8, -9, 1.57]]) ms[name] = await page.evaluate(([x, z, yaw]) => {
    G.player.place(x, z, yaw); G.seeker.show(true); G.step(1 / 60);
    const gl = G.renderer.getContext(), b = new Uint8Array(4), done = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
    const run = () => { const t = performance.now(); for (let i = 0; i < 40; i++) G.frame(1 / 60); done(); return (performance.now() - t) / 40; };
    run(); return Math.min(run(), run(), run());
  }, [x, z, yaw]);
  console.log('      ' + Object.entries(ms).map(([k, v]) => `${k} ${v.toFixed(1)} ms`).join(', '));
  ok(Math.max(...Object.values(ms)) < 14, 'slower than 14 ms');
});
