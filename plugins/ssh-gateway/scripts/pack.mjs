import AdmZip from 'adm-zip';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const files = [
  'manifest.json',
  'index.js',
  'server.bundle.cjs',
  'README.md',
  'THIRD_PARTY_NOTICES.md',
  'package.json',
];
const directories = ['web-ui', 'admin-ui'];

function walk(relative) {
  const absolute = path.join(root, relative);
  if (statSync(absolute).isDirectory()) {
    for (const entry of readdirSync(absolute)) {
      const child = path.join(relative, entry).replace(/\\/g, '/');
      if (statSync(path.join(root, child)).isDirectory()) walk(child);
      else files.push(child);
    }
  }
}

for (const directory of directories) {
  if (existsSync(path.join(root, directory))) walk(directory);
}

const zip = new AdmZip();
for (const relative of files) {
  const absolute = path.join(root, relative);
  if (!existsSync(absolute)) throw new Error(`missing runtime file: ${relative}`);
  zip.addFile(relative, readFileSync(absolute));
}

const dist = path.join(root, 'dist');
mkdirSync(dist, { recursive: true });
const output = path.join(dist, `ssh-gateway-${manifest.version}.zip`);
zip.writeZip(output);
console.log(`ssh-gateway package: ${output} (${zip.getEntries().length} entries, ${statSync(output).size} bytes)`);
