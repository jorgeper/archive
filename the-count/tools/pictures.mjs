// Pictures of the game from set places: node tools/pictures.mjs <folder> [name ...]. For looking at, not a check.
import {open} from './drive.mjs';
import fs from 'node:fs';

const [folder, ...only] = process.argv.slice(2);
fs.mkdirSync(folder, {recursive: true});
const E = Math.PI / 2;
// x, z, yaw, pitch, and anything else to do first
const PLACES = {
  corridor: [0, -1.5, 0, -.03], corridor2: [-.3, -11, -.25, -.05], back: [0, -28.5, Math.PI, -.03], yarddoor: [.4, -8.1, 1.9, 0],
  room: [2.7, -14.6, -.62, -.08], room2: [7.2, -14.6, .75, -.08], board: [4.9, -18.6, 0, .05], desks: [5.6, -17, 0, -.75], sheet: [6, -20, 0, -.75],
  wardrobe: [5.4, -14.9, -E, -.05], inside: [0, 0, 0, 0, g => { g.player.place(7.2, -14.9, -Math.PI / 2); g.world.swing('room', 1, 1, true); g.hide(); }],
  passing: [0, 0, 0, 0, g => { g.player.place(7.2, -14.9, -Math.PI / 2); g.world.swing('room', 1, 1, true); g.hide(); g.seeker.show(true); g.figure.place(.45, -14.9, Math.PI / 2); g.figure.want.stoop = .5; g.figure.want.tilt = .8; g.figure.want.hold = 1; g.figure.pose.side = g.figure.want.side = 1; g.figure.hand.set(1.6, 1.78, -14.4); }],
  key: [5.6, -16.9, 0, -.8, g => { g.world.lift(6, true, true); }],
  yard: [-2.6, -9, E, .02, g => g.world.swing('yard', 1, 1, true)], pillar: [-9.4, -8.2, 1.3, .1], yard2: [-18, -3, -2.2, .02],
  counting: [-4, -5.5, 1.2, 0, g => g.seeker.start(50)],
  figure: [0, -14, 0, 0, g => { g.seeker.show(true); g.figure.place(.2, -23, 0); g.figure.pose.skip = g.figure.want.skip = 1; g.figure.speed = 1.8; }],
  figurebright: [0, -14, 0, 0, g => { g.setDev('bright', true); g.seeker.show(true); g.figure.place(.2, -18, 0); }],
};
const g = await open({size: [1280, 720]});
for (const k of only.length ? only : Object.keys(PLACES)) {
  const [x, z, yaw, pitch, first] = PLACES[k];
  await g.page.evaluate(([x, z, yaw, pitch, first]) => {
    window.HOLD = true;
    document.querySelector('.screen.on')?.classList.remove('on');
    G.setDev('bright', false);
    G.reset(); G.fade = G.fadeTo = 0; G.seeker.stop();
    G.player.place(x, z, yaw, pitch);
    if (first) new Function('g', `(${first})(g)`)(G);
    G.iris = G.zone === 'yard' ? 2.6 : 11;
    for (let i = 0; i < (first ? 180 : 3); i++) { G.figure.speed && (G.figure.phase += 0); G.step(1 / 60); }
  }, [x, z, yaw, pitch, first?.toString()]);
  await g.shot(`${folder}/${k}.png`);
}
if (g.errors.length) console.log(g.errors.join('\n'));
await g.close();
