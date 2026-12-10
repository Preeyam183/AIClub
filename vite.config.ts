import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        // Long-lived vendor chunks so a site update doesn't make visitors re-download React or Supabase.
        manualChunks: {
          react: ['react', 'react-dom', 'react-dom/client', 'react-router-dom'],
          icons: ['lucide-react'],
        },
      },
    },
  },
  test: {
    // Starting a fresh PGlite instance per database test is expensive in parallel.
    maxWorkers: 2,
    testTimeout: 20000,
  },
});
