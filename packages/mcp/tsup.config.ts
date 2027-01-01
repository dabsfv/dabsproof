import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'es2022',
  sourcemap: false,
  dts: false,
  clean: false,
  // Keeps node:fs spelt in full in the built file, as the pin on its imports expects.
  removeNodeProtocol: false,
});
