import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const sharp = require('../cloud/api/node_modules/sharp');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const srcIcon = path.join(repoRoot, 'webui', 'frontend', 'public', 'icon-512.png');
const resDir = path.join(repoRoot, 'android', 'app', 'src', 'main', 'res');

const DENSITIES = [
  ['mipmap-mdpi', 48],
  ['mipmap-hdpi', 72],
  ['mipmap-xhdpi', 96],
  ['mipmap-xxhdpi', 144],
  ['mipmap-xxxhdpi', 192],
];

async function generate() {
  const input = fs.readFileSync(srcIcon);
  for (const [folder, size] of DENSITIES) {
    const dir = path.join(resDir, folder);
    fs.mkdirSync(dir, { recursive: true });
    await sharp(input)
      .resize(size, size, { fit: 'cover' })
      .png({ compressionLevel: 9 })
      .toFile(path.join(dir, 'ic_launcher.png'));

    const radius = Math.round(size / 2);
    const circleMask = Buffer.from(
      `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><circle cx="${radius}" cy="${radius}" r="${radius}" fill="white"/></svg>`,
    );
    await sharp(input)
      .resize(size, size, { fit: 'cover' })
      .composite([{ input: circleMask, blend: 'dest-in' }])
      .png({ compressionLevel: 9 })
      .toFile(path.join(dir, 'ic_launcher_round.png'));
  }
  console.log('Generated Android launcher mipmaps in', resDir);
}

generate().catch((err) => {
  console.error(err);
  process.exit(1);
});
