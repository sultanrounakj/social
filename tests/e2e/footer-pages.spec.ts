import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("footer links open the requested informational pages", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const routes = [
    { label: "Support", path: "/support", heading: "Support" },
    { label: "System Status", path: "/system-status", heading: "System Status" },
    { label: "Careers", path: "/careers", heading: "Careers" },
    { label: "Terms of Use", path: "/terms", heading: "Terms of Use" },
    { label: "Report Security Issues", path: "/report-security", heading: "Report Security Issues" },
    { label: "Privacy Policy", path: "/privacy", heading: "Privacy Policy" },
  ];

  for (const route of routes) {
    const link = page.locator(".site-footer").getByRole("link", { name: route.label });
    await expect(link).toHaveAttribute("href", route.path);
    await page.goto(route.path, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1 })).toContainText(route.heading);
    await expect(page.locator(".site-footer-copyright")).toHaveCSS("white-space", "normal");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }

  await page.goto("/settings/people", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".privacy-tabs")).toBeVisible();
});

test("keeps the footer in one desktop row and wraps cleanly at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");

  const row = page.locator(".site-footer-row");
  await expect(row).toHaveCSS("display", "flex");
  await expect(row).toHaveCSS("flex-wrap", "wrap");
  await expect(row).toHaveCSS("justify-content", "center");
  await expect(row).toHaveCSS("align-items", "center");
  await expect(row).toHaveCSS("gap", "8px");
  const [linksBounds, copyrightBounds] = await Promise.all([
    page.locator(".site-footer-links").boundingBox(),
    page.locator(".site-footer-copyright").boundingBox(),
  ]);
  if (!linksBounds || !copyrightBounds) throw new Error("Footer content could not be measured.");
  expect(Math.abs(linksBounds.y - copyrightBounds.y)).toBeLessThan(2);

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.locator(".site-footer-copyright")).toHaveCSS("white-space", "normal");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("Blog is available in More navigation and active on blog pages", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.goto("/blog", { waitUntil: "domcontentloaded" });

  const blogLink = page.locator(".feed-blog-link");
  await expect(blogLink).toBeVisible();
  await expect(blogLink).toHaveAttribute("href", "/blog");
  await expect(blogLink).toHaveAttribute("aria-current", "page");
});
