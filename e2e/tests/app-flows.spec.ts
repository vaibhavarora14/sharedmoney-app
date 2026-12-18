import { expect, type Page, test } from "@playwright/test";
import { scan } from "./a11y-scan";

// Signed-in flows on the Expo web build (/app), against the LOCAL Supabase
// stack only (seeded fake users from supabase/seed.sql). Enabled with SM_E2E_APP=1.
test.skip(process.env.SM_E2E_APP !== "1", "needs the local Supabase stack (SM_E2E_APP=1)");
test.use({ viewport: { width: 1280, height: 900 } });

const SEED_PASSWORD = "testpassword123";

async function signIn(page: Page, email: string) {
  await page.goto("/app");
  await page.getByText("Continue with email").first().click();
  await page.getByLabel("Email").first().fill(email);
  await page.getByLabel("Password").first().fill(SEED_PASSWORD);
  await page.getByText("Sign In", { exact: true }).last().click();
}

// Sign-in lands on People home; groups are listed on the Groups tab.
async function openGroupsTab(page: Page) {
  const tab = page.getByTestId("nav-tab-groups");
  await expect(tab).toBeVisible({ timeout: 30_000 });
  await tab.click();
  await expect(page.getByText("Summer Vacation 2024").first()).toBeVisible({ timeout: 30_000 });
}

async function dump(page: Page, label: string) {
  const text = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 600);
  console.log(`[${label}] ${text}`);
}

test("sign-in: seeded user signs in with email and sees their groups", async ({ page }, testInfo) => {
  await signIn(page, "alice@test.com");
  await openGroupsTab(page);
  await expect(page.getByText("Weekly Dinner Club").first()).toBeVisible();
  const axe = await scan(page, testInfo, "app-home");
  console.log(`axe /app home: critical=${axe.critical.join(",") || 0} serious=${axe.serious.join(",") || 0}`);
});

test("sign-in: wrong password shows an error and stays on the form", async ({ page }) => {
  await page.goto("/app");
  await page.getByText("Continue with email").first().click();
  await page.getByLabel("Email").first().fill("alice@test.com");
  await page.getByLabel("Password").first().fill("not-the-password");
  await page.getByText("Sign In", { exact: true }).last().click();
  await expect(page.getByText(/don.t match|invalid|incorrect/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Password").first()).toBeVisible();
});

test("groups: create a group from the Groups tab", async ({ page }) => {
  await signIn(page, "alice@test.com");
  await openGroupsTab(page);
  await page.getByTestId("groups-new-group-card").click();
  const name = `E2E group ${Date.now().toString(36)}`;
  await page.getByPlaceholder("e.g., Weekend Trip, Roommates").first().fill(name);
  const created = page.waitForResponse((r) => r.url().includes("/functions/v1/groups") && r.request().method() === "POST");
  await page.getByTestId("create-group-and-add-people").click();
  const res = await created;
  expect(res.status(), await res.text()).toBeLessThan(300);
  // Create lands on the new group's "Add people" step.
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Add people").first()).toBeVisible();
  // Back on the Groups tab, the new group is listed. A group with no balance
  // may sit in the Groups tab's collapsed settled fold; open it if shown.
  await page.goto("/app");
  await openGroupsTab(page);
  const fold = page.getByLabel(/^Settled, \d+ groups?$/);
  if (await fold.count()) await fold.first().click();
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 15_000 });
});

test("expense: add an expense in a group", async ({ page }) => {
  await signIn(page, "alice@test.com");
  await openGroupsTab(page);
  await page.getByText("Weekly Dinner Club").first().click();
  await page.getByLabel("Add expense").first().click();
  await page.getByPlaceholder("0").first().fill("90");
  await page.getByPlaceholder("What was this for?").first().fill("E2E pizza");
  const posted = page.waitForResponse((r) => r.url().includes("/functions/v1/transactions") && r.request().method() === "POST");
  await page.getByText("Save expense", { exact: true }).last().click();
  const res = await posted;
  const body = await res.text();
  expect(res.status(), body).toBeLessThan(300);
  await expect(page.getByText("E2E pizza").first()).toBeVisible({ timeout: 30_000 });
});

test("settle: record a settlement from the group dashboard", async ({ page }) => {
  await signIn(page, "alice@test.com");
  await openGroupsTab(page);
  await page.getByText("Summer Vacation 2024").first().click();
  const settle = page.getByTestId("settle-up-button");
  await expect(settle).toBeVisible({ timeout: 30_000 });
  await settle.click();
  await dump(page, "settle opened");
  const posted = page.waitForResponse((r) => r.url().includes("/functions/v1/settlements") && r.request().method() === "POST", { timeout: 30_000 });
  // The settle plan lists suggested payments. Alice is owed in this group, so
  // the row action records the payment directly (no pay-method step).
  await page.locator('[data-testid^="settle-plan-action-"]').first().click();
  const res = await posted;
  expect(res.status(), await res.text()).toBeLessThan(300);
});
