// A small static server to run the game here: node tools/serve.mjs [port]. The game itself needs no server code.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg', '.ttf': 'font/ttf', '.md': 'text/plain; charset=utf-8'};

export function serve(port = 0) {
  const s = http.createServer((q, r) => {
    let f = path.normalize(path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname)));
    if (!f.startsWith(root)) { r.writeHead(403); return r.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    fs.readFile(f, (e, b) => {
      if (e) { r.writeHead(404); return r.end(); }
      r.writeHead(200, {'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache'});
      r.end(b);
    });
  });
  return new Promise((ok, no) => { s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s)); });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const s = await serve(+(process.argv[2] || 5610));
  console.log(`http://localhost:${s.address().port}`);
}
