import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function dirSize(dirPath) {
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

const htmlFiles = fs
  .readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
  .map((entry) => entry.name)
  .sort();

if (!htmlFiles.includes('index.html')) {
  throw new Error('Build failed: index.html not found at repository root');
}

for (const file of htmlFiles) {
  fs.copyFileSync(path.join(ROOT, file), path.join(DIST, file));
}

const assetsSrc = path.join(ROOT, 'assets');
const assetsDst = path.join(DIST, 'assets');
if (!fs.existsSync(assetsSrc)) {
  throw new Error('Build failed: assets/ directory not found');
}
fs.cpSync(assetsSrc, assetsDst, { recursive: true });

const totalMB = (dirSize(DIST) / (1024 * 1024)).toFixed(2);
console.log(`Built dist/ cleanly: ${htmlFiles.length} HTML pages + assets/ (${totalMB} MB total)`);
