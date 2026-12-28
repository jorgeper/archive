// Caught in the open: no fright in the picture, and the round starts again quickly with the key kept.
import {check} from '../drive.mjs';

await check('caught, and quickly back', {}, async ({page, forward, begin}, ok) => {
  await begin();
  await page.evaluate(() => { D.jumps['With the key'](G); G.player.place(0, -12, 0); });
  const c = await forward(150, 'g.mode === "caught"');
  ok(c.done, `standing in the corridor is safe: ${JSON.stringify(c)}`);
  const far = await page.evaluate(() => G.seeker.distance);
  ok(far < 1.5, `caught from ${far.toFixed(1)} m away`);
  const back = await forward(10, 'g.mode === "play"');
  ok(back.done && back.took < 6, `it takes ${back.took} s to play again`);
  ok(await page.evaluate(() => G.key), 'the key is lost');
  const count = await forward(8, 'g.seeker.state === "count"');
  ok(count.done, 'it does not count again');
  // somebody in the classroom, but not hidden, is found as well
  await page.evaluate(() => { D.jumps['With the key'](G); G.player.place(4.9, -14.6, 1.4); });
  ok((await forward(150, 'g.mode === "caught"')).done, 'standing in the middle of the classroom is safe');
  // hiding while it runs after somebody stops it at the door
  await page.evaluate(() => { D.jumps['With the key'](G); G.seeker.start(1); G.player.place(4.9, -14.6, 1.4); });
  ok((await forward(90, 'g.seeker.state === "chase"')).done, 'it does not chase');
  await page.evaluate(() => { G.player.place(6.9, -14.9, -Math.PI / 2); G.hide(); });
  const zones = await page.evaluate(() => { const z = new Set(); for (let i = 0; i < 60 * 40; i++) { G.step(1 / 60); if (G.hidden && G.seeker.shown) z.add(G.world.zone(G.seeker.pos.x, G.seeker.pos.z)); } return [...z, G.mode]; });
  ok(!zones.includes('room') && zones.includes('play'), `hiding does not stop it: ${zones}`);
});
