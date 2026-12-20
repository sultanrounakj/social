import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("shares the X-style shell across internal pages", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const path of [
    "/explore",
    "/arcade",
    "/saved",
    "/messages",
    "/profile",
    "/groups",
    "/pages",
    "/events",
    "/jobs",
    "/write",
    "/settings/notifications",
  ]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.locator(".feed-sidebar-left")).toBeVisible();
    await expect(page.locator(".feed-sidebar-right")).toBeVisible();
    await expect(page.locator(".social-header")).toHaveCount(0);
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(247, 247, 245)");
  }

  await expect(page.locator('.feed-settings-links a[aria-current="page"]')).toHaveText("Notifications");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".feed-sidebar-left")).toBeHidden();
  await expect(page.locator(".feed-sidebar-right")).toBeHidden();
  await expect(page.locator(".feed-bottom-nav")).toBeVisible();
  await expect(page.locator(".feed-mobile-settings")).toBeVisible();
  await page.locator("#feed-mobile-menu-button").click();
  await expect(page.locator(".feed-sidebar-left")).toBeVisible();
  await page.locator(".feed-account-menu > summary").click();
  await expect(page.locator("#social-logout")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("centers settings pages and the More directory in the shared shell", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const path of [
    "/settings/account",
    "/settings/profile",
    "/settings/privacy",
    "/settings/notifications",
    "/settings/security",
    "/settings/resume",
    "/settings/professional-profile",
  ]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.locator(".feed-sidebar-left")).toBeVisible();
    await expect(page.locator(".feed-sidebar-right")).toBeVisible();
    await expect(page.locator(".settings-section-nav")).toBeVisible();
    await expect(page.locator(".settings-section-nav a")).toHaveCount(6);
    const width = await page.locator(".settings-dashboard").evaluate((element) =>
      element.getBoundingClientRect().width
    );
    expect(width).toBeLessThanOrEqual(600);
    expect(await page.locator(".feed-page-layout").evaluate((element) =>
      getComputedStyle(element).gridTemplateColumns
    )).toBe("275px 600px 350px");
  }
  await expect(page).toHaveURL(/\/settings\/profile$/);

  await page.goto("/more", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".feed-sidebar-left")).toBeVisible();
  await expect(page.locator(".feed-sidebar-right")).toBeVisible();
  await expect(page.locator("#more-heading")).toBeVisible();
  await expect(page.locator(".more-page-links a")).toHaveCount(8);
  const moreLinks = page.locator(".more-page-links");
  await expect(moreLinks).toHaveCSS("border-radius", "16px");
  await expect(moreLinks).toHaveCSS("border-top-color", "rgb(239, 243, 244)");
  await expect(moreLinks).toHaveCSS("box-shadow", "none");
  await expect(moreLinks.locator("a").nth(1)).toHaveCSS("border-top-width", "1px");
  const [listBounds, rowBounds] = await Promise.all([
    moreLinks.boundingBox(),
    moreLinks.locator("a").first().boundingBox(),
  ]);
  if (!listBounds || !rowBounds) throw new Error("The More list bounds could not be measured.");
  expect(rowBounds.width).toBeCloseTo(listBounds.width - 2, 0);
  await moreLinks.locator("a").first().hover();
  await expect(moreLinks.locator("a").first()).toHaveCSS("background-color", "rgb(248, 251, 255)");

  await page.goto("/profile", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".ai-mate-promo")).toHaveCSS("border-radius", "16px");
  await expect(page.locator(".ai-mate-promo")).toHaveCSS("border-top-color", "rgb(239, 243, 244)");
  await expect(page.locator(".ai-mate-promo p:not(.social-kicker)")).toHaveCSS("font-size", "12px");

  await page.goto("/settings/account", { waitUntil: "domcontentloaded" });
  const usernameInput = page.locator("#delete-username");
  await expect(usernameInput).toHaveCSS("padding", "9px 11px");
  await expect(usernameInput).toHaveCSS("border-radius", "14px");
  await expect(usernameInput).toHaveCSS("background-color", "rgb(242, 244, 247)");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings/profile", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".settings-section-nav")).toBeVisible();
  await expect(page.locator(".feed-sidebar-left")).toBeHidden();
  await expect(page.locator(".feed-sidebar-right")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("styles Professional Profile inputs and aligns primary save actions", async ({ page }) => {
  await mockSupabase(page, { includeProfessionalEntries: true });
  await loginAs(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/settings/profile", { waitUntil: "domcontentloaded" });

  const editorColumns = await page.locator(".professional-editor-grid").evaluate((element) =>
    getComputedStyle(element).gridTemplateColumns
  );
  expect(editorColumns.split(" ")).toHaveLength(1);

  const title = page.locator('#experience-add-form input[name="title"]');
  await expect(title).toBeVisible();
  await expect(title).toHaveCSS("background-color", "rgb(242, 244, 247)");
  await expect(title).toHaveCSS("border-top-width", "1px");
  await expect(title).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(title).toHaveCSS("padding", "12px 16px");
  await expect(title).toHaveCSS("border-radius", "14px");
  await expect(title).toHaveCSS("font-size", "15px");
  await title.focus();
  await expect(title).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(title).not.toHaveCSS("box-shadow", "none");

  const date = page.locator('#experience-add-form input[name="start_date"]');
  await expect(date).toHaveCSS("font-size", "15px");
  await expect(date).toHaveCSS("padding-right", "16px");
  await expect(date).toHaveCSS("cursor", "pointer");

  const addButton = page.getByRole("button", { name: "Add experience" });
  await expect(addButton).toHaveCSS("justify-self", "end");
  await expect(addButton).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(addButton).toHaveCSS("background-color", "rgb(91, 94, 244)");

  const saveButton = page.getByRole("button", { name: "Save changes" }).first();
  await expect(saveButton).toHaveClass(/primary-button/);
  await expect(saveButton).toHaveCSS("background-color", "rgb(91, 94, 244)");
  const [saveBounds, actionsBounds] = await Promise.all([
    saveButton.boundingBox(),
    saveButton.locator("..").boundingBox(),
  ]);
  if (!saveBounds || !actionsBounds) throw new Error("The save action bounds could not be measured.");
  expect(Math.abs(saveBounds.x + saveBounds.width - actionsBounds.x - actionsBounds.width)).toBeLessThan(2);
});

test("shows Arcade XP progress, profile achievements, and the tap-sprint preview", async ({ page }) => {
  await mockSupabase(page);
  await loginAs(page);

  await expect(page.locator("#feed-account-xp")).toHaveText("Level 2 · 150 XP");
  await expect(page.locator("#feed-account-xp-bar")).toHaveAttribute("aria-valuenow", "25");

  await page.goto("/profile", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#profile-xp-level")).toHaveText("Level 2");
  await expect(page.locator("#profile-xp-total")).toHaveText("150 XP");
  await expect(page.locator("#profile-badges")).toContainText(
    "Your first badge will appear here as you take part in the community.",
  );

  await page.goto("/arcade", { waitUntil: "commit", timeout: 60_000 });
  await expect(page.locator("#arcade-heading")).toHaveText("Tejoc Arcade", { timeout: 30_000 });
  await expect(page.locator("#arcade-coming-heading")).toHaveText("A little more play is on its way.");
  await page.getByRole("button", { name: "Start sprint" }).click();
  await page.getByRole("button", { name: "Tap", exact: true }).click({ clickCount: 2 });
  await expect(page.locator("#arcade-score")).toHaveText("2");
  await expect(page.locator("#arcade-game-status")).toContainText("Sprint started");
});
