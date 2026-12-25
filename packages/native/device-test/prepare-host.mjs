// Copies the test app into a generated React Native host, with the built adapter, the shared layout reference and its font:
// node packages/native/device-test/prepare-host.mjs <host directory>
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const host = process.argv[2];
if (!host) throw Error('Name the directory of the host');
const file = path => fileURLToPath(new URL(path, import.meta.url));
for (const name of ['App.js', 'Checks.js', 'layout-parity.js', 'signed-plan.json']) copyFileSync(file(name), join(host, name));
copyFileSync(file('../dist/index.js'), join(host, 'app-mixer.js'));
const reference = file('../../../adapters/flutter/test/fixtures/dimensions.json');
copyFileSync(reference, join(host, 'dimensions.json'));
// Android finds a font by the name of its file, iOS by the names in the font.
const { fonts } = JSON.parse(readFileSync(reference, 'utf8'));
for (const folder of ['android/app/src/main/assets/fonts', 'ios/Fonts']) {
  mkdirSync(join(host, folder), { recursive: true });
  writeFileSync(join(host, folder, 'Box.ttf'), Buffer.from(fonts[400], 'base64'));
  writeFileSync(join(host, folder, 'Box_bold.ttf'), Buffer.from(fonts[700], 'base64'));
}
