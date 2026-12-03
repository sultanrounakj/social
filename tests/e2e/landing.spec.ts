import { expect, test } from "@playwright/test";

test("explains iConi, supports feature tabs, and fits mobile screens", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "The Next Generation Social Space." })).toBeVisible();
  await expect(page.getByRole("link", { name: /Join the Beta/ }).first()).toHaveAttribute("href", "/signup");
  await expect(page.getByRole("link", { name: /See Features/ })).toHaveAttribute("href", "#ecosystem");
  await expect(page.getByRole("heading", { name: "What is iConi?" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect & discover" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Level up", exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "Privacy" }).click();
  await expect(page.locator("#panel-privacy")).toBeVisible();
  await expect(page.locator("#panel-ai")).toBeHidden();
  await expect(page.getByRole("tab", { name: "Privacy" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Professional" }).click();
  await expect(page.locator("#panel-professional")).toContainText("Jobs, Articles & more");

  await page.getByRole("tab", { name: "Video & stories" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "AI tools" })).toBeFocused();
  await expect(page.locator("#panel-ai")).toBeVisible();

  const freeQuestion = page.locator(".faq-item").filter({ hasText: "Is iConi free?" });
  await freeQuestion.locator("summary").click();
  await expect(freeQuestion).toHaveAttribute("open", "");
  await expect(page.locator("#roadmap")).toContainText("Audio Spaces");
  await expect(page.locator("#roadmap")).toContainText("Exploring");
  await expect(page.getByRole("link", { name: "Create Account" })).toHaveAttribute("href", "/signup");

  await expect(page.locator(".menu-toggle")).toBeVisible();
  await page.locator(".menu-toggle").click();
  await expect(page.locator(".menu-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#primary-navigation")).toContainText("Roadmap");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByRole("heading", { name: "The future is being built." })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
