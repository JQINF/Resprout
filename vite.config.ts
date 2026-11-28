import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { interactiveRuntimeScriptPlugin } from './scripts/interactive-runtime-plugin.ts';

const localApiToken = process.env.RESPROUT_API_TOKEN ?? '';

export default defineConfig({
  plugins: [
    {
      name: 'resprout-local-api-token',
      apply: 'serve',
      transformIndexHtml: {
        handler: (html: string) => localApiToken ? {
          html,
          tags: [{ tag: 'meta', attrs: { name: 'resprout-api-token', content: localApiToken }, injectTo: 'head' as const }],
        } : html,
      },
    },
    interactiveRuntimeScriptPlugin(),
    react(),
  ],
  server: {
    proxy: {
      '/api': `http://127.0.0.1:${process.env.SIDECAR_PORT ?? 8787}`,
    },
  },
});
