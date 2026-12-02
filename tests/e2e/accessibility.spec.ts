import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

const expectNoAccessibilityViolations = async (page: Page) => {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    results.violations.map(({ id, impact, description, nodes }) => ({
      id,
      impact,
      description,
      elements: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
    })),
  ).toEqual([]);
};

test("main feed has no WCAG A/AA violations", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await expectNoAccessibilityViolations(page);
});

test("profile has no WCAG A/AA violations", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.goto("/profile");
  await expect(page.locator("#profile-name")).toBeVisible();
  await expectNoAccessibilityViolations(page);
});

test("messages has no WCAG A/AA violations", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.goto("/messages");
  await expect(page.locator("#chat-empty")).toBeVisible();
  await expectNoAccessibilityViolations(page);
});
