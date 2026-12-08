import { execFileSync } from 'node:child_process';
import { defineConfig } from 'tsup';

const banner = execFileSync('node', ['scripts/banner.mjs'], { encoding: 'utf8' });

export default defineConfig({
  entry: { svgd: 'src/index.ts', document: 'src/document.ts' },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  splitting: true,
  treeshake: true,
  banner: { js: banner }
});
