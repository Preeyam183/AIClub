import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    // Starting a fresh PGlite instance per database test is expensive in parallel.
    maxWorkers: 2,
    testTimeout: 20000,
  },
});
