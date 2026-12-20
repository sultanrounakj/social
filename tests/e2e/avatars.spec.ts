import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("uploads a profile picture as WebP and renders it across the app", async ({ page }) => {
  const state = await mockSupabase(page);
  await loginAs(page);
  await page.goto("/settings/profile", { waitUntil: "commit" });

  const preview = page.locator("#settings-avatar-preview");
  await expect(preview).toContainText("EU");

  const imageDataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 16;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in the test browser.");
    context.fillStyle = "#1d9bf0";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  });
  await page.locator("#profile-avatar-file").setInputFiles({
    name: "avatar.png",
    mimeType: "image/png",
    buffer: Buffer.from(imageDataUrl.split(",")[1], "base64"),
  });

  const cropDialog = page.locator("#settings-avatar-dialog");
  await expect(cropDialog).toBeVisible();
  await expect(page.locator("#settings-avatar-cropper-viewport .cropper-view-box")).toBeVisible();
  await expect(page.locator("#settings-avatar-cropper-viewport .cropper-view-box")).toHaveCSS("border-radius", "50%");
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect.poll(() => state.uploadedAvatar).toBeNull();
  await expect(page.locator("#settings-avatar-save")).toBeEnabled();
  const settingsCropCanvas = page.locator("#settings-avatar-cropper-viewport .cropper-canvas");
  const settingsCropStyle = await settingsCropCanvas.getAttribute("style");
  const settingsCropBounds = await settingsCropCanvas.boundingBox();
  if (!settingsCropBounds) throw new Error("The settings avatar crop area could not be measured.");
  await page.mouse.move(
    settingsCropBounds.x + settingsCropBounds.width / 2,
    settingsCropBounds.y + settingsCropBounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    settingsCropBounds.x + settingsCropBounds.width / 2 + 20,
    settingsCropBounds.y + settingsCropBounds.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect.poll(() => settingsCropCanvas.getAttribute("style")).not.toBe(settingsCropStyle);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.locator("#settings-avatar-save").click();

  await expect(page.locator("#profile-avatar-status")).toHaveText("Profile picture updated.");
  expect(state.uploadedAvatar?.path).toMatch(
    /^00000000-0000-4000-8000-000000000001\/avatar\.webp$/,
  );
  expect(state.uploadedAvatar?.contentType).toContain("image/webp");
  expect(state.uploadedAvatar?.bytes).toBeGreaterThan(0);
  expect(state.uploadedAvatar?.bytes).toBeLessThan(2 * 1024 * 1024);
  expect(state.avatarUrl).toContain("/storage/v1/object/public/avatars/");

  await expect(preview.locator("img")).toBeVisible();
  await expect(page.locator("#feed-account-avatar img")).toBeVisible();

  await page.goto("/profile", { waitUntil: "commit" });
  await expect(page.locator("#profile-self-avatar img")).toBeVisible();
});

test("loads profile identity and edits the avatar from its profile page", async ({ page }) => {
  const state = await mockSupabase(page);
  await loginAs(page);
  await page.goto("/profile", { waitUntil: "commit" });

  await expect(page.locator("#profile-handle")).toHaveText("@e2e-user");
  await expect(page.locator("#profile-self-avatar")).toContainText("EU");
  await expect(page.locator("#profile-xp-level")).toHaveText("Level 2");
  state.username = "zyan";
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("tejoc:profile-updated")));
  await expect(page.locator("#feed-account-handle")).toHaveText("@zyan");
  await page.locator("#profile-avatar-edit").click();
  await expect(page.locator("#profile-avatar-dialog")).toBeVisible();

  const imageDataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 16;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in the test browser.");
    context.fillStyle = "#1d9bf0";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  });
  await page.locator("#profile-avatar-file").setInputFiles({
    name: "profile-avatar.png",
    mimeType: "image/png",
    buffer: Buffer.from(imageDataUrl.split(",")[1], "base64"),
  });
  await expect(page.locator("#profile-avatar-cropper-viewport .cropper-view-box")).toBeVisible();
  await expect(page.locator("#profile-avatar-zoom-out")).toBeVisible();
  await expect.poll(() => state.uploadedAvatar).toBeNull();
  await expect(page.locator("#profile-avatar-save")).toBeEnabled();
  const profileCropCanvas = page.locator("#profile-avatar-cropper-viewport .cropper-canvas");
  const profileCropStyle = await profileCropCanvas.getAttribute("style");
  const profileCropBounds = await profileCropCanvas.boundingBox();
  if (!profileCropBounds) throw new Error("The profile avatar crop area could not be measured.");
  await page.mouse.move(
    profileCropBounds.x + profileCropBounds.width / 2,
    profileCropBounds.y + profileCropBounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    profileCropBounds.x + profileCropBounds.width / 2 + 20,
    profileCropBounds.y + profileCropBounds.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect.poll(() => profileCropCanvas.getAttribute("style")).not.toBe(profileCropStyle);
  await page.locator("#profile-avatar-zoom-in").click();
  await page.locator("#profile-avatar-save").click();

  await expect(page.locator("#profile-avatar-dialog")).toBeHidden();
  await expect(page.locator("#profile-self-avatar img")).toBeVisible();
  expect(state.avatarUrl).toContain("/storage/v1/object/public/avatars/");
});
