// Run with: node --test scripts/audit-not-affected.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  clearedPackages,
  invalidNotAffected,
  isAuditReport,
} from './audit-not-affected.mjs';

const ID = 'GHSA-2222-3333-4444';
const OTHER = 'GHSA-5555-6666-7777';
const advisory = (id) => ({ url: `https://github.com/advisories/${id}` });
const entry = (over = {}) => ({
  package: 'parser',
  advisoryId: ID,
  versions: ['3.1.1'],
  reason: 'It has no binary parser.',
  reviewedBy: 'reviewer',
  ...over,
});

// parser has the advisory; tool depends on it, and cli on tool.
const report = (via = [advisory(ID)]) => ({
  parser: { via, nodes: ['node_modules/parser'] },
  tool: { via: ['parser'], nodes: ['node_modules/tool'] },
  cli: { via: ['tool', 'parser'], nodes: ['node_modules/cli'] },
});
const lock = (version) => ({ 'node_modules/parser': { version } });
const cleared = (...args) => [...clearedPackages(...args)].sort();

test('clears the package not affected and those reported because of it', () => {
  assert.deepEqual(cleared(report(), lock('3.1.1'), [entry()]), [
    'cli',
    'parser',
    'tool',
  ]);
});

test('clears nothing without an entry, or for another version installed', () => {
  assert.deepEqual(cleared(report(), lock('3.1.1'), []), []);
  assert.deepEqual(cleared(report(), lock('3.1.2'), [entry()]), []);
  assert.deepEqual(cleared(report(), {}, [entry()]), []);
});

test('clears nothing when another copy of the package is installed too', () => {
  const twice = report();
  twice.parser.nodes.push('node_modules/tool/node_modules/parser');
  const installed = {
    ...lock('3.1.1'),
    'node_modules/tool/node_modules/parser': { version: '3.0.0' },
  };
  assert.deepEqual(cleared(twice, installed, [entry()]), []);
});

test('clears nothing for another advisory on the same package', () => {
  const both = report([advisory(ID), advisory(OTHER)]);
  assert.deepEqual(cleared(both, lock('3.1.1'), [entry()]), []);
  assert.deepEqual(
    cleared(report([advisory(OTHER)]), lock('3.1.1'), [entry()]),
    [],
  );
});

test('clears nothing of another package under the same advisory, whatever its version', () => {
  const fork = {
    ...report(),
    'parser-fork': {
      via: [advisory(ID)],
      nodes: ['node_modules/parser-fork'],
    },
  };
  const installed = {
    ...lock('3.1.1'),
    'node_modules/parser-fork': { version: '3.1.1' },
  };
  assert.deepEqual(cleared(fork, installed, [entry()]), [
    'cli',
    'parser',
    'tool',
  ]);
});

test('clears nothing the report does not say where it is, or why', () => {
  const nowhere = report();
  nowhere.parser.nodes = [];
  assert.deepEqual(cleared(nowhere, lock('3.1.1'), [entry()]), []);
  const why = { ...report(), tool: { via: [], nodes: ['node_modules/tool'] } };
  assert.deepEqual(cleared(why, lock('3.1.1'), [entry()]), ['parser']);
});

test('tells a report from the error npm prints when the registry does not answer', () => {
  assert.equal(
    isAuditReport({ auditReportVersion: 2, vulnerabilities: {} }),
    true,
  );
  for (const output of [
    { message: 'connect ECONNREFUSED', error: { summary: '', detail: '' } },
    { vulnerabilities: {}, error: { code: 'EAUDIT' } },
    { vulnerabilities: null },
    {},
    null,
  ]) {
    assert.equal(isAuditReport(output), false);
  }
});

test('keeps a package reported for something else as well', () => {
  const mixed = {
    ...report(),
    broken: { via: [advisory(OTHER)], nodes: ['node_modules/broken'] },
    cli: { via: ['tool', 'broken'], nodes: ['node_modules/cli'] },
  };
  assert.deepEqual(cleared(mixed, lock('3.1.1'), [entry()]), [
    'parser',
    'tool',
  ]);
});

test('follows packages that depend on each other, and never clears one with no advisory behind it', () => {
  const circle = {
    ...report(),
    a: { via: ['b', 'parser'], nodes: ['node_modules/a'] },
    b: { via: ['a'], nodes: ['node_modules/b'] },
    lost: { via: ['found'], nodes: ['node_modules/lost'] },
    found: { via: ['lost'], nodes: ['node_modules/found'] },
    unknown: { via: ['not-in-the-report'], nodes: ['node_modules/unknown'] },
  };
  assert.deepEqual(cleared(circle, lock('3.1.1'), [entry()]), [
    'a',
    'b',
    'cli',
    'parser',
    'tool',
  ]);
});

test('takes only complete entries, with exact versions and a GitHub advisory', () => {
  assert.equal(invalidNotAffected(entry()), null);
  for (const over of [
    { reason: '' },
    { reviewedBy: undefined },
    { versions: [] },
    { versions: ['^3.1.0'] },
    { versions: ['3.x'] },
    { versions: '3.1.1' },
    { advisoryId: '*' },
    { advisoryId: 'CVE-2026-0001' },
  ]) {
    assert.notEqual(invalidNotAffected(entry(over)), null, String(over));
  }
});

test('every entry of the repository is valid', () => {
  const file = resolve(
    import.meta.dirname,
    '..',
    '.dependency-security-exceptions.json',
  );
  for (const item of JSON.parse(readFileSync(file, 'utf8')).notAffected) {
    assert.equal(invalidNotAffected(item), null);
  }
});
