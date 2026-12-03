import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("page-level headings stay inset from the center column border", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.route("**/functions/v1/roast_toast", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
          "access-control-allow-methods": "POST, OPTIONS",
        },
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
      body: JSON.stringify({ board: [], optedIn: false }),
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/arcade", { waitUntil: "domcontentloaded" });

  const heading = page.locator(".arcade-page-heading");
  await expect(heading).toBeVisible();
  await expect(heading).toHaveCSS("padding-top", "24px");
  await expect(heading).toHaveCSS("padding-right", "20px");
  await expect(heading).toHaveCSS("padding-bottom", "24px");
  await expect(heading).toHaveCSS("padding-left", "20px");
  await expect(page.locator(".arcade-main > section").first()).toHaveAttribute("id", "roast-board");
  await expect(page.locator("#roast-board")).toHaveCSS("background-image", /linear-gradient/);
});
