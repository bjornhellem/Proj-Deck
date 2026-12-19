// Builds dist/deck-player.js (an ES module) plus its assets (CanvasKit, core
// WASM, fonts), all loaded relative to the script, so dist/ can be copied to
// any static web server. public/ (the demo page) is copied as is.
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  base: "./",
  server: { fs: { allow: [repoRoot] } },
  optimizeDeps: { exclude: ["@deck/core-wasm"] },
  build: {
    target: "es2022",
    rollupOptions: {
      input: { "deck-player": fileURLToPath(new URL("src/embed.ts", import.meta.url)) },
      preserveEntrySignatures: "exports-only",
      // One JS file, so the editor can inline it into a self-contained presentation (.html).
      output: { entryFileNames: "[name].js", assetFileNames: "assets/[name]-[hash][extname]", chunkFileNames: "assets/[name]-[hash].js", inlineDynamicImports: true },
    },
  },
});
