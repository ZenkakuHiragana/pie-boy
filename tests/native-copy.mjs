// native-copy.ts: on Windows a package's files are copied to a folder named by the
// package and a hash of the files, the same files find that folder again, changed
// files make a new one and the package's old copy that no process has loaded goes, as
// does a copy of a package no longer used; another package's copies and a partial copy
// of a running process stay, and a partial copy of an ended process goes. Elsewhere the package's own folder is used. The files
// are real, in a scratch folder; no native module is loaded.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './support.mjs';

export default async function () {
  const { nativeCopy } = await load('features/native-copy.ts');
  const scratch = mkdtempSync(join(process.env.PI_SCRATCHPAD, 'native-copy-'));
  try {
    const source = join(scratch, 'package');
    const root = join(scratch, 'native');
    const write = (path, text) => { mkdirSync(join(source, path, '..'), { recursive: true }); writeFileSync(join(source, path), text); };
    write('package.json', '{}');
    write('lib/index.js', 'one');
    write('dist/a.node', 'binary');
    write('docs/README.md', 'not copied');

    assert.equal(await nativeCopy('pkg', source, ['package.json', 'lib', 'dist'], root, 'linux'), source);
    assert.ok(!existsSync(root));

    const first = await nativeCopy('pkg', source, ['package.json', 'lib', 'dist', 'missing'], root, 'win32');
    assert.match(first, /pkg-[0-9a-f]{16}$/);
    assert.equal(readFileSync(join(first, 'lib/index.js'), 'utf8'), 'one');
    assert.equal(readFileSync(join(first, 'dist/a.node'), 'utf8'), 'binary');
    assert.ok(!existsSync(join(first, 'docs')));
    assert.equal(await nativeCopy('pkg', source, ['package.json', 'lib', 'dist'], root, 'win32'), first);

    mkdirSync(join(root, 'node-pty-0000000000000000'), { recursive: true });
    mkdirSync(join(root, 'discordjs-opus-0000000000000000', 'build'), { recursive: true });
    writeFileSync(join(root, 'discordjs-opus-0000000000000000', 'build', 'opus.node'), 'binary');
    const running = '.pkg-1111111111111111.' + process.pid + '.abcdef01';
    const ended = '.pkg-2222222222222222.999999999.abcdef01';
    mkdirSync(join(root, running));
    mkdirSync(join(root, ended));
    write('lib/index.js', 'two');
    const second = await nativeCopy('pkg', source, ['package.json', 'lib', 'dist'], root, 'win32');
    assert.notEqual(second, first);
    assert.equal(readFileSync(join(second, 'lib/index.js'), 'utf8'), 'two');
    assert.deepEqual(readdirSync(root).sort(), [running, second.slice(root.length + 1), 'node-pty-0000000000000000'].sort());
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
