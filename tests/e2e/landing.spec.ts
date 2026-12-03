import { expect, test } from "@playwright/test";

test("tells iConi's story with product mockups and fits mobile screens", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");

  await expect(page.getByRole("heading", { name: /A social space for the parts that make you, you/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /Join the Beta/ }).first()).toHaveAttribute("href", "/signup");
  await expect(page.getByRole("link", { name: "Explore iConi" })).toHaveAttribute("href", "#features");
  await expect(page.locator(".hero-stage")).toHaveAttribute("aria-label", /Illustrative iConi feed/);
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
  await expect(page.getByRole("heading", { name: /Your social life deserves more than a scroll/ })).toBeVisible();
  await expect(page.locator(".comparison-old")).toContainText("An algorithm decides what gets seen");
  await expect(page.locator(".comparison-iconi")).toContainText("Ghost Mode");
  await expect(page.locator("#roadmap")).toContainText("PHASE 01");
  await expect(page.locator("#roadmap")).toContainText("LIVE NOW");
  await expect(page.locator("#roadmap")).toContainText("iConi for Android");
  await expect(page.locator("#roadmap")).toContainText("end-to-end encrypted DMs");
  await expect(page.getByRole("heading", { name: /Ready to shape the future of social/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Join the Beta" }).last()).toHaveAttribute("href", "/signup");

  await expect(page.locator(".menu-toggle")).toBeVisible();
  await page.locator(".menu-toggle").click();
  await expect(page.locator(".menu-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#primary-navigation")).toContainText("Roadmap");
  await page.keyboard.press("Escape");
  await expect(page.locator(".menu-toggle")).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
