import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSimulatedHost } from '../scripts/sim-two-hosts.mjs';

async function startHost(platform) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), `tailremote-fs-${platform}-`));
  const primaryVol = platform === 'windows' ? 'Drive_C' : 'MacintoshHD';
  const secondaryVol = platform === 'windows' ? 'Drive_D' : 'Volumes_Datos';
  fs.mkdirSync(path.join(baseDir, primaryVol), { recursive: true });
  fs.mkdirSync(path.join(baseDir, secondaryVol), { recursive: true });
  fs.mkdirSync(path.join(baseDir, '.Trash'), { recursive: true });
  const server = createSimulatedHost({
    name: `Test-${platform}`,
    platform,
    networkLabel: 'TestNet',
    latencyMs: 0,
    bytesPerSec: 0,
    baseDir,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    baseDir,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          fs.rmSync(baseDir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

for (const platform of ['macos', 'windows']) {
  test(`file manager API full lifecycle (${platform})`, async () => {
    const host = await startHost(platform);
    try {
      // 1. Roots (only system drives / volumes, no Home/Desktop/Downloads shortcuts)
      const rootsRes = await fetch(`${host.baseUrl}/api/fs/roots`);
      assert.equal(rootsRes.status, 200);
      const rootsData = await rootsRes.json();
      assert.equal(rootsData.platform, platform);
      assert.ok(rootsData.roots.length >= 2, 'at least two volume roots present');
      assert.ok(rootsData.roots.every((r) => r.kind === 'volume'), 'all roots are volumes');
      const primaryRoot = rootsData.roots[0];

      // 2. Mkdir
      const mkRes = await fetch(`${host.baseUrl}/api/fs/mkdir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: primaryRoot.path, name: 'SubCarpeta' }),
      });
      assert.equal(mkRes.status, 200);
      const mkData = await mkRes.json();
      assert.equal(mkData.name, 'SubCarpeta');
      assert.equal(mkData.isDir, true);

      // 3. Upload + Deduplication + Overwrite
      const up1 = await fetch(`${host.baseUrl}/api/fs/upload`, {
        method: 'POST',
        headers: {
          'X-Path': encodeURIComponent(mkData.path),
          'X-Filename': encodeURIComponent('hola.txt'),
        },
        body: 'version-1',
      });
      assert.equal(up1.status, 200);
      const up1Data = await up1.json();
      assert.equal(up1Data.name, 'hola.txt');

      const up2 = await fetch(`${host.baseUrl}/api/fs/upload`, {
        method: 'POST',
        headers: {
          'X-Path': encodeURIComponent(mkData.path),
          'X-Filename': encodeURIComponent('hola.txt'),
        },
        body: 'version-2',
      });
      assert.equal(up2.status, 200);
      const up2Data = await up2.json();
      assert.equal(up2Data.name, 'hola (1).txt');

      const up3 = await fetch(`${host.baseUrl}/api/fs/upload`, {
        method: 'POST',
        headers: {
          'X-Path': encodeURIComponent(mkData.path),
          'X-Filename': encodeURIComponent('hola.txt'),
          'X-Overwrite': '1',
        },
        body: 'version-overwritten',
      });
      assert.equal(up3.status, 200);

      // 4. Download
      const dlRes = await fetch(`${host.baseUrl}/api/fs/download?path=${encodeURIComponent(up1Data.path)}`);
      assert.equal(dlRes.status, 200);
      assert.equal(await dlRes.text(), 'version-overwritten');

      // 5. Rename
      const renRes = await fetch(`${host.baseUrl}/api/fs/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: up2Data.path, newName: 'renombrado.txt' }),
      });
      assert.equal(renRes.status, 200);
      const renData = await renRes.json();
      assert.equal(renData.name, 'renombrado.txt');

      // 6. List
      const listRes = await fetch(`${host.baseUrl}/api/fs/list?path=${encodeURIComponent(mkData.path)}`);
      assert.equal(listRes.status, 200);
      const listData = await listRes.json();
      assert.deepEqual(
        listData.entries.map((e) => e.name),
        ['hola.txt', 'renombrado.txt'],
      );

      // 7. Path traversal rejected
      const badUpload = await fetch(`${host.baseUrl}/api/fs/upload`, {
        method: 'POST',
        headers: {
          'X-Path': encodeURIComponent(mkData.path),
          'X-Filename': encodeURIComponent('evil.txt'),
          'X-Relative-Path': encodeURIComponent('../escape.txt'),
        },
        body: 'nope',
      });
      assert.equal(badUpload.status, 400);

      // 8. Delete (moves to Trash)
      const delRes = await fetch(`${host.baseUrl}/api/fs/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: [up1Data.path, renData.path] }),
      });
      assert.equal(delRes.status, 200);
      const listAfter = await (await fetch(`${host.baseUrl}/api/fs/list?path=${encodeURIComponent(mkData.path)}`)).json();
      assert.equal(listAfter.entries.length, 0);
    } finally {
      await host.close();
    }
  });
}

