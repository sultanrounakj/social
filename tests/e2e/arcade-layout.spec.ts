import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("page-level headings stay inset from the center column border", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/arcade", { waitUntil: "domcontentloaded" });

  const heading = page.locator(".arcade-page-heading");
  await expect(heading).toBeVisible();
  await expect(heading).toHaveCSS("padding-top", "24px");
  await expect(heading).toHaveCSS("padding-right", "20px");
  await expect(heading).toHaveCSS("padding-bottom", "24px");
  await expect(heading).toHaveCSS("padding-left", "20px");
});
