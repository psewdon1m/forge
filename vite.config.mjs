import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  input: ['index.html', 'tray-menu.html', 'workflow-pdf.html', 'docx-preview.html', 'privacy-svg.html'],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
});
