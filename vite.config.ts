import { defineConfig } from 'vite';

// base relativa: funciona tanto localmente quanto no GitHub Pages (/<repo>/)
export default defineConfig({
  base: './',
  // revelador de RAW (LibRaw em WebAssembly) roda num worker que usa import.meta.url
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['libraw-wasm-nothread'] },
});
