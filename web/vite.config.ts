import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// `npm run dev` serves the app on localhost:5173 and forwards API calls to
// the cluster, so the browser sees one origin, as it does in the cluster.
// These are the same two path prefixes the ingress routes to the APIs.
const cluster = process.env.CLUSTER_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    // The city list is read from ../model/destinations.json.
    fs: { allow: ['..'] },
    proxy: {
      '/prices': cluster,
      '/api': cluster,
    },
  },
  test: { environment: 'jsdom' },
});
