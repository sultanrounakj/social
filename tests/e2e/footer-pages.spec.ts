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
    { label: "Community Guidelines", path: "/community-guidelines", heading: "Community Guidelines" },
    { label: "Delete Account", path: "/delete-account", heading: "Delete your account" },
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

test("publishes complete legal and account deletion routes", async ({ page }) => {
  for (const route of [
    { path: "/privacy", text: "Groq and/or Google Gemini" },
    { path: "/terms", text: "at least 18 years old" },
    { path: "/support", text: "Frequently asked questions" },
    { path: "/community-guidelines", text: "Report, block, and get help" },
    { path: "/delete-account", text: "Settings → Account" },
  ]) {
    const response = await page.goto(route.path, { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
    await expect(page.locator("main")).toContainText(route.text);
  }

  const aliasResponse = await page.request.get("/account/delete", { maxRedirects: 0 });
  expect(aliasResponse.status()).toBe(301);
  expect(aliasResponse.headers().location).toBe("/delete-account");
});

test("uses a consistent responsive layout on all public information pages", async ({ page }) => {
  const routes = [
    { path: "/delete-account", heading: "Delete your account" },
    { path: "/community-guidelines", heading: "Community Guidelines" },
    { path: "/privacy", heading: "Privacy Policy" },
    { path: "/terms", heading: "Terms of Use" },
    { path: "/support", heading: "Support" },
  ];

  for (const route of routes) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const response = await page.goto(route.path, { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(route.heading);
    await expect(page.locator(".site-header")).toBeVisible();
    await expect(page.locator(".info-hero")).toBeVisible();
    await expect(page.locator(".info-card")).toBeVisible();
    await expect(page.locator(".navigation .nav-cta")).toBeVisible();
    const shell = await page.locator(".info-shell").boundingBox();
    if (!shell) throw new Error("The information page layout bounds could not be measured.");
    expect(shell.width).toBeLessThanOrEqual(1120);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#public-menu-toggle")).toBeVisible();
    await expect(page.locator(".info-hero")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }

  await page.goto("/delete-account");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#public-menu-toggle").click();
  await expect(page.locator("#public-menu-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#primary-navigation .nav-cta")).toBeVisible();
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
  await page.goto("/social", { waitUntil: "domcontentloaded" });

  await page.locator("#feed-more-menu > summary").click();
  const blogLink = page.locator(".feed-blog-link");
  await expect(blogLink).toBeVisible();
  await expect(blogLink).toHaveAttribute("href", "/blog");

  await page.goto("/blog", { waitUntil: "domcontentloaded" });
  const journalLink = page.locator(".publication-journal-link");
  await expect(journalLink).toBeVisible();
  await expect(journalLink).toHaveAttribute("aria-current", "page");
});
