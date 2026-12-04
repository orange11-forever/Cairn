import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    // React/TS component and hook tests run in Vitest; Node contract tests in tests/web/ use node --test.
    include: ["tests/react/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/react/setup.ts"],
    globals: false,
    // Cap worker concurrency so jsdom suites and lazy route imports don't starve Vite's transform server.
    maxWorkers: 4,
    testTimeout: 15_000,
  },
});
