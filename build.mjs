import { build } from 'esbuild';
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
mkdirSync('dist', { recursive: true });
await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'iife', target: ['es2020'], outfile: 'dist/app.js', legalComments: 'none' });
for (const f of ['index.html', 'manifest.webmanifest', 'icon.svg']) copyFileSync(f, 'dist/' + f);
for (const f of ['icon-192.png', 'icon-512.png', 'og.png']) if (existsSync(f)) copyFileSync(f, 'dist/' + f);
writeFileSync('dist/sw.js', readFileSync('sw.js', 'utf8').replace('__VERSION__', Date.now().toString(36)));
console.log('built dist/');
