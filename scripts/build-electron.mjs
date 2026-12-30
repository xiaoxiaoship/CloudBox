import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist/main', { recursive: true, force: true });

const common = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron', 'better-sqlite3', '@mkcert/node', 'node-7z', '7zip-bin', 'clamscan'],
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
};

await build({
  ...common,
  entryPoints: ['src/main/index.ts'],
  outfile: 'dist/main/main.cjs',
});

await build({
  ...common,
  entryPoints: ['src/preload/index.ts'],
  outfile: 'dist/main/preload.cjs',
});

cpSync('src/plugin-runtime/child.cjs', 'dist/main/plugin-child.cjs');
cpSync('src/plugin-runtime/child.cjs', 'resources/bin/plugin-child.cjs');

// 迁移 SQL 作为资源复制到主进程产物旁边（打包后仍可读取）
cpSync('src/core/db/migrations', 'dist/main/migrations', { recursive: true });

// geoip-lite 被 esbuild 打进主进程后，__dirname 指向 dist/main；
// 它按 ../data 读取国家库。安装包只会携带 dist/，因此必须把国家库放到 dist/data。
// 仅复制国家库（IPv4/IPv6），运行时没有城市数据时会自动回退到国家库。
rmSync('dist/data', { recursive: true, force: true });
mkdirSync('dist/data', { recursive: true });
for (const name of ['geoip-country.dat', 'geoip-country6.dat']) {
  copyFileSync(`node_modules/geoip-lite/data/${name}`, `dist/data/${name}`);
}

console.log('Electron main/preload bundled to dist/main');
