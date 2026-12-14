import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig({
  plugins: [react()],
  // Serve files from the whole monorepo (schema examples, bundled fonts, WASM).
  server: { port: 5173, fs: { allow: [repoRoot] } },
  // Workspace packages are TypeScript source; don't pre-bundle the WASM wrapper.
  optimizeDeps: { exclude: ["@deck/core-wasm"] },
  build: { target: "es2022" },
});
