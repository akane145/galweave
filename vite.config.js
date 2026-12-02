import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { viteSingleFile } from 'vite-plugin-singlefile';

// js-mdict@6(MIT) 是 Node 库，浏览器单文件形态下用 shims 替代 node:fs / zlib / assert
const shim = (p) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig(({ mode }) => ({
  define: {
    __GALWEAVE_NO_MT__: JSON.stringify(mode === 'no-mt'),
  },
  plugins: [
    svelte(),
    ...(mode === 'single' ? [viteSingleFile()] : []),
  ],
  resolve: {
    alias: [
      { find: /^(node:)?fs$/, replacement: shim('./src/core/node-shims/fs.js') },
      { find: /^(node:)?zlib$/, replacement: shim('./src/core/node-shims/zlib.js') },
      { find: /^(node:)?assert$/, replacement: shim('./src/core/node-shims/assert.js') },
    ],
  },
  worker: { format: 'es' },
  optimizeDeps: {
    exclude: ['js-mdict'],
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 2048,
    outDir: mode === 'single' ? 'dist-single' : mode === 'no-mt' ? 'dist-no-mt' : 'dist',
    // 清空由 scripts/clean-dist.mjs 负责，规避安全删除 shim 在非交互构建中抛错
    emptyOutDir: false,
  },
}));
