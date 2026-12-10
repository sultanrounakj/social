import { expect, test } from "@playwright/test";

test("offers the browser install prompt to mobile visitors", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const prevented = await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.defineProperties(event, {
      prompt: { value: async () => undefined },
      userChoice: { value: Promise.resolve({ outcome: "accepted", platform: "web" }) },
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

  expect(prevented).toBe(true);
  const banner = page.locator("#pwa-install-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Install iConi for the best experience");
  await expect(banner.getByRole("button", { name: "Install" })).toBeVisible();
  await expect(banner.getByRole("button", { name: "Not now" })).toBeVisible();
});

test("shows iOS Add to Home Screen instructions in a dismissible modal", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const modal = page.getByRole("dialog", { name: "Install iConi" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("Tap the Share icon at the bottom, then select 'Add to Home Screen'.");
  await modal.getByRole("button", { name: "Not now" }).click();
  await expect(modal).toBeHidden();
});
