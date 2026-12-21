import { expect, test } from "@playwright/test";

test("tells Tejoc's story with product mockups and fits mobile screens", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 320, height: 800 });
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle(/Tejoc/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://tejoc.com");
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    "content",
    "https://tejoc.com/og-tejoc-banner.png",
  );
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute(
    "content",
    "https://tejoc.com/og-tejoc-banner.png",
  );

  await expect(page.locator(".signal-group")).toHaveCount(2);
  await expect(page.locator(".signal-track")).toHaveCSS("animation-name", "signal-scroll");
  await expect(page.locator(".signal-group").nth(1)).toHaveAttribute("aria-hidden", "true");
  await expect(page.getByRole("heading", { name: /Spill the Tea\. Get Roasted\. Vanish\./ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Join the Tea Party/ }).first()).toHaveAttribute("href", "/signup");
  await expect(page.locator(".install-note")).toHaveText("💡 No app download required. Add to Home Screen for the full app experience.");
  await expect(page.getByRole("link", { name: /See what’s brewing/ })).toHaveAttribute("href", "#tea-room");
  await expect(page.locator(".hero-stage")).toHaveAttribute("aria-label", /Illustrative Tejoc feed/);
  await expect(page.getByRole("heading", { name: /A little bit of everything/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /A thought partner/ })).toBeVisible();
  await expect(page.locator(".bubble-ai")).toContainText("one small invitation");
  await expect(page.locator(".xp-bar-fill")).toBeAttached();
  await expect(page.getByRole("heading", { name: /More choice/ })).toBeVisible();
  await expect(page.locator(".mini-job")).toContainText("Product Designer");
  await expect(page.locator(".mini-article")).toContainText("Designing for better communities");
  await expect(page.getByRole("heading", { name: /Three steps/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect & discover" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Chat & earn XP" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "The Tea Room: 100% Anonymous." })).toBeVisible();
  await expect(page.locator(".tea-preview")).toContainText("Not a user profile");
  await expect(page.locator(".tea-preview")).toContainText("Upvote");
  await expect(page.getByRole("link", { name: /Step into the Tea Room/ })).toHaveAttribute("href", "/tea-room");
  await expect(page.getByRole("heading", { name: /Roast or Toast/ })).toBeVisible();
  await expect(page.locator(".roast-xp-card")).toContainText("ROAST MASTER");
  await expect(page.getByRole("link", { name: /Meet the Roast Board/ })).toHaveAttribute("href", "/arcade#roast-board");
  await expect(page.getByRole("heading", { name: /Gossip in the shadows/ })).toBeVisible();
  await expect(page.locator(".voice-note-heading")).toContainText("00:10");
  await expect(page.locator(".vanish-spotlight")).toContainText("best-effort");
  await expect(page.getByRole("heading", { name: /Your social life deserves more than a scroll/ })).toBeVisible();
  await expect(page.locator(".comparison-old")).toContainText("Family watching every update");
  await expect(page.locator(".comparison-tejoc")).toContainText("Anonymous Tea Room confessions");
  await expect(page.locator("#roadmap")).toContainText("PHASE 01");
  await expect(page.locator("#roadmap")).toContainText("LIVE NOW");
  await expect(page.locator("#roadmap")).toContainText("Tejoc for Android");
  await expect(page.locator("#roadmap")).toContainText("end-to-end encrypted DMs");
  await expect(page.locator(".roadmap-pricing")).toContainText("FREE TO JOIN NOW");
  await expect(page.locator(".roadmap-pricing")).toContainText("Premium features are on the way.");
  await expect(page.getByRole("heading", { name: /Ready to join the Tea Party/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Join the Tea Party" }).last()).toHaveAttribute("href", "/signup");

  await expect(page.locator(".menu-toggle")).toBeVisible();
  await page.locator(".menu-toggle").click();
  await expect(page.locator(".menu-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#primary-navigation")).toContainText("Roadmap");
  await expect(page.locator("#primary-navigation").getByRole("link", { name: "Blog" })).toHaveAttribute("href", "/blog");
  await expect(page.locator("#primary-navigation")).toContainText("Roast & Toast");
  await page.keyboard.press("Escape");
  await expect(page.locator(".menu-toggle")).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(page.locator(".menu-toggle")).toBeVisible();
  await page.locator(".menu-toggle").click();
  await expect(page.locator("#primary-navigation")).toContainText("Tea Room");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".signal-track")).toHaveCSS("animation-name", "none");
  await expect(page.locator(".signal-group").first()).toHaveCSS("justify-content", "center");
  await expect(page.locator(".signal-group").nth(1)).toBeHidden();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("opens Blog from the landing page navigation", async ({ page }) => {
  await page.route("**/blog", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<main>Blog</main>" })
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator(".menu-toggle").click();

  const blogLink = page.locator("#primary-navigation").getByRole("link", { name: "Blog" });
  await expect(blogLink).toHaveAttribute("href", "/blog");
  await blogLink.click();
  await expect(page).toHaveURL(/\/blog$/);
});
