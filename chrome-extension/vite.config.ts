import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        popup: resolve(__dirname, 'index.html'),
        background: resolve(__dirname, 'src/background.ts'),
        inspector: resolve(__dirname, 'src/content/inspector.ts'),
        fiberHook: resolve(__dirname, 'src/content/fiber-hook.ts'),
      },
      output: {
        entryFileNames: (chunkInfo) => {
          if (chunkInfo.name === 'background') return 'background.js';
          if (chunkInfo.name === 'inspector') return 'content/inspector.js';
          if (chunkInfo.name === 'fiberHook') return 'content/fiber-hook.js';
          return 'assets/[name]-[hash].js';
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (assetInfo) => {
          if (assetInfo.name?.endsWith('.css') && (assetInfo.name?.includes('overlay') || assetInfo.name?.includes('inspector'))) {
            return 'content/overlay.css';
          }
          return 'assets/[name]-[hash].[ext]';
        },
      },
    },
  },
});
