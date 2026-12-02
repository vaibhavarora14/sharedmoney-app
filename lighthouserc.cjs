// Lighthouse CI budgets for the production build served locally with vercel.json
// routing (scripts/ci/serve-dist.mjs). Lab numbers on a shared GitHub runner;
// thresholds are set from measured CI runs with headroom, not from field data.
const BASE = process.env.LHCI_BASE_URL || "http://127.0.0.1:4173";
module.exports = {
  ci: {
    collect: {
      url: [`${BASE}/`, `${BASE}/split`, `${BASE}/flatmate-expense-tracker`, `${BASE}/app`],
      numberOfRuns: 3,
      settings: {
        preset: process.env.LHCI_PRESET === "mobile" ? undefined : "desktop",
        chromeFlags: "--no-sandbox --headless=new",
        // Third-party analytics are not configured in CI builds.
        skipAudits: ["uses-http2", "bf-cache"],
      },
    },
    assert: {
      // Budgets from the first CI run on main (Dec 1, 2026, desktop lab, median of 3):
      // marketing LCP 255-746 ms; /app LCP 3831 ms, perf 61. /app gets a
      // regression guard, not a target; tighten it as /app gets faster.
      assertMatrix: [
        {
          matchingUrlPattern: "^(?!.*/app).*$",
          assertions: {
            "categories:accessibility": ["error", { minScore: 0.9 }],
            "categories:seo": ["error", { minScore: 0.9 }],
            "categories:best-practices": ["warn", { minScore: 0.9 }],
            "categories:performance": ["error", { minScore: 0.9 }],
            "largest-contentful-paint": ["error", { maxNumericValue: 1500, aggregationMethod: "median-run" }],
            "cumulative-layout-shift": ["error", { maxNumericValue: 0.1, aggregationMethod: "median-run" }],
            "total-blocking-time": ["warn", { maxNumericValue: 200, aggregationMethod: "median-run" }],
          },
        },
        {
          matchingUrlPattern: ".*/app$",
          assertions: {
            "categories:accessibility": ["error", { minScore: 0.9 }],
            "categories:performance": ["warn", { minScore: 0.85 }],
            "largest-contentful-paint": ["error", { maxNumericValue: 4500, aggregationMethod: "median-run" }],
            "cumulative-layout-shift": ["error", { maxNumericValue: 0.1, aggregationMethod: "median-run" }],
            "total-blocking-time": ["warn", { maxNumericValue: 300, aggregationMethod: "median-run" }],
          },
        },
      ],
    },
    upload: { target: "filesystem", outputDir: ".lighthouseci-report" },
  },
};
