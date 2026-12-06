import { defineConfig } from "@playwright/test";

// Runs against the dev stack (npm run dev) with demo data.
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3300", trace: "retain-on-failure" },
});
