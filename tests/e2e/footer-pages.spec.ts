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
    await expect(page.locator(".site-footer-copyright")).toHaveCSS("white-space", "nowrap");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }

  await page.goto("/settings/people", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".privacy-tabs")).toBeVisible();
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
