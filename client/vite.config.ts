import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
const api = `127.0.0.1:${env.DASHBOARD_PORT ?? 4400}`;
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: '127.0.0.1', port: Number(env.DASHBOARD_DEV_PORT ?? 4402), strictPort: true, proxy: { '/api': `http://${api}`, '/ws': { target: `ws://${api}`, ws: true } } },
  build: { chunkSizeWarningLimit: 1000 },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'], restoreMocks: true },
});
