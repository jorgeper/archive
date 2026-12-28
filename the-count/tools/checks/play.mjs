// Plays the round from the start to the pillar, on the game's own clock, and looks at what happens on the way.
import {check} from '../drive.mjs';

await check('a whole round, from the start to the pillar', {}, async ({page, forward, begin, walk}, ok) => {
  const go = f => page.evaluate(f);
  await begin();
  ok((await forward(12, 'g.seeker.state === "count"')).done, 'the count does not start');
  const still = await go(() => { const p = G.figure.root.position; return [p.x, p.z]; });
  await forward(12);
  ok(JSON.stringify(still) === await go(() => { const p = G.figure.root.position; return JSON.stringify([p.x, p.z]); }), 'it moves while it counts');
  // the courtyard door, without the key
  await go(() => { G.player.place(-.6, -9, Math.PI / 2); G.step(1 / 60); G.use(); G.step(1 / 60); });
  ok(await go(() => !G.unlocked && G.world.shut('yard')), 'the courtyard door opens without the key');
  // the key: from the aisle, where there is room to stand
  await go(() => { G.world.swing('room', 1, 1, true); });
  const lid = await go(() => { const [x, z] = G.world.plan.marks.desks[6]; G.player.place(x + .62, z + .05, Math.PI / 2, -.95); for (let i = 0; i < 3; i++) G.step(1 / 60); const a = G.aim(); a?.use(); return [a?.text, [...G.opened]]; });
  ok(lid[0] === 'lift' && lid[1].includes(6), `Vidal's desk does not open: ${JSON.stringify(lid)}`);
  await forward(1.5);
  const took = await go(() => { const a = G.aim(); a?.use(); return [a?.text, G.key]; });
  ok(took[1], `the key cannot be taken: ${JSON.stringify(took)}`);
  // the wardrobe
  const hid = await go(() => { G.player.place(6.9, -14.9, -Math.PI / 2, 0); G.step(1 / 60); const a = G.aim(); a?.use(); return a?.text; });
  await forward(4, 'g.hidden && !g.player.busy');
  ok(await go(() => G.hidden), `cannot hide: ${hid}`);
  const said = await go(() => { const v = G.voice, was = v.say; window.SAID = []; v.say = function (w, ...a) { if (typeof w === 'number') SAID.push(w); return was.call(this, w, ...a); }; return G.seeker.n; });
  // from here it comes looking, and never into this room
  const trip = await go(() => {
    const log = [], zones = new Set(); let last = '', near = 99, seen = 0;
    for (let i = 0; i < 60 * 200; i++) {
      G.step(1 / 60);
      const p = G.figure.root.position;
      if (G.seeker.state !== 'count') { zones.add(G.world.zone(p.x, p.z)); near = Math.min(near, Math.hypot(p.x - G.player.pos.x, p.z - G.player.pos.z)); }
      if (G.seeker.where !== last) log.push([(i / 60).toFixed(0), last = G.seeker.where]);
      if (G.mode !== 'play') return {log, zones: [...zones], near, mode: G.mode, took: i / 60};
      if (G.seeker.state === 'busy') { if (++seen > 60) return {log, zones: [...zones], near, mode: G.mode, busy: 1, took: i / 60}; }
    }
    return {log, zones: [...zones], near, mode: G.mode, took: 200};
  });
  if (process.env.SAY) console.log(trip.log.map(l => l.join(' s ')).join('\n'));
  ok(trip.busy, 'it never goes away into the other room, so there is no moment to leave');
  const count = await go(() => SAID);
  ok(count.at(-1) === 1 && count.every((n, i) => !i || n < count[i - 1]), `the count does not go down to one: ${count}`);
  ok(trip.took < 55, `an early hider waits ${trip.took.toFixed(0)} s in the wardrobe`);
  if (process.env.SAY) console.log(`      hid at ${said}, then heard ${count}; ${trip.took.toFixed(0)} s until the way is clear`);
  ok(!trip.zones.includes('room'), 'it comes into the room the player hides in');
  // out, and to the pillar, on foot
  await go(() => G.use()); await forward(4, '!g.hidden && !g.player.busy');
  const steps = [await walk(3, -14.9, {run: false}), await walk(0, -14.9, {run: false}), await walk(-.7, -9, {run: false})];
  await go(() => { G.player.yaw = Math.PI / 2; G.player.pitch = 0; G.step(1 / 60); G.use(); });
  await forward(3, 'g.world.doors.yard.angle > 1');
  ok(await go(() => G.unlocked), `the courtyard door does not open with the key: ${JSON.stringify(steps)}`);
  steps.push(await walk(-3, -9), await walk(-12, -9));
  ok(await go(() => G.mode === 'won'), `the pillar does not end the round: ${JSON.stringify(steps)}`);
  ok((await forward(25, 'g.mode === "over"')).done, 'the ending does not finish');
  ok(await page.locator('#won.on').count(), 'there is no end screen');
});
