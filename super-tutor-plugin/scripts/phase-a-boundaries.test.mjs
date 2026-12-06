import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('ordinary builds do not select or copy to an Obsidian Vault', () => {
  const config = read('../esbuild.config.mjs');
  assert.doesNotMatch(config, /OBSIDIAN_VAULT|copyToObsidian|\.env\.local/);
});

test('managed Super Tutor storage has no read or cleanup path into a legacy session directory', () => {
  assert.match(read('../src/core/bootstrap/storagePaths.ts'), /['"]\.super-tutor['"]/);
  assert.doesNotMatch(read('../src/app/storage/migrateSessionSidecars.ts'), /LEGACY_SESSIONS_PATH/);
});
