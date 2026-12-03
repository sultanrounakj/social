import { expect, test, type Route } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("shows the Roast & Toast notification and links back to the board", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.route("**/rest/v1/rpc/list_social_notifications", async (route: Route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "POST, OPTIONS",
        },
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
      body: JSON.stringify([{
        id: "00000000-0000-4000-8000-000000000321",
        type: "roast",
        actor_id: "00000000-0000-4000-8000-000000000322",
        actor_name: "Mira Chen",
        actor_handle: "mira",
        post_id: null,
        post_title: null,
        created_at: "2026-12-03T11:00:00.000Z",
        read_at: null,
      }]),
    });
  });

  await page.goto("/notifications");

  const roastNotification = page.getByRole("listitem").filter({
    hasText: "🔥 Someone just roasted you! Tap to see.",
  });
  await expect(roastNotification).toBeVisible();
  await expect(roastNotification).toHaveAttribute("href", "/arcade#roast-board");
});
