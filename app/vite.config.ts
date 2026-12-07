import { defineConfig } from "vite";
// Served from https://<user>.github.io/<repo>/ on GitHub Pages
export default defineConfig({ base: "./", build: { target: "es2022", chunkSizeWarningLimit: 1000 } });
