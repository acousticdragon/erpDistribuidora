import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
// En desarrollo, el front (5173) le habla al backend (3000) a través del proxy.
// Dos aplicaciones: la interna (/) y el portal de clientes (/portal/).
export default defineConfig({ plugins: [react()], server: { port: 5173, proxy: { '/api': 'http://localhost:3000' } }, build: { outDir: 'dist', sourcemap: false, rollupOptions: { input: { main: resolve(__dirname, 'index.html'), portal: resolve(__dirname, 'portal/index.html') } } } });
