// The real start, as a person has it: no ?dev, the mouse taken and the whole screen, then Esc and back.
import {check} from '../drive.mjs';

await Promise.all([check('taking the mouse does not turn the player', {lock: true}, async ({page}, ok) => {
  const b = await page.locator('#play').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.click(x, y);
  await page.waitForTimeout(1500);
  const look = () => page.evaluate(() => [G.player.yaw, G.player.pitch]);
  let [yaw, pitch] = await look();
  ok(Math.abs(yaw) < .01 && Math.abs(pitch) < .01, `it looks elsewhere before the mouse has moved: ${yaw}, ${pitch}`);
  for (let i = 1; i <= 10; i++) { await page.mouse.move(x + i * 50, y); await page.waitForTimeout(16); }
  [yaw, pitch] = await look();
  ok(yaw < -.8 && yaw > -1.2 && Math.abs(pitch) < .01, `the mouse does not turn it as it should: ${yaw}, ${pitch}`);
}),
check('the real start: mouse, full screen, Esc and back', {dev: false, lock: true}, async ({page}, ok) => {
  await page.evaluate(() => { window.FILL = 1; });
  await page.click('#play');
  await page.waitForTimeout(1800);
  const s = () => page.evaluate(() => ({lock: document.pointerLockElement?.id, full: !!document.fullscreenElement, menu: document.querySelector('.screen.on')?.id, G: typeof window.G}));
  let a = await s();
  ok(a.lock === 'view', `the mouse is not taken: ${JSON.stringify(a)}`);
  ok(a.full, 'it is not on the whole screen');
  ok(!a.menu, `the menu ${a.menu} is still there`);
  ok(a.G === 'undefined', 'the game can be reached from the console without ?dev');
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForTimeout(400);
  a = await s();
  ok(a.menu === 'pause', `letting the mouse go does not pause: ${JSON.stringify(a)}`);
  await page.click('#resume');
  await page.waitForTimeout(2600);
  a = await s();
  ok(a.lock === 'view' && !a.menu, `it does not go on after Esc: ${JSON.stringify(a)}`);
})]);
