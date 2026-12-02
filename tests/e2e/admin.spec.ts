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

test("allows administrators to view platform analytics and recent signups", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  await page.route("**/rest/v1/rpc/get_admin_analytics", (route) => route.fulfill({
    status: 200,
    headers: {
      "access-control-allow-origin": "*",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      total_users: 128,
      new_users_today: 6,
      new_users_this_week: 21,
      total_posts: 879,
      total_messages: 932,
      active_users_today: 17,
      recent_signups: [{
        user_id: "00000000-0000-4000-8000-000000000004",
        name: "Recent Member",
        avatar_url: null,
        created_at: "2026-04-01T10:00:00.000Z",
      }],
    }),
  }));
  await page.goto("/admin/analytics");

  await expect(page.locator("#admin-analytics-panel")).toBeVisible();
  await expect(page.locator("#admin-analytics-total-users")).toHaveText("128");
  await expect(page.locator("#admin-analytics-new-users-today")).toHaveText("6");
  await expect(page.locator("#admin-analytics-total-posts")).toHaveText("879");
  await expect(page.locator("#admin-analytics-active-today")).toHaveText("17");
  await expect(page.locator("#admin-analytics-new-users-week")).toHaveText("21");
  await expect(page.locator("#admin-analytics-total-messages")).toHaveText("932");
  await expect(page.locator("#admin-analytics-signups")).toContainText("Recent Member");
  await expect(page.locator("#admin-analytics-signups time")).toHaveAttribute(
    "datetime",
    "2026-04-01T10:00:00.000Z",
  );
  await expect(page.locator("#admin-analytics-link")).toBeVisible();
});

test("denies regular users access to platform analytics without requesting stats", async ({ page }) => {
  await mockSupabase(page, { role: "user" });
  await loginAs(page);
  let analyticsRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/rpc/get_admin_analytics")) analyticsRequests += 1;
  });
  await page.goto("/admin/analytics");

  await expect(page.locator("#admin-analytics-status")).toContainText("403");
  await expect(page.locator("#admin-analytics-panel")).toBeHidden();
  expect(analyticsRequests).toBe(0);
});
