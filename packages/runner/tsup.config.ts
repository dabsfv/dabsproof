import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
      'wallet-cli': 'src/wallet-cli.ts',
      'ack-cli': 'src/ack-cli-main.ts',
      'live-cli': 'src/live-cli-main.ts',
      'site-authorisation': 'src/site-authorisation.ts',
      'site-cli': 'src/site-cli-main.ts',
      'site-proof': 'src/site-proof.ts',
      'site-signature': 'src/site-signature.ts',
    },
    format: ['esm'],
    platform: 'node',
    target: 'es2022',
    sourcemap: true,
    dts: false,
    clean: false,
  },
  // The paid command on its own, sharing no chunk with the others, so their built files do not change.
  {
    entry: { 'site-check-cli': 'src/site-check-cli-main.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'es2022',
    sourcemap: true,
    dts: false,
    clean: false,
    splitting: false,
  },
]);
