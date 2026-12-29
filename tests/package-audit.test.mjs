import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(new URL('../.github/check-package-audit.mjs', import.meta.url));
const decoder = {
  name: '@toon-format/toon', severity: 'high',
  url: 'https://github.com/advisories/GHSA-p95v-992w-h6c3',
};
const known = {
  'pie-boy': { via: ['quota-axi'] },
  'quota-axi': { via: ['@toon-format/toon'] },
  '@toon-format/toon': { via: [decoder] },
};

function audit(status, findings) {
  const report = {
    auditReportVersion: 2, vulnerabilities: findings,
    metadata: { vulnerabilities: { total: Object.keys(findings).length } },
  };
  return spawnSync(process.execPath, [check, String(status)], { input: JSON.stringify(report), encoding: 'utf8' });
}

test('package-audit: Warn on the known decoder advisory and stop warning after a fix', () => {
  const before = audit(1, known);
  assert.equal(before.status, 0, before.stderr);
  assert.match(before.stdout, /::warning::.*GHSA-p95v-992w-h6c3/);
  const fixed = audit(0, {});
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.doesNotMatch(fixed.stdout, /::warning::/);
});

test('package-audit: A second advisory fails even when the same three packages are listed', () => {
  const another = { ...decoder, url: 'https://example.org/another' };
  const result = audit(1, { ...known, '@toon-format/toon': { via: [decoder, another] } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /example.org\/another/);
});

test('package-audit: A failed audit is not a clean install', () => {
  assert.equal(audit(1, {}).status, 1);
  const error = spawnSync(process.execPath, [check, '1'], { input: '{"error":{"code":"E503"}}' });
  assert.equal(error.status, 1);
});
