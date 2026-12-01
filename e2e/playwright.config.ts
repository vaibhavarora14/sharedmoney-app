import { defineConfig, devices } from "@playwright/test";

// BASE_URL: the production build served by scripts/ci/serve-dist.mjs.
// SM_E2E_APP=1 enables signed-in app flows (needs the local Supabase stack).
export default defineConfig({
  testDir: "./tests",
  timeout: 45_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }], ["github"]] : "list",
  use: {
    baseURL: process.env.BASE_URL ?? "http://127.0.0.1:4173",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    // Signed-in app flows run once (desktop); public pages run on both.
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] }, testIgnore: /app-flows/ },
  ],
});
