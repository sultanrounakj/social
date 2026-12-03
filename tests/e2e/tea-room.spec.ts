import { expect, test, type Route } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

test("shows anonymous confessions, routes writes through the function, and fits mobile screens", async ({ page }) => {
  await mockSupabase(page);
  const confessions = [{
    id: "00000000-0000-4000-8000-000000000701",
    college_or_city_tag: "#CollegeLife",
    content: "I miss the people I met in my first year.",
    created_at: "2026-12-03T10:00:00.000Z",
    upvotes: 5,
  }];
  const confessionRequests: unknown[] = [];
  const directTableWrites: string[] = [];

  await page.route("**/rest/v1/confessions*", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "*",
          "access-control-allow-methods": "GET, OPTIONS",
        },
      });
      return;
    }
    if (request.method() !== "GET") {
      directTableWrites.push(request.method());
      await route.fulfill({
        status: 403,
        headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
        body: JSON.stringify({ message: "Direct writes are disabled." }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
      body: JSON.stringify(confessions),
    });
  });

  await page.route("**/functions/v1/submit_confession", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
          "access-control-allow-methods": "POST, OPTIONS",
        },
      });
      return;
    }

    const payload = request.postDataJSON() as {
      action: string;
      collegeOrCityTag?: string;
      content?: string;
      confessionId?: string;
    };
    confessionRequests.push(payload);
    if (payload.action === "submit") {
      if (payload.content?.includes("abusive fixture")) {
        await route.fulfill({
          status: 400,
          headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
          body: JSON.stringify({ message: "Keep it clean, tea without abuse is sweeter." }),
        });
        return;
      }
      confessions.unshift({
        id: "00000000-0000-4000-8000-000000000702",
        college_or_city_tag: payload.collegeOrCityTag ?? "#Other",
        content: payload.content ?? "",
        created_at: "2026-12-03T11:00:00.000Z",
        upvotes: 0,
      });
      await route.fulfill({
        status: 201,
        headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
        body: JSON.stringify({ confession: confessions[0] }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
      body: JSON.stringify({ upvotes: 6 }),
    });
  });

  await loginAs(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/tea-room");

  await expect(page.getByRole("heading", { name: "The Tea Room." })).toBeVisible();
  await expect(page.locator(".tea-room-page")).toHaveCSS("background-image", /linear-gradient/);
  await expect(page.locator(".tea-compose")).toHaveCSS("backdrop-filter", "blur(12px)");
  await expect(page.locator("#tea-room-heading")).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(page.locator(".tea-section-heading h2").first()).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(page.locator(".tea-compose-intro")).toHaveCSS("color", "rgb(209, 213, 219)");
  await expect(page.locator("#confession-submit")).toHaveCSS("background-image", /linear-gradient/);
  expect(await page.locator("#confession-content").evaluate((element) => getComputedStyle(element, "::placeholder").color))
    .toBe("rgb(184, 192, 208)");
  await expect(page.locator(".tea-anonymity-note")).toContainText("No username or account ID is attached");
  await expect(page.locator("#confession-feed")).toContainText("I miss the people I met in my first year.");
  await expect(page.locator("#confession-feed")).not.toContainText("@");
  await expect(page.locator(".confession-card")).toHaveCSS("background-image", /radial-gradient/);
  await expect(page.locator(".confession-content")).toHaveCSS("color", "rgb(255, 255, 255)");
  const upvoteButton = page.getByRole("button", { name: /Upvote confession/ });
  await expect(upvoteButton).toHaveCSS("color", "rgb(209, 213, 219)");
  await upvoteButton.hover();
  await expect(upvoteButton).toHaveCSS("color", "rgb(251, 146, 60)");
  await page.getByRole("button", { name: /Upvote confession/ }).click();
  await expect(page.locator(".upvote-count")).toHaveText("6");

  await page.getByLabel("What’s on your mind?").fill("I have a difficult time asking for help in class.");
  await page.getByRole("button", { name: "Spill it" }).click();
  await expect(page.locator("#tea-room-status")).toContainText("Your confession is in the room");
  expect(confessionRequests).toContainEqual({
    action: "submit",
    collegeOrCityTag: "#CollegeLife",
    content: "I have a difficult time asking for help in class.",
  });

  await page.getByLabel("What’s on your mind?").fill("This is an abusive fixture for the filter.");
  await page.getByRole("button", { name: "Spill it" }).click();
  await expect(page.locator("#tea-room-status")).toContainText("Keep it clean, tea without abuse is sweeter.");
  expect(directTableWrites).toEqual([]);
  expect(confessionRequests).toHaveLength(3);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.locator(".confession-spill").first().click();
  await expect(page).toHaveURL(/\/messages\?spill=1$/);
  await expect(page.locator("#messages-status")).toContainText("Choose a conversation to prepare this anonymous confession");

  confessions.splice(0);
  await page.goto("/tea-room");
  const firstTeaButton = page.getByRole("button", { name: "Spill the first tea" });
  await expect(firstTeaButton).toBeVisible();
  await expect(firstTeaButton).toHaveCSS("background-image", /linear-gradient/);
  await firstTeaButton.click();
  await expect(page.locator("#confession-content")).toBeFocused();
});
