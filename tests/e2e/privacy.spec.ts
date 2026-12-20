import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("saves Ghost Mode and a Panic PIN in privacy settings", async ({ page }) => {
  const state = await mockSupabase(page);
  await loginAs(page);
  await page.goto("/settings/privacy");

  await page.locator("#ghost-mode-toggle").check();
  await page.locator("#panic-pin").fill("123456");
  await page.locator("#panic-pin-confirm").fill("123456");
  await page.locator("#privacy-controls-submit").click();

  await expect(page.locator("#privacy-controls-status")).toContainText("Privacy settings saved.");
  await expect(page.locator("#ghost-mode-indicator")).toBeVisible();
  expect(state.ghostMode).toBe(true);
  expect(state.hasPanicPin).toBe(true);
});

test("Panic immediately locks every protected page and validates unlock PINs", async ({ page }) => {
  const state = await mockSupabase(page, { hasPanicPin: true });
  await loginAs(page);

  await page.locator("#panic-lock-button").click();
  await expect(page.locator("#panic-lock-dialog")).toBeVisible();
  await page.locator("#panic-lock-pin").fill("123456");
  await page.locator("#panic-lock-submit").click();

  await expect(page.locator("#panic-lock-title")).toHaveText("Account Locked");
  await expect(page.locator("#panic-unlock-form")).toBeVisible();
  expect(state.isPanicked).toBe(true);

  await page.goto("/settings/privacy");
  await expect(page.locator("#panic-lock-title")).toHaveText("Account Locked");
  await expect(page.locator(".feed-page-layout")).toHaveJSProperty("inert", true);

  await page.locator("#panic-unlock-pin").fill("000000");
  await page.locator("#panic-unlock-submit").click();
  await expect(page.locator("#panic-lock-status")).toContainText("Panic PIN is incorrect");
  expect(state.isPanicked).toBe(true);

  await page.locator("#panic-unlock-pin").fill("123456");
  await page.locator("#panic-unlock-submit").click();
  await expect(page.locator("#panic-lock-screen")).toBeHidden();
  expect(state.isPanicked).toBe(false);
});
