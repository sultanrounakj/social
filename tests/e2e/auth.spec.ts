import { expect, test } from "@playwright/test";
import {
  TEST_PASSWORD,
  TEST_USER_EMAIL,
  loginAs,
  mockSupabase,
} from "./helpers/mock-supabase";

test("logs in with valid test credentials", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);

  await expect(page.locator("#feed-heading")).toBeVisible();
});

test("shows an error for an incorrect password", async ({ page }) => {
  await mockSupabase(page);
  await page.goto("/login", { waitUntil: "commit", timeout: 60_000 });
  await page.waitForSelector("#login-submit", { state: "visible", timeout: 30_000 });
  await page.getByLabel("Email or username").fill(TEST_USER_EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(`${TEST_PASSWORD}-wrong`);
  await page.locator("#login-submit").click();

  await expect(page.locator("#login-message")).toContainText("incorrect");
  await expect(page).toHaveURL(/\/login$/);
});
