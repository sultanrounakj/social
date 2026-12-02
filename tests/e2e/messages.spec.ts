import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("filters conversations and keeps the split chat responsive", async ({ page }) => {
  await mockSupabase(page, { includeMessageConversations: true });
  await loginAs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/messages");

  await expect(page.locator(".conversation-item")).toHaveCount(2);
  await expect(page.locator("#conversation-count")).toHaveAttribute("aria-label", "2 conversations");
  await expect(page.locator(".conversation-unread")).toHaveText("2");
  await expect(page.locator('.chat-message[data-own="false"]')).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator('.chat-message[data-own="true"]')).toHaveCSS("background-color", "rgb(219, 234, 254)");

  const search = page.getByRole("searchbox", { name: "Search conversations" });
  await search.fill("mira");
  await expect(page.locator(".conversation-item")).toHaveCount(1);
  await expect(page.locator(".conversation-item")).toContainText("Mira Chen");

  await search.fill("project update");
  await expect(page.locator(".conversation-item")).toHaveCount(1);
  await expect(page.locator(".conversation-item")).toContainText("Tomas Rivera");

  await search.fill("no matching conversation");
  await expect(page.locator(".conversation-list")).toContainText("No conversations match your search.");

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.locator(".feed-bottom-nav")).toBeVisible();
});

test("protects Secret Vault media behind the four-digit PIN", async ({ page }) => {
  const state = await mockSupabase(page, { includeMessageConversations: true });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("tab", { name: "Secret Vault" }).click();

  await expect(page.getByLabel("Four-digit Vault PIN")).toBeVisible();
  await expect(page.locator("#vault-pin-submit")).toHaveText("Set PIN and unlock");
  await page.getByLabel("Four-digit Vault PIN").fill("1234");
  await page.locator("#vault-pin-submit").click();
  await expect(page.locator(".vault-empty")).toContainText("Your Vault is empty");
  await expect(page.locator("#vault-status")).toContainText("Vault unlocked");

  await page.getByRole("tab", { name: "Inbox" }).click();
  await page.getByRole("tab", { name: "Secret Vault" }).click();
  await expect(page.locator("#vault-pin-submit")).toHaveText("Unlock vault");
  await page.getByLabel("Four-digit Vault PIN").fill("9999");
  await page.locator("#vault-pin-submit").click();
  await expect(page.locator("#vault-status")).toContainText("Vault PIN is incorrect.");

  await page.getByRole("tab", { name: "Inbox" }).click();
  await page.getByRole("button", { name: /Mira Chen/ }).click();
  await page.locator("#message-media").setInputFiles({
    name: "private-photo.png",
    mimeType: "image/png",
    buffer: Buffer.from("vault fixture"),
  });
  await page.locator("#send-to-vault").check();
  await page.getByRole("button", { name: "Send to Vault" }).click();
  await expect.poll(() => state.vaultUploadCount).toBe(1);
});

test("opens vanish media for ten seconds and reports PrintScreen best-effort", async ({ page }) => {
  const state = await mockSupabase(page, {
    includeMessageConversations: true,
    includeVanishMessage: true,
  });
  await loginAs(page);
  await page.goto("/messages");

  const openButton = page.getByRole("button", { name: /Open vanish media/ });
  await openButton.click();
  await expect(page.locator(".vanish-media-content")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keyup", { key: "PrintScreen" })));
  await expect(page.locator(".vanish-expired")).toContainText("This vanish media has expired.");
  await expect.poll(() => state.screenshotAlertCount).toBe(1);
});

test("automatically removes opened vanish media after ten seconds", async ({ page }) => {
  await page.clock.install();
  await mockSupabase(page, {
    includeMessageConversations: true,
    includeVanishMessage: true,
  });
  await loginAs(page);
  await page.goto("/messages");
  await page.getByRole("button", { name: /Open vanish media/ }).click();
  await expect(page.locator(".vanish-media-content")).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(page.locator(".vanish-expired")).toContainText("This vanish media has expired.");
});
