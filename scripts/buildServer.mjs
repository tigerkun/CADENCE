import esbuild from 'esbuild';

// Bundles server.ts into a single CommonJS file for production.
// Running `node dist/server.cjs` avoids tsx's runtime transpilation overhead,
// which matters on the Render free tier (512MB RAM).
await esbuild.build({
  entryPoints: ['server.ts'],
  outfile: 'dist/server.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // Drop the Vite dev middleware branch (guarded on NODE_ENV !== production)
  // so the production bundle does not pull in the whole Vite dev server.
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  logLevel: 'info',
});
console.log('[build:server] bundled server.ts -> dist/server.cjs');
