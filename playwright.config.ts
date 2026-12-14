import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  use: {
    baseURL: "http://localhost:5173",
    viewport: { width: 1400, height: 820 },
    launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
  webServer: [
    {
      // The editor (Vite dev server).
      command: "pnpm --filter @deck/editor exec vite --port 5173 --strictPort",
      url: "http://localhost:5173",
      reuseExistingServer: !process.env.CI,
    },
    {
      // The built player on a plain static server (run `pnpm build:player` first; `pnpm test:e2e` does).
      command: "node scripts/serve-static.mjs packages/player/dist 4180",
      url: "http://localhost:4180/deck-player.js",
      reuseExistingServer: !process.env.CI,
    },
  ],
});
