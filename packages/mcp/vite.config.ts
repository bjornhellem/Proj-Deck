// Builds dist/server.js: a Node ESM bundle of the server with our workspace
// packages inlined; npm dependencies (SDK, zod, CanvasKit) stay external.
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    ssr: "src/server.ts",
    outDir: "dist",
    target: "node22",
    rollupOptions: { output: { entryFileNames: "server.js", banner: "#!/usr/bin/env node" } },
  },
  ssr: { noExternal: [/^@deck\//], external: ["canvaskit-wasm", "@modelcontextprotocol/sdk", "zod"] },
});
