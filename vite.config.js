import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'serve-monaco-assets',
      configureServer(server) {
        server.middlewares.use('/monaco/vs', express.static(
          path.join(root, 'node_modules', 'monaco-editor', 'min', 'vs'),
          { maxAge: '1d', immutable: true }
        ));
      },
      closeBundle() {
        const source = path.join(root, 'node_modules', 'monaco-editor', 'min', 'vs');
        const destination = path.join(root, 'dist', 'monaco', 'vs');
        fs.mkdirSync(destination, { recursive: true });
        fs.cpSync(source, destination, { recursive: true });
      }
    }
  ],
  server: {
    proxy: {
      '/api': 'http://localhost:3000'
    }
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/pdfjs-dist/')) return 'pdfjs';
          if (id.includes('node_modules/monaco-editor/')) return 'monaco';
          if (id.includes('node_modules/react-dom/') || id.includes('node_modules/react/')) return 'react';
        }
      }
    }
  }
});
