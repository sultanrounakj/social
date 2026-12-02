import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("shows the four-step onboarding and saves optional security PINs", async ({ page }) => {
  const state = await mockSupabase(page, { onboardingCompleted: false });
  await loginAs(page);

  const dialog = page.locator("#onboarding-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Welcome to iConi" })).toBeVisible();
  await page.locator("#onboarding-next").click();
  await expect(dialog.getByRole("heading", { name: "Level Up" })).toBeVisible();
  await page.locator("#onboarding-next").click();
  await expect(dialog.getByRole("heading", { name: "AI Companion & Summarizer" })).toBeVisible();
  await page.locator("#onboarding-next").click();
  await expect(dialog.getByRole("heading", { name: "Your Privacy is Absolute" })).toBeVisible();

  await dialog.getByLabel("Panic PIN", { exact: true }).fill("123456");
  await dialog.getByLabel("Confirm Panic PIN").fill("123456");
  await dialog.getByLabel("Vault PIN", { exact: true }).fill("2468");
  await dialog.getByLabel("Confirm Vault PIN").fill("2468");
  await page.locator("#onboarding-complete").click();

  await expect(dialog).toBeHidden();
  expect(state.onboardingCompleted).toBe(true);
  expect(state.hasPanicPin).toBe(true);
  expect(state.vaultPin).toBe("2468");

  await page.goto("/arcade");
  await expect(dialog).toBeHidden();
});

test("allows completing onboarding without setting optional PINs", async ({ page }) => {
  const state = await mockSupabase(page, { onboardingCompleted: false });
  await loginAs(page);

  for (let step = 0; step < 3; step += 1) {
    await page.locator("#onboarding-next").click();
  }
  await expect(page.getByRole("heading", { name: "Your Privacy is Absolute" })).toBeVisible();
  await expect(page.getByText("Set up your PINs (Optional)")).toBeVisible();
  await page.locator("#onboarding-complete").click();

  await expect(page.locator("#onboarding-dialog")).toBeHidden();
  await expect.poll(() => state.onboardingCompleted).toBe(true);
  expect(state.hasPanicPin).toBe(false);
  expect(state.vaultPin).toBeNull();
});

test("closes onboarding from the privacy step without setting PINs", async ({ page }) => {
  const state = await mockSupabase(page, { onboardingCompleted: false });
  await loginAs(page);

  for (let step = 0; step < 3; step += 1) {
    await page.locator("#onboarding-next").click();
  }
  const dialog = page.locator("#onboarding-dialog");
  await page.getByRole("button", { name: "Close onboarding" }).click();

  await expect(dialog).toBeHidden();
  await expect.poll(() => state.onboardingCompleted).toBe(true);
  expect(state.hasPanicPin).toBe(false);
  expect(state.vaultPin).toBeNull();
  await expect(page.locator("#onboarding-toast")).toContainText(
    "You can set up your PIN later in Settings.",
  );
});

test("defaults to incomplete onboarding if its status lookup fails", async ({ page }) => {
  await mockSupabase(page, { failOnboardingStatus: true });
  await loginAs(page);

  await expect(page.locator("#onboarding-dialog")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Welcome to iConi" })).toBeVisible();
  await expect(page.locator("#social-live-status")).not.toContainText("onboarding status could not be checked");
});

test("continues into the app if saving optional PINs fails", async ({ page }) => {
  const state = await mockSupabase(page, { onboardingCompleted: false, failPinSetup: true });
  await loginAs(page);
  const dialog = page.locator("#onboarding-dialog");
  for (let step = 0; step < 3; step += 1) {
    await page.locator("#onboarding-next").click();
  }
  await dialog.getByLabel("Panic PIN", { exact: true }).fill("123456");
  await dialog.getByLabel("Confirm Panic PIN").fill("123456");
  await page.locator("#onboarding-complete").click();

  await expect(page.locator("#onboarding-dialog")).toBeHidden();
  await expect(page.locator("#onboarding-toast")).toContainText(
    "Could not save PINs, but you can set them later in Settings.",
  );
  await expect(page.locator("#onboarding-toast")).toHaveClass(/onboarding-toast-error/);
  expect(state.onboardingCompleted).toBe(false);
  expect(state.hasPanicPin).toBe(false);
  await page.goto("/arcade");
  await expect(page.locator("#onboarding-dialog")).toBeHidden();
});

test("does not block onboarding when the Edge Function is unavailable", async ({ page }) => {
  await mockSupabase(page, { onboardingCompleted: false, failCompleteOnboarding: true });
  await loginAs(page);
  for (let step = 0; step < 3; step += 1) {
    await page.locator("#onboarding-next").click();
  }
  await page.locator("#onboarding-complete").click();

  await expect(page.locator("#onboarding-dialog")).toBeHidden();
  await expect(page.locator("#onboarding-toast")).toContainText(
    "Could not save PINs, but you can set them later in Settings.",
  );
  await expect(page.locator("#onboarding-toast")).toHaveClass(/onboarding-toast-error/);
  await page.goto("/arcade");
  await expect(page.locator("#onboarding-dialog")).toBeHidden();
});
