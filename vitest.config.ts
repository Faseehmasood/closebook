import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "vitest-server-only-shim",
      resolveId(id) {
        if (id === "server-only") {
          return "\0server-only";
        }
        return null;
      },
      load(id) {
        if (id === "\0server-only") {
          return "export {};";
        }
        return null;
      },
    },
  ],
  test: {
    environment: "node",
    // PGlite setup applies every migration; under load it can exceed the 10s default.
    hookTimeout: 30_000,
    // Cap worker processes: parallel PGlite WASM suites crash workers on Windows.
    poolOptions: {
      forks: {
        minForks: 1,
        maxForks: 2,
      },
    },
    include: ["tests/**/*.test.ts"],
    clearMocks: true,
    restoreMocks: true,
    server: {
      deps: {
        inline: ["server-only"],
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
