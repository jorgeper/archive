// Runs every check: npm run check. Each opens the real game in Chrome, on a port of its own. About half a minute.
import {spawn} from 'node:child_process';
import fs from 'node:fs';

const files = process.argv[2] ? process.argv.slice(2).map(f => f + '.mjs') : fs.readdirSync('tools/checks');
// the one that measures time goes by itself, after the others
const run = f => new Promise(r => spawn(process.execPath, ['tools/checks/' + f], {stdio: 'inherit'}).on('exit', c => r(c)));
const codes = await Promise.all(files.filter(f => f !== 'pages.mjs').map(run));
for (const f of files.filter(f => f === 'pages.mjs')) codes.push(await run(f));
const bad = codes.filter(Boolean).length;
console.log(bad ? `${bad} of ${codes.length} went wrong` : 'all right');
process.exitCode = bad ? 1 : 0;
