import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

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
 * The loader that inflates the report back into a running page.
 *
 * Deliberately tiny and dependency-free: it is the one piece of the report that
 * has to run before the bundle it loads exists, so it cannot share code with
 * it. It runs as a classic script so it starts the moment it is parsed, and it
 * infers the payload's wire format from the value it finds rather than from a
 * flag — a plain v3 object, a gzipped base64 string and an unpopulated `null`
 * all have to boot, and the first two must produce the same page.
 */
const BOOT = `(function(){var B64=/^[A-Za-z0-9+/]+=*$/;
function fail(message){var root=document.getElementById('root');
if(!root){return;}
root.textContent='';
var box=document.createElement('div');
box.className='content';box.style.paddingTop='64px';
var card=document.createElement('section');card.className='card';
var h=document.createElement('h1');h.className='t-display';h.style.margin='0';
h.textContent='This report could not be opened';
var p=document.createElement('p');p.className='t-body';p.style.margin='12px 0 0';p.style.color='var(--text-2)';
p.textContent=message;
card.appendChild(h);card.appendChild(p);box.appendChild(card);root.appendChild(box);}
async function inflate(text){var binary=atob(text);
var bytes=new Uint8Array(binary.length);
for(var i=0;i<binary.length;i+=1){bytes[i]=binary.charCodeAt(i);}
var stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
return new Response(stream).text();}
if(typeof DecompressionStream!=='function'){
fail('This browser cannot read the report. The file is compressed, and decompression is unavailable here. Open it in a current Chrome, Edge, Firefox or Safari.');
return;}
(async function(){
try{
var data=window.__PLAYWRIGHT_SUMMARY_DATA__;
if(typeof data==='string'&&B64.test(data)){
window.__PLAYWRIGHT_SUMMARY_DATA__=JSON.parse(await inflate(data));}
var holder=document.getElementById('psr-app');
var source=await inflate(holder.textContent);
var script=document.createElement('script');
script.type='module';script.textContent=source;
document.head.appendChild(script);
}catch(error){
fail('The report could not be decompressed: '+((error&&error.message)||String(error)));}
})();})();`;

/**
 * Gzips the bundled viewer and swaps it for a self-extracting loader.
 *
 * The viewer is 350KB of React, most of which is code a report exercises once.
 * Inlined as source it costs that much in *every* report, including a 30-test
 * one whose own data is 12KB — which is how a small report ends up bigger than
 * a large report's data. Gzipping it costs a few milliseconds at boot and gives
 * the file back.
 *
 * Both the payload and the bundle are inflated by the same inline loader, so
 * the report still opens from `file://` with no network and no external
 * request — the bytes are all in the file, they are just not all verbatim.
 */
function compressViewer(): Plugin {
  return {
    name: 'compress-viewer',
    closeBundle() {
      const file = resolve(__dirname, '../dist/template/report.html');
      const html = readFileSync(file, 'utf8');
      const pattern = /<script type="module" crossorigin>([\s\S]*?)<\/script>/;
      const match = html.match(pattern);

      if (!match?.[1]) {
        throw new Error('compress-viewer: no inlined module script found in the built template.');
      }

      const compressed = gzipSync(Buffer.from(match[1], 'utf8'), { level: 9 }).toString('base64');
      const replacement =
        `<script id="psr-app" type="application/octet-stream">${compressed}</script>` +
        `<script>${BOOT}</script>`;

      writeFileSync(file, html.replace(pattern, () => replacement), 'utf8');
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
  plugins: [
    react(),
    tailwindcss(),
    viteSingleFile(),
    // Order matters: the file has to exist before it can be rewritten.
    emitReportHtml(),
    compressViewer(),
  ],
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
