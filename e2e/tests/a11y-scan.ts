import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";

export type AxeSummary = { critical: string[]; serious: string[]; other: string[] };

// Scan a page with axe (WCAG 2.0/2.1 A+AA). Attaches the full report.
export async function scan(page: Page, testInfo: TestInfo, label: string): Promise<AxeSummary> {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  await testInfo.attach(`axe-${label}.json`, {
    body: JSON.stringify(results.violations, null, 2),
    contentType: "application/json",
  });
  const by = (impact: string) =>
    results.violations.filter((v) => v.impact === impact).map((v) => `${v.id} (${v.nodes.length})`);
  return {
    critical: by("critical"),
    serious: by("serious"),
    other: results.violations.filter((v) => !["critical", "serious"].includes(v.impact ?? "")).map((v) => v.id),
  };
}
