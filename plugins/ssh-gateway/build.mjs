import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('web-ui', { recursive: true });

await build({
  entryPoints: ['server/index.cjs'],
  outfile: 'server.bundle.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
  // ssh2 works in pure JS; these optional native accelerators are intentionally
  // absent from the plugin package and the upstream try/catch falls back.
  external: ['cpu-features', '*.node'],
  banner: {
    js: '/* Bundled ssh-gateway runtime. Includes ssh2 (MIT). Do not edit directly; edit server/. */',
  },
});

await build({
  entryPoints: ['web-src/main.js'],
  outfile: 'web-ui/app.js',
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: ['es2020'],
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
});

copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'web-ui/xterm.css');
copyFileSync('web-src/styles.css', 'web-ui/app.css');
console.log('ssh-gateway build: server.bundle.cjs, web-ui/app.js, web-ui/app.css, web-ui/xterm.css');
