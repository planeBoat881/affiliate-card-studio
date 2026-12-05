import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  root: 'src/renderer',
  base: './',
  cacheDir: '../../.cache/vite',
  build: { outDir: '../../build/renderer', emptyOutDir: true },
});
