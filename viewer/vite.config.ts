import { renameSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import tailwindcss from '@tailwindcss/vite';

/**
 * Emits `report.html` rather than Vite's default `index.html`, because that is
 * the filename `src/html.ts` resolves at runtime.
 */
function emitReportHtml(): Plugin {
  return {
    name: 'emit-report-html',
    closeBundle() {
      const dir = resolve(__dirname, '../dist/template');

      renameSync(resolve(dir, 'index.html'), resolve(dir, 'report.html'));
    },
  };
}

/**
 * Builds the report viewer into one self-contained HTML file.
 *
 * Everything — CSS, JS, fonts-as-fallbacks — is inlined, because the report
 * has to render from `file://` with no server and no network. The data
 * placeholder is injected as an inline script the reporter later rewrites.
 */
export default defineConfig({
  root: __dirname,
  plugins: [react(), tailwindcss(), viteSingleFile(), emitReportHtml()],
  build: {
    outDir: '../dist/template',
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
  define: {
    // React's dev-only branches would otherwise ship in a file:// report.
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
});
