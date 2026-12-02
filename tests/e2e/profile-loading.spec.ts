import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("loads profile and empty follow requests when optional badges fail", async ({ page }) => {
  await mockSupabase(page, { failProfileBadges: true });
  await loginAs(page);
  let profileReadAuthorization: string | undefined;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/rest/v1/profiles") {
      profileReadAuthorization = request.headers().authorization;
    }
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/profile", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#profile-handle")).toHaveText("@e2e-user");
  await expect.poll(() => profileReadAuthorization).toMatch(/^Bearer \S+$/);
  await expect(page.locator("#profile-bio")).toHaveValue("");
  await expect(page.locator("#request-count")).toHaveText("0");
  await expect(page.locator("#request-list .people-empty")).toHaveText("No follow requests yet.");
  await expect(page.locator("#connection-list .people-empty")).toHaveText("Accepted follows will appear here.");
  await expect(page.locator("#profile-badges")).toContainText("Your achievements could not be loaded.");
  await expect(page.locator("#profile-status")).toBeHidden();

  const about = page.locator('section[aria-labelledby="profile-edit-heading"]');
  const search = page.locator('section[aria-labelledby="people-heading"]');
  const requests = page.locator("#follow-requests");
  const [aboutBounds, searchBounds, requestBounds] = await Promise.all([
    about.boundingBox(),
    search.boundingBox(),
    requests.boundingBox(),
  ]);
  if (!aboutBounds || !searchBounds || !requestBounds) throw new Error("Profile cards could not be measured.");
  expect(searchBounds.x).toBeCloseTo(aboutBounds.x, 0);
  expect(searchBounds.width).toBeCloseTo(aboutBounds.width, 0);
  expect(searchBounds.y).toBeGreaterThan(aboutBounds.y);
  expect(requestBounds.y).toBeGreaterThan(searchBounds.y);
  await expect(about).toHaveCSS("padding", "24px");
  await expect(search).toHaveCSS("padding", "24px");
  await expect(page.locator(".ai-mate-promo .primary-button")).toHaveCSS("display", "flex");
  await expect(page.locator(".ai-mate-promo .primary-button")).toHaveCSS("padding", "8px 16px");
  await expect(page.locator(".ai-mate-promo .primary-button")).toHaveCSS("align-items", "center");
  await expect(page.locator(".ai-mate-promo .primary-button")).toHaveCSS("justify-content", "center");

  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("renders incoming follow requests returned by the profile connection query", async ({ page }) => {
  await mockSupabase(page, { includeFollowRequest: true });
  await loginAs(page);
  await page.goto("/profile", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#profile-handle")).toHaveText("@e2e-user");
  await expect(page.locator("#request-count")).toHaveText("1");
  await expect(page.locator("#request-list")).toContainText("Mira Chen");
  await expect(page.locator("#request-list").getByRole("button", { name: "Accept" })).toBeVisible();
  await expect(page.locator("#request-list").getByRole("button", { name: "Decline" })).toBeVisible();
});
