import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Allowlist root HTML pages to match vercel.json cleanUrls/trailingSlash rules safely
const htmlPages = new Set(
  fs
    .readdirSync(__dirname, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => entry.name.slice(0, -'.html'.length))
);

const app = express();
app.disable('x-powered-by');

app.use(
  '/assets/aistudio',
  express.static(path.join(__dirname, 'public', 'assets', 'aistudio'), {
    dotfiles: 'ignore',
    fallthrough: true,
    maxAge: '1h',
  })
);

app.use(
  '/assets',
  express.static(path.join(__dirname, 'assets'), {
    dotfiles: 'ignore',
    fallthrough: true,
    maxAge: '1h',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.css') || filePath.endsWith('.js')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

function buildSafeRedirect(pathname, originalUrl) {
  const queryIndex = originalUrl.indexOf('?');
  const search = queryIndex >= 0 ? originalUrl.slice(queryIndex) : '';
  return pathname + search;
}

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return next();
  }

  let pathname;
  try {
    pathname = decodeURIComponent(req.path);
  } catch {
    return res.status(400).type('text/plain').send('Bad Request');
  }

  if (pathname === '/') {
    return res.sendFile(path.join(__dirname, 'index.html'));
  }

  // Enforce trailingSlash: false from vercel.json
  if (pathname.endsWith('/')) {
    const trimmed = pathname.replace(/\/+$/, '') || '/';
    const slug = trimmed.slice(1);
    if (trimmed === '/' || htmlPages.has(slug)) {
      return res.redirect(301, buildSafeRedirect(trimmed, req.originalUrl));
    }
  }

  // Enforce cleanUrls: true from vercel.json
  if (pathname.endsWith('.html')) {
    const slug = pathname.slice(1, -'.html'.length);
    if (slug === 'index') {
      return res.redirect(301, buildSafeRedirect('/', req.originalUrl));
    }
    if (htmlPages.has(slug)) {
      return res.redirect(301, buildSafeRedirect(`/${slug}`, req.originalUrl));
    }
  }

  const slug = pathname.slice(1);
  if (htmlPages.has(slug)) {
    return res.sendFile(path.join(__dirname, `${slug}.html`));
  }

  next();
});

app.use((req, res) => {
  res
    .status(404)
    .type('html')
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found | Go &amp; Grab</title><link rel="stylesheet" href="/assets/style.css"></head><body><main class="section"><div class="wrap"><h1>Page not found</h1><p>The page you are looking for does not exist.</p><a class="btn" href="/">Back to home</a></div></main></body></html>`
    );
});

app.listen(PORT, HOST, () => {
  console.log(`Go & Grab server listening on http://${HOST}:${PORT}`);
});
