import { expect, test } from "@playwright/test";

test("landing page explains iConi, links to auth, and fits a 320px viewport", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Why iConi?" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Level Up Your Social Life" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your AI Companion" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Absolute Privacy" })).toBeVisible();
  await expect(page.locator(".mobile-login")).toHaveAttribute("href", "/login");
  await expect(page.getByRole("link", { name: /Join iConi Beta/ }).first()).toHaveAttribute("href", "/signup");
  await expect(page.locator(".site-footer-columns, .site-footer-nav")).toHaveCount(0);
  await expect(page.locator(".site-footer-logo")).toHaveCount(0);
  await expect(page.locator(".site-footer-brand")).toHaveCount(0);
  await expect(page.locator(".site-footer")).toContainText("© 2026 iConi.in. All rights reserved.");
  await expect(page.locator(".site-footer")).toContainText("Built with ❤️ by Rdelab Technologies");
  await expect(page.locator(".site-footer-bottom")).toContainText("Privacy Policy");
  await expect(page.locator(".site-footer-bottom a[href='/privacy']")).toHaveCount(1);
  await expect(page.locator(".site-footer-bottom a[href='/terms']")).toHaveCount(1);
  await expect(page.locator(".site-footer-bottom a[href='#']")).toHaveText("Rdelab Technologies");
  await expect(page.locator(".site-footer")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("display", "flex");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("justify-content", "center");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("align-items", "center");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("flex-wrap", "wrap");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("gap", "16px");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("font-size", "14px");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("color", "rgb(107, 114, 128)");
  await expect(page.locator(".site-footer-bottom")).toHaveCSS("text-align", "center");
  await expect(page.locator(".site-footer a[href='/terms']")).toHaveText("Terms of Service");
  await expect(page.locator(".float-note")).toContainText("when we share.");
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
    "content",
    "iConi - The Next-Gen Social Platform",
  );
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute(
    "content",
    "Join iConi Beta: A premium social space with XP, Arcade, AI Mates, and absolute privacy (Ghost Mode & Secret Vault).",
  );
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", "https://iconi.in");
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    "https://iconi.in/og-iconi-banner.png",
  );
  await expect(page.locator('meta[property="og:image:width"]')).toHaveAttribute("content", "1200");
  await expect(page.locator('meta[property="og:image:height"]')).toHaveAttribute("content", "630");
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute("sizes", "any");

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator(".app-widgets")).toBeVisible();
  expect(
    await page.locator(".app-content").evaluate((element) =>
      getComputedStyle(element).gridTemplateColumns.split(" ").length
    ),
  ).toBe(3);
  await expect(page.locator(".site-footer-bottom")).toBeVisible();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
