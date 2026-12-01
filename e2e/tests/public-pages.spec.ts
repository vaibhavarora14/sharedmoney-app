import { expect, test } from "@playwright/test";
import { scan } from "./a11y-scan";

// Public pages served from the production build (web/dist), routed like vercel.json.
const PAGES = [
  { path: "/", heading: /./ },
  { path: "/split", heading: /./ },
  { path: "/flatmate-expense-tracker", heading: /./ },
  { path: "/privacy", heading: /privacy/i },
  { path: "/terms", heading: /./ },
  { path: "/support", heading: /./ },
];

// Known production bugs, reported as annotations instead of failing the run.
// Delete an entry once fixed; the test then enforces it.
const KNOWN_PAGE_ERRORS: Record<string, RegExp> = {
  // /split is served the "/" prerender (vercel.json rewrite) and hydrates a
  // different tree: React #418 hydration mismatch. Also seen on sharedmoney.app.
  "/split": /Minified React error #418/,
};

// Serious axe rules already present on main (Dec 1, 2026). A NEW serious rule
// fails the run; remove an entry once fixed.
const SERIOUS_BASELINE = new Set(["label-content-name-mismatch"]);

for (const p of PAGES) {
  test(`public page ${p.path} renders without errors and passes axe`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const res = await page.goto(p.path);
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1").first()).toBeVisible();
    await expect(page.locator("h1").first()).toHaveText(p.heading);
    await page.waitForLoadState("networkidle").catch(() => {});
    const known = KNOWN_PAGE_ERRORS[p.path];
    const unexpected = errors.filter((e) => !(known && known.test(e)));
    if (unexpected.length !== errors.length) {
      testInfo.annotations.push({ type: "known-bug", description: `${p.path}: ${errors.join(" | ").slice(0, 200)}` });
      console.log(`::warning::known bug on ${p.path}: React hydration mismatch (#418)`);
    }
    expect(unexpected, "uncaught page errors").toEqual([]);

    const axe = await scan(page, testInfo, p.path.replaceAll("/", "_") || "root");
    testInfo.annotations.push({ type: "axe", description: JSON.stringify(axe) });
    console.log(`axe ${p.path} [${testInfo.project.name}]: critical=${axe.critical.join(",") || 0} serious=${axe.serious.join(",") || 0}`);
    expect(axe.critical, "critical a11y violations").toEqual([]);
    const newSerious = axe.serious.filter((r) => !SERIOUS_BASELINE.has(r.split(" ")[0]));
    expect(newSerious, "new serious a11y violations").toEqual([]);
  });
}

test("legacy routes redirect like production", async ({ request }) => {
  const r = await request.get("/join/abc123", { maxRedirects: 0 });
  expect(r.status()).toBe(308);
  expect(r.headers()["location"]).toContain("/app/join/abc123");
  const help = await request.get("/help", { maxRedirects: 0 });
  expect(help.headers()["location"]).toContain("/support");
});

test("unknown route serves the 404 page", async ({ request }) => {
  const r = await request.get("/definitely-not-a-page");
  expect(r.status()).toBe(404);
});

test("invite: join link renders the invite shell and hands off to sign-in", async ({ page }) => {
  await page.goto("/app/join/e2e-unknown-token");
  await expect(page.getByText(/invited to a SharedMoney group/i).first()).toBeVisible();
  await page.getByText("Continue on the web").first().click();
  await expect(page.getByRole("button", { name: "Continue with email" })).toBeVisible({ timeout: 30_000 });
});
