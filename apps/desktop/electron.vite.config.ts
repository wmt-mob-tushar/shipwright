import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import { findRepoRoot, scanArchitecture } from './src/main/devarch';

/** Workspace packages are TypeScript sources: bundle them instead of externalizing. */
const workspace = [
  '@shipwright/cache',
  '@shipwright/device',
  '@shipwright/library',
  '@shipwright/vault',
  '@shipwright/machine',
  '@shipwright/qa-kit',
  '@shipwright/router',
  '@shipwright/secrets',
  '@shipwright/sessions',
  '@shipwright/shared',
  '@shipwright/store',
  '@shipwright/tokens',
];

/** Developer view fallback: the architecture scan, written to out/main/architecture.json at build time. */
const architectureJson = () => ({
  name: 'shipwright-architecture',
  generateBundle(this: { emitFile: (f: { type: 'asset'; fileName: string; source: string }) => string }) {
    const root = findRepoRoot(__dirname);
    if (!root) return;
    const arch = { ...scanArchitecture(root), source: 'build', root: null };
    this.emitFile({ type: 'asset', fileName: 'architecture.json', source: JSON.stringify(arch) });
  },
});

export default defineConfig({
  main: {
    plugins: [architectureJson()],
    build: {
      externalizeDeps: { exclude: [...workspace, 'superjson', 'electron-trpc', '@trpc/server', 'zod'] },
      // The device MCP server is a second entry: out/main/device-mcp.js, spawned per QA session (see ./src/device-mcp).
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'device-mcp': resolve(__dirname, 'src/device-mcp/index.ts'),
        },
      },
    },
  },
  preload: {
    // A sandboxed preload must be CommonJS (out/preload/index.cjs).
    build: {
      externalizeDeps: { exclude: workspace },
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': resolve(__dirname, 'src/renderer/src') } },
  },
});
