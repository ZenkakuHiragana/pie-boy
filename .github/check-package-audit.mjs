import { readFileSync } from 'node:fs';

// npm reports both the advisory and its dependants. Allow only the observed
// chain: quota-axi uses the encoder, not the affected decoder.
// Remove this exception after https://github.com/kunchenguid/quota-axi/pull/326 ships.
const advisory = 'https://github.com/advisories/GHSA-p95v-992w-h6c3';
const toon = '@toon-format/toon';

function onlyKnownAdvisory(findings) {
  const via = findings[toon]?.via;
  const inherits = (name, from) => {
    const causes = findings[name]?.via;
    return Array.isArray(causes) && causes.length === 1 && causes[0] === from;
  };
  return Object.keys(findings).length === 3
    && Array.isArray(via) && via.length === 1
    && via[0]?.name === toon && via[0].url === advisory && via[0].severity === 'high'
    && inherits('quota-axi', toon) && inherits('pie-boy', 'quota-axi');
}

const report = JSON.parse(readFileSync(0, 'utf8'));
const findings = report.vulnerabilities;
const total = report.metadata?.vulnerabilities?.total;
if (report.error || report.auditReportVersion !== 2 || !findings || Array.isArray(findings)
    || typeof findings !== 'object' || total !== Object.keys(findings).length) {
  throw new Error('npm audit did not return a complete v2 report');
}

const status = process.argv[2];
if (status === '0' && total === 0) {
  console.log('No vulnerabilities in the clean install.');
} else if (status === '1' && onlyKnownAdvisory(findings)) {
  console.log('::warning::Known TOON decoder advisory via quota-axi: ' + advisory);
} else {
  console.error('npm audit exited with status', status, 'and reported:', JSON.stringify(findings, null, 2));
  process.exitCode = 1;
}
