import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("renders Explore results without waiting for connection-degree badges", async ({ page }) => {
  await mockSupabase(page, { delayConnectionDegreesMs: 1500 });
  await loginAs(page);

  let connectionDegreesFinished = false;
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.endsWith("/rpc/get_connection_degrees")) {
      connectionDegreesFinished = true;
    }
  });
  const degreeResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/rpc/get_connection_degrees")
  );

  await page.goto("/explore", { waitUntil: "domcontentloaded" });
  await expect.poll(async () =>
    (await page.locator("#trending-hashtags .trending-hashtag").isVisible())
      && (await page.locator("#new-voices .new-voice").isVisible())
      && !connectionDegreesFinished
  ).toBe(true);

  await expect(page.locator("#explore-load-status")).toHaveText("No more posts to show.");
  await expect(page.locator(".explore-feature-card").first()).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect.poll(() => page.locator("#trending-posts").evaluate((element) =>
    getComputedStyle(element).columnCount
  )).toBe("3");
  await degreeResponse;
});

test("styles Explore cards, hashtags, and section spacing for the light theme", async ({ page }) => {
  await mockSupabase(page, { includeExplorePost: true });
  await loginAs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/explore", { waitUntil: "domcontentloaded" });

  const hashtag = page.locator("#trending-hashtags .trending-hashtag").first();
  await expect(hashtag).toBeVisible();
  await expect(hashtag.locator("svg.trending-hashtag-icon")).toHaveCount(1);
  await expect(hashtag).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await hashtag.hover();
  await expect(hashtag).toHaveCSS("background-color", "rgb(243, 244, 246)");

  const card = page.locator(".explore-grid-card").first();
  await expect(card).toBeVisible();
  await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(card).toHaveCSS("border-color", "rgb(239, 243, 244)");
  await expect(card).toHaveCSS("border-radius", "12px");
  await expect(card).toHaveCSS("box-shadow", "none");
  await expect(card.locator(".explore-grid-text-card")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(card.locator(".explore-grid-title")).toHaveCSS("color", "rgb(15, 20, 25)");
  await expect(card.locator(".explore-grid-excerpt")).toHaveCSS("color", "rgb(83, 100, 113)");
  await expect(page.locator(".explore-grid")).toHaveCSS("column-gap", "16px");
  await expect(card).toHaveCSS("margin-bottom", "16px");
  await expect(page.locator("#top-posts-heading")).toHaveCSS("font-weight", "600");
  await expect(page.locator("#trending-hashtags-heading")).toHaveCSS("color", "rgb(10, 10, 10)");
  await expect(page.locator(".social-intro")).toHaveCSS("padding", "24px 20px");
  await expect(page.locator("#explore-status")).toHaveCSS("padding", "12px 16px");
  await expect(page.locator(".site-footer-links a")).toHaveText([
    "Support",
    "System Status",
    "Careers",
    "Terms of Use",
    "Report Security Issues",
    "Privacy Policy",
  ]);
  await expect(page.locator(".site-footer-copyright")).toHaveText("© 2026 iConi.in. All rights reserved.");
  await expect(page.locator(".site-footer-attribution")).toHaveText("Rdelab Technologies");
  await expect(page.locator(".site-footer-meta")).toHaveCSS("display", "flex");
  await expect(page.locator(".site-footer-meta")).toHaveCSS("justify-content", "center");
  await expect(page.locator(".site-footer-meta")).toContainText("•");
  await expect(page.locator(".site-footer-meta")).toHaveCSS("font-size", "14px");
  await expect(page.locator(".site-footer-links")).toHaveCSS("font-size", "14px");
  await expect(page.locator(".site-footer-links a").first()).toHaveCSS("color", "rgb(107, 114, 128)");
  await expect(page.locator('section[aria-labelledby="top-posts-heading"]')).toHaveCSS("row-gap", "16px");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".explore-grid")).toHaveCSS("column-count", "2");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("debounces global search from Explore while keeping manual submit available", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.goto("/explore", { waitUntil: "domcontentloaded" });

  const searchInput = page.locator("#global-search-input");
  await searchInput.fill("iconi");
  await expect(page).toHaveURL(/\/search\?q=iconi$/);
  await expect(page.locator("#global-search-input")).toHaveValue("iconi");

  await page.goto("/explore", { waitUntil: "domcontentloaded" });
  await page.locator("#global-search-input").fill("community");
  await page.locator("#global-search-form button[type=submit]").click();
  await expect(page).toHaveURL(/\/search\?q=community$/);
});
