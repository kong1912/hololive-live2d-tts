import { defineConfig } from 'vite';
import { playerApi } from './server/api';

export default defineConfig({
  plugins: [playerApi()],
  server: { port: 5180, strictPort: true, host: '127.0.0.1' },
  build: { rollupOptions: { input: { main: 'index.html', render: 'render.html' } } },
});
