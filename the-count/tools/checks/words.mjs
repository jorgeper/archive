// Every voice has every number and every line, in both languages. No text is missing in either language.
import fs from 'node:fs';
globalThis.document = {documentElement: {}};
import {VOICES, LINES} from '../../src/voices.js';

const wrong = [];
for (const {id} of VOICES) for (const l of ['es', 'en']) {
  const f = `assets/voice/${id}-${l}`, p = JSON.parse(fs.readFileSync(f + '.json'));
  if (!fs.existsSync(f + '.mp3')) wrong.push(`${f}.mp3 is not there`);
  for (const k of [...Array.from({length: 50}, (_, i) => i + 1), ...LINES]) if (!p[k] || !(p[k][1] > .15 && p[k][1] < 7)) wrong.push(`${id}-${l} has no good "${k}": ${p[k]}`);
}
const src = fs.readdirSync('src').filter(f => f.endsWith('.js')).map(f => fs.readFileSync('src/' + f, 'utf8')).join('\n') + fs.readFileSync('index.html', 'utf8');
const {t, speak} = await import('../../src/text.js');
const used = new Set([...src.matchAll(/\bt\('(\w+)'\)/g), ...src.matchAll(/data-t="(\w+)"/g), ...src.matchAll(/\btext: '(\w+)'/g)].map(m => m[1]));
for (const l of ['es', 'en']) { speak(l); for (const k of used) { let s; try { s = t(k); } catch {} if (!s || s === k) wrong.push(`no text "${k}" in ${l}`); } }
const {SOUNDS} = await import('../../src/sounds.js');
for (const k in SOUNDS) if (!fs.existsSync(`assets/snd/${k}.mp3`)) wrong.push(`no sound ${k}`);
for (const m of src.matchAll(/(?:play|loop)\('(\w+)'(?: \+)?/g)) if (!SOUNDS[m[1]] && !SOUNDS[m[1] + '0']) wrong.push(`the sound "${m[1]}" is used and does not exist`);
console.log(`${wrong.length ? 'WRONG' : 'ok   '} every number, line, text and sound is there` + wrong.map(w => '\n      ' + w).join(''));
process.exitCode = wrong.length ? 1 : 0;
