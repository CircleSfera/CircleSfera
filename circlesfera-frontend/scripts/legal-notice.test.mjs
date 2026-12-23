import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveConfig } from 'vite';
import { legalNotice } from '../vite.legal-notice.ts';

// What a build tells the app, with made-up data.
async function toldWith(address) {
  // Whatever was told before never decides.
  process.env.VITE_HAS_LEGAL_NOTICE = 'unset';
  process.env.VITE_SELLER_NAME = 'Ana';
  process.env.VITE_SELLER_TAX_ID = '00000000T';
  process.env.VITE_SELLER_ADDRESS = address;
  const { env } = await resolveConfig(
    { configFile: false, plugins: [legalNotice()] },
    'build',
  );
  return env.VITE_HAS_LEGAL_NOTICE;
}

test('the links to the legal notice are there with the three data', async () => {
  assert.equal(await toldWith('Calle Ejemplo 1'), 'true');
});

test('they are left out when one is missing or has only spaces', async () => {
  assert.equal(await toldWith(''), 'false');
  assert.equal(await toldWith(' \n'), 'false');
});
