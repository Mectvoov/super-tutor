import assert from 'node:assert/strict';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, renameSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const checkout = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const workspace = realpathSync(path.dirname(checkout));
assert.equal(path.basename(checkout), 'super-tutor-plugin');
assert.equal(process.argv.length, 2, 'The test installer takes no destination argument.');
const artifacts = ['main.js', 'manifest.json', 'styles.css', 'LICENSE'];
const manifest = JSON.parse(readFileSync(path.join(checkout, 'manifest.json'), 'utf8'));
assert.equal(manifest.id, 'super-tutor');
for (const artifact of artifacts) {
  assert(lstatSync(path.join(checkout, artifact)).isFile(), 'Build before installing: ' + artifact);
}

function ensureDirectory(parent, name) {
  const directory = path.join(parent, name);
  if (!existsSync(directory)) mkdirSync(directory);
  assert(lstatSync(directory).isDirectory() && realpathSync(directory) === directory,
    'Refusing a linked or non-directory test Vault path: ' + directory);
  return directory;
}

const vault = ensureDirectory(ensureDirectory(workspace, '_test-vaults'), 'Super Tutor Phase A');
const plugins = ensureDirectory(ensureDirectory(vault, '.obsidian'), 'plugins');
const installed = path.join(plugins, manifest.id);
assert(!existsSync(installed), 'Archive the previous test installation before installing again.');
const staging = mkdtempSync(path.join(plugins, '.phase-a-install-'));
for (const artifact of artifacts) copyFileSync(path.join(checkout, artifact), path.join(staging, artifact));
renameSync(staging, installed);
console.log(installed);
