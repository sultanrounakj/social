import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("denies a normal user access to moderation reports", async ({ page }) => {
  await mockSupabase(page, { role: "user" });
  await loginAs(page);
  await page.goto("/admin/reports");

  await expect(page.locator("#reports-status")).toContainText("Administrator access is required");
});

test("allows an administrator to load moderation reports", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  await page.goto("/admin/reports");

  await expect(page.locator("#reports-status")).toContainText("0 open post reports.");
});

test("allows administrators to view AI usage analytics", async ({ page }) => {
  await mockSupabase(page, { role: "admin", includeAIUsage: true });
  await loginAs(page, "admin");
  await page.goto("/admin/ai-usage");

  await expect(page.locator("#ai-usage-panel")).toBeVisible();
  await expect(page.locator("#ai-usage-status")).toContainText("Usage loaded for the last 7 days");
  await expect(page.locator("#ai-usage-messages")).toHaveText("4");
  await expect(page.locator("#ai-usage-input-tokens")).toHaveText("1,000");
  await expect(page.locator("#ai-usage-cost")).toHaveText("$0.0010");
  await expect(page.locator("#ai-usage-users")).toContainText("E2E Admin");
});

test("denies regular users access to AI usage analytics", async ({ page }) => {
  await mockSupabase(page, { role: "user" });
  await loginAs(page);
  await page.goto("/admin/ai-usage");

  await expect(page.locator("#ai-usage-status")).toContainText("Administrator access is required");
  await expect(page.locator("#ai-usage-panel")).toBeHidden();
});

test("denies regular users access to system health", async ({ page }) => {
  await mockSupabase(page, { role: "user" });
  await loginAs(page);
  await page.goto("/admin/health");

  await expect(page.locator("#admin-health-access")).toContainText("Administrator access is required");
  await expect(page.locator("#admin-health-panel")).toBeHidden();
});

test("allows administrators to check system health without sending external test events", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  await page.goto("/admin/health");

  await expect(page.locator("#admin-health-panel")).toBeVisible();
  await expect(page.locator("#admin-health-database")).toHaveText("Connected.");
  await page.locator("#admin-health-test-error").click();
  await expect(page.locator("#admin-health-test-status")).toContainText("Configure PUBLIC_SENTRY_DSN");
});
