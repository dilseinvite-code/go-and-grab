import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForServer(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(baseUrl + '/');
      if (res.status === 200) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for preview server at ${baseUrl}`);
}

async function run() {
  console.log('1. Checking dist/ build output...');
  assert.ok(fs.existsSync(DIST), 'dist/ directory missing — run npm run build first');

  const distFiles = walkFiles(DIST);
  const relFiles = distFiles.map((f) => path.relative(DIST, f).replaceAll(path.sep, '/'));
  const htmlFiles = relFiles.filter((f) => f.endsWith('.html') && !f.includes('/'));
  assert.ok(htmlFiles.length >= 1, 'Expected HTML pages in dist/');
  assert.ok(htmlFiles.includes('index.html'), 'index.html missing from dist/');

  for (const forbidden of ['server.js', 'package.json', 'package-lock.json', 'vercel.json', 'metadata.json']) {
    assert.ok(!relFiles.includes(forbidden), `Forbidden file leaked into dist/: ${forbidden}`);
  }
  assert.ok(!relFiles.some((f) => f.startsWith('node_modules/') || f.startsWith('public/')), 'Unexpected directory leaked into dist/');

  console.log(`   OK: ${htmlFiles.length} HTML pages, no leaked server/raw files`);

  console.log('2. Validating vercel.json...');
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.equal(vercel.framework, null, 'vercel.json must set framework: null');
  assert.equal(vercel.outputDirectory, 'dist', 'vercel.json must set outputDirectory: "dist"');
  assert.equal(vercel.buildCommand, 'npm run build', 'vercel.json must set buildCommand: "npm run build"');
  assert.equal(vercel.cleanUrls, true, 'vercel.json must keep cleanUrls: true');
  assert.equal(vercel.trailingSlash, false, 'vercel.json must keep trailingSlash: false');
  assert.ok(Array.isArray(vercel.headers) && vercel.headers.length > 0, 'vercel.json headers missing');
  console.log('   OK: vercel.json valid for pure static dist deployment');

  console.log('3. Checking all internal links, media, and CSS references in dist/...');
  const missingRefs = [];
  const validSlugs = new Set(htmlFiles.map((f) => f.slice(0, -'.html'.length)));

  for (const file of htmlFiles) {
    const content = fs.readFileSync(path.join(DIST, file), 'utf8');
    for (const match of content.matchAll(/(?:href|src|poster|data-photo)="(\/[^"#?]*)"/g)) {
      const target = match[1];
      if (target === '/') continue;
      const diskPath = path.join(DIST, target);
      const slug = target.slice(1);
      if (!fs.existsSync(diskPath) && !validSlugs.has(slug)) {
        missingRefs.push(`${file} -> ${target}`);
      }
    }
  }

  for (const rel of relFiles.filter((f) => f.endsWith('.css'))) {
    const content = fs.readFileSync(path.join(DIST, rel), 'utf8');
    const baseDir = path.dirname(path.join(DIST, rel));
    for (const match of content.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
      const ref = match[1];
      if (ref.startsWith('data:') || ref.startsWith('http://') || ref.startsWith('https://')) continue;
      const cleanRef = ref.split('?')[0].split('#')[0];
      const diskPath = cleanRef.startsWith('/') ? path.join(DIST, cleanRef) : path.join(baseDir, cleanRef);
      if (!fs.existsSync(diskPath)) {
        missingRefs.push(`${rel} -> ${ref}`);
      }
    }
  }

  assert.equal(missingRefs.length, 0, `Broken references found:\n  ${missingRefs.join('\n  ')}`);
  console.log('   OK: zero broken links, images, videos, scripts, or CSS url() refs');

  console.log('4. Checking image optimization & size budgets...');
  const assetFiles = relFiles.filter((f) => f.startsWith('assets/'));
  const nonWebpImages = assetFiles.filter((f) => /\.(png|jpe?g|gif|bmp)$/i.test(f));
  assert.equal(nonWebpImages.length, 0, `Non-WebP images found in dist/assets/: ${nonWebpImages.join(', ')}`);

  for (const rel of assetFiles.filter((f) => f.startsWith('assets/photos/') && f.endsWith('.webp'))) {
    const kb = fs.statSync(path.join(DIST, rel)).size / 1024;
    assert.ok(kb <= 150, `Photo exceeds 150 KB budget: ${rel} (${kb.toFixed(1)} KB)`);
  }

  const totalBytes = distFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);
  const totalMB = totalBytes / (1024 * 1024);
  assert.ok(totalMB <= 4, `Total dist/ size exceeds 4 MB budget (${totalMB.toFixed(2)} MB)`);
  console.log(`   OK: all images WebP, every photo <= 150 KB, total dist/ = ${totalMB.toFixed(2)} MB`);

  console.log('5. Running HTTP route, redirect, video range & 404 smoke tests...');
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(baseUrl);

    for (const file of htmlFiles) {
      const slug = file.slice(0, -'.html'.length);
      const route = slug === 'index' ? '/' : `/${slug}`;
      const res = await fetch(baseUrl + route, { redirect: 'manual' });
      assert.equal(res.status, 200, `Expected 200 for ${route}, got ${res.status}`);
    }

    for (const [from, expectedLoc] of [
      ['/about/', '/about'],
      ['/about.html', '/about'],
      ['/index.html', '/'],
    ]) {
      const res = await fetch(baseUrl + from, { redirect: 'manual' });
      assert.equal(res.status, 301, `Expected 301 for ${from}, got ${res.status}`);
      assert.equal(res.headers.get('location'), expectedLoc, `Unexpected redirect for ${from}`);
    }

    for (const forbiddenRoute of ['/server.js', '/package.json', '/vercel.json', '/does-not-exist']) {
      const res = await fetch(baseUrl + forbiddenRoute, { redirect: 'manual' });
      assert.equal(res.status, 404, `Expected 404 for ${forbiddenRoute}, got ${res.status}`);
    }

    const vid = await fetch(baseUrl + '/assets/go-grab-customer-video.mp4', {
      headers: { Range: 'bytes=0-1023' },
    });
    assert.equal(vid.status, 206, `Expected 206 for video byte-range, got ${vid.status}`);

    const css = await fetch(baseUrl + '/assets/style.css');
    assert.equal(css.status, 200, 'Expected 200 for /assets/style.css');

    for (const rel of assetFiles.filter((f) => f.startsWith('assets/photos/'))) {
      const img = await fetch(baseUrl + '/' + rel);
      assert.equal(img.status, 200, `Expected 200 for /${rel}, got ${img.status}`);
    }

    console.log(`   OK: all ${htmlFiles.length} routes, redirects, media, video streaming & 404 checks passed`);
  } finally {
    server.kill('SIGTERM');
  }

  console.log('\nALL PRE-DEPLOY CHECKS PASSED');
}

run().catch((err) => {
  console.error('\nTEST FAILED:', err.message);
  process.exit(1);
});
