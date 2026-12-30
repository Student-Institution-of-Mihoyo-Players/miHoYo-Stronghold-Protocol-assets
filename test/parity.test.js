import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, readZip, zipFiles } from '../scripts/lib/zip.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SIBLING_ZIP_JS = path.resolve(REPO_ROOT, '..', 'miHoYo-Stronghold-Protocol', 'server', 'plugins', 'zip.js');
const HAS_SIBLING = fs.existsSync(SIBLING_ZIP_JS);

test(
  'scripts/lib/zip.mjs produces byte-identical archives and rejections to sibling server/plugins/zip.js',
  { skip: !HAS_SIBLING },
  async () => {
    const gameZip = await import(pathToFileURL(SIBLING_ZIP_JS).href);
    const sampleEntries = [
      { name: 'voice/b.ogg', data: Buffer.from('OGG_AUDIO_BYTES') },
      { name: 'assets/a.png', data: Buffer.from('PNG_IMAGE_BYTES') },
      { name: 'assets/data.json', data: Buffer.from(JSON.stringify({ k: 'v'.repeat(100) })) },
      { name: 'inner.zip', data: Buffer.from('PK_FAKE_INNER_ZIP') },
    ];

    assert.equal(crc32(Buffer.from('hello world')), gameZip.crc32(Buffer.from('hello world')));

    const a = zipFiles(sampleEntries);
    const b = gameZip.zipFiles(sampleEntries);
    assert.equal(Buffer.compare(a, b), 0, 'zipFiles bytes must match game repo byte-for-byte');

    const ua = readZip(a);
    const ub = gameZip.readPluginZip(b);
    assert.deepEqual(
      ua.map((e) => [e.name, e.data.toString('hex')]),
      ub.map((e) => [e.name, e.data.toString('hex')]),
    );

    const badBuf = Buffer.from('NOT_A_ZIP');
    assert.throws(() => readZip(badBuf), { code: 'PLUGIN_INSTALL_ZIP' });
    assert.throws(() => gameZip.readPluginZip(badBuf), { code: 'PLUGIN_INSTALL_ZIP' });
  },
);
