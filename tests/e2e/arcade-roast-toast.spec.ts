import { expect, test, type Route } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";
import { containsProfanity } from "../../supabase/functions/_shared/moderation";

test("Roast & Toast uses the Tea Room abuse filter without blocking clean words", () => {
  expect(containsProfanity("That was a damn good joke.")).toBe(false);
  expect(containsProfanity("You are a BITCH!")).toBe(true);
  expect(containsProfanity("Madarchod")).toBe(true);
});

test("opts into the rotating Roast Board and sends a playful roast", async ({ page }) => {
  await mockSupabase(page);
  let optedIn = false;
  const board = [{
    target_user_id: "00000000-0000-4000-8000-000000000311",
    username: "mira",
    display_name: "Mira Chen",
    avatar_url: null,
    event_id: null,
    event_type: null,
    event_text: null,
    event_created_at: null,
  }];
  const requests: unknown[] = [];

  await page.route("**/functions/v1/roast_toast", async (route: Route) => {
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
      optedIn?: boolean;
      targetUserId?: string;
      type?: string;
      text?: string;
    };
    requests.push(payload);
    if (payload.action === "board") {
      await route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
        body: JSON.stringify({ board, optedIn }),
      });
      return;
    }
    if (payload.action === "opt_in") {
      optedIn = payload.optedIn ?? false;
      await route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
        body: JSON.stringify({ optedIn }),
      });
      return;
    }
    const event = {
      id: "00000000-0000-4000-8000-000000000312",
      target_user_id: payload.targetUserId,
      sender_id: "00000000-0000-4000-8000-000000000001",
      type: payload.type,
      text: payload.text,
      created_at: "2026-12-03T11:00:00.000Z",
    };
    board[0] = {
      ...board[0],
      event_id: event.id,
      event_type: event.type as "roast" | "toast",
      event_text: event.text,
      event_created_at: event.created_at,
    };
    await route.fulfill({
      status: 201,
      headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
      body: JSON.stringify({ event }),
    });
  });

  await loginAs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/arcade");

  await expect(page.getByRole("heading", { name: "Roast or Toast" })).toBeVisible();
  await expect(page.locator(".arcade-roast-person")).toContainText("Mira Chen");
  await page.getByRole("button", { name: "Opt in to be featured" }).click();
  await expect(page.getByRole("button", { name: "Leave the board" })).toHaveAttribute("aria-pressed", "true");

  const messageField = page.getByLabel("Your Roast or Toast for Mira Chen (100 characters max)");
  await expect(messageField).toHaveAttribute("maxlength", "100");
  await messageField.fill("Your Wi-Fi is slower than a sleepy turtle.");
  await page.getByLabel("Choose Roast or Toast for Mira Chen").selectOption("roast");
  await expect(page.locator(".arcade-roast-char-count")).toHaveText("42 / 100");
  await page.getByRole("button", { name: "Send Roast · +2 XP" }).click();

  await expect(page.locator("#roast-toast-status")).toContainText(
    "They earned +2 XP and you earned +1 XP",
  );
  await expect(page.locator(".arcade-roast-recent")).toContainText(
    "Your Wi-Fi is slower than a sleepy turtle.",
  );
  expect(requests).toContainEqual({
    action: "submit",
    targetUserId: "00000000-0000-4000-8000-000000000311",
    type: "roast",
    text: "Your Wi-Fi is slower than a sleepy turtle.",
  });

  await page.getByLabel("Your Roast or Toast for Mira Chen (100 characters max)")
    .fill("Thanks for helping make the new folks feel welcome.");
  await page.getByRole("button", { name: "Send Toast · +5 XP" }).click();
  await expect(page.locator("#roast-toast-status")).toContainText("They earned +5 XP");
  expect(requests).toContainEqual({
    action: "submit",
    targetUserId: "00000000-0000-4000-8000-000000000311",
    type: "toast",
    text: "Thanks for helping make the new folks feel welcome.",
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
