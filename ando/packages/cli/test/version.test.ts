import { execFileSync } from 'node:child_process';
test('ando --version prints the package version', () => {
  const out = execFileSync('node', ['bin/ando.js', '--version'], { cwd: new URL('..', import.meta.url).pathname }).toString().trim();
  expect(out).toMatch(/^\d+\.\d+\.\d+$/);
});
