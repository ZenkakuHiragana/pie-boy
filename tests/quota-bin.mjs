// quota-axi's bin is found where Node finds the package: in pie-boy's own node_modules
// (a git install) or in the one above it (an npm install).
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jiti } from './support.mjs';

export default async function () {
  const root = mkdtempSync(join(process.env.PI_SCRATCHPAD || process.env.TEMP || '/tmp', 'quota-bin-'));
  const signal = new AbortController().signal;
  /** pie-boy's state/usage.ts in `top`/node_modules/pie-boy, with quota-axi at `quota` if given; its reading. */
  const read = async (top, quota) => {
    const own = join(top, 'node_modules', 'pie-boy', 'state');
    mkdirSync(own, { recursive: true });
    for (const name of ['usage.ts', 'core.ts']) copyFileSync(new URL('../state/' + name, import.meta.url), join(own, name));
    if (quota) {
      mkdirSync(join(quota, 'dist', 'src'), { recursive: true });
      mkdirSync(join(quota, 'dist', 'bin'));
      writeFileSync(join(quota, 'package.json'), JSON.stringify({ name: 'quota-axi', type: 'module', bin: { 'quota-axi': './dist/bin/quota-axi.js' }, exports: { '.': { default: './dist/src/index.js' } } }));
      writeFileSync(join(quota, 'dist', 'src', 'index.js'), 'export {};\n');
      writeFileSync(join(quota, 'dist', 'bin', 'quota-axi.js'), 'process.stderr.write("bin ran with " + process.argv.slice(2, 4).join(" ")); process.exit(1);\n');
    }
    return (await jiti.import(join(own, 'usage.ts'))).readQuota({ id: 'test' }, undefined, root, signal);
  };
  try {
    // Separate folders: Node remembers which package.json files it did not find.
    assert.match((await read(join(root, 'none'))).error, /^quota-axi: .*quota-axi/, 'without quota-axi only the reading fails');
    const ran = { error: 'quota-axi: bin ran with --provider test' };
    assert.deepEqual(await read(join(root, 'npm'), join(root, 'npm', 'node_modules', 'quota-axi')), ran);
    assert.deepEqual(await read(join(root, 'git'), join(root, 'git', 'node_modules', 'pie-boy', 'node_modules', 'quota-axi')), ran);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log('quota-axi bin lookup assertions passed');
}
