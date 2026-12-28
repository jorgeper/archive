// Where it is, by ear: louder on the side it is on, fainter far away and behind walls. Measured on the game's own output.
import {check} from '../drive.mjs';

await check('the voice can be placed by ear', {}, async ({page}, ok) => {
  await page.evaluate(() => { document.querySelector('#play').click(); });
  await page.waitForFunction(() => G.mode === 'play');
  const r = await page.evaluate(async () => {
    window.HOLD = true;
    G.seeker.stop(); G.timers = []; G.audio.silence();
    const c = G.audio.c, split = c.createChannelSplitter(2), L = c.createAnalyser(), R = c.createAnalyser();
    L.fftSize = R.fftSize = 2048; G.audio.out.connect(split); split.connect(L, 0); split.connect(R, 1);
    const wait = ms => new Promise(r => setTimeout(r, ms)), a = new Float32Array(2048);
    const e = n => { n.getFloatTimeDomainData(a); return a.reduce((s, x) => s + x * x, 0); };
    const hear = async (x, z, yaw, at) => {
      G.player.place(x, z, yaw); for (let i = 0; i < 90; i++) G.step(1 / 60);
      await wait(350);
      const d = G.voice.say(7, at);
      let l = 0, r = 0;
      for (let t = 0; t < d * 1000 + 200; t += 25) { await wait(25); l += e(L); r += e(R); }
      G.voice.hush(.01); await wait(700);
      return [Math.sqrt(l), Math.sqrt(r)];
    };
    const mouth = {x: -13.6, y: 2.2, z: -9};
    return {
      left: await hear(0, -9, 0, mouth), right: await hear(0, -9, Math.PI, mouth),           // the courtyard is to the west
      room: await hear(6.5, -17, 0, mouth), yard: await hear(-9, -9, Math.PI / 2, mouth)};
  });
  const sum = v => Math.hypot(...v), f = v => v.map(x => x.toFixed(2)).join('/');
  if (process.env.SAY) console.log(JSON.stringify(r));
  ok(sum(r.left) > .02, `the count is not heard in the corridor: ${f(r.left)}`);
  ok(r.left[0] > r.left[1] * 1.15, `facing north it should be on the left: ${f(r.left)}`);
  ok(r.right[1] > r.right[0] * 1.15, `facing south it should be on the right: ${f(r.right)}`);
  ok(sum(r.room) > .01, `the count is not heard in the classroom: ${f(r.room)}`);
  ok(sum(r.room) < sum(r.left), `the classroom is not fainter than the corridor: ${f(r.room)}`);
  ok(sum(r.yard) > sum(r.left) * 1.4, `the courtyard is not louder: ${f(r.yard)}`);
});
