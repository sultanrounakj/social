import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";

const userId = "00000000-0000-4000-8000-000000000221";
const activityRows = [
  {
    log_id: "00000000-0000-4000-8000-000000000301",
    user_id: userId,
    username: "sultan",
    display_name: "Sultan",
    action_type: "logout",
    metadata: {},
    ip_address: "192.168.1.0/24",
    created_at: "2026-12-03T12:05:00.000Z",
    is_online: false,
  },
  {
    log_id: "00000000-0000-4000-8000-000000000302",
    user_id: userId,
    username: "sultan",
    display_name: "Sultan",
    action_type: "view_page",
    metadata: { page: "Arcade" },
    ip_address: "192.168.1.0/24",
    created_at: "2026-12-03T12:04:00.000Z",
    is_online: true,
  },
  {
    log_id: "00000000-0000-4000-8000-000000000303",
    user_id: userId,
    username: "sultan",
    display_name: "Sultan",
    action_type: "view_page",
    metadata: { page: "Tea Room" },
    ip_address: "192.168.1.0/24",
    created_at: "2026-12-03T12:03:00.000Z",
    is_online: true,
  },
  {
    log_id: "00000000-0000-4000-8000-000000000304",
    user_id: userId,
    username: "sultan",
    display_name: "Sultan",
    action_type: "view_page",
    metadata: { page: "Home" },
    ip_address: "192.168.1.0/24",
    created_at: "2026-12-03T12:02:00.000Z",
    is_online: true,
  },
  {
    log_id: "00000000-0000-4000-8000-000000000305",
    user_id: userId,
    username: "sultan",
    display_name: "Sultan",
    action_type: "login",
    metadata: {},
    ip_address: "192.168.1.0/24",
    created_at: "2026-12-03T12:00:00.000Z",
    is_online: true,
  },
];

test("logs only approved page and action labels for authenticated users", async ({ page }) => {
  await mockSupabase(page);
  const loggedEvents: Record<string, unknown>[] = [];
  await page.route("**/functions/v1/log-user-activity", async (route) => {
    loggedEvents.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "content-type": "application/json",
      },
      body: JSON.stringify({ logged: true }),
    });
  });

  await loginAs(page);
  await expect.poll(() => loggedEvents.some((event) => event.action_type === "view_page")).toBe(true);

  expect(loggedEvents).toContainEqual({ action_type: "login" });
  expect(loggedEvents).toContainEqual({
    action_type: "view_page",
    metadata: { page: "Home" },
  });
  for (const event of loggedEvents) {
    expect(event).not.toHaveProperty("email");
    expect(event).not.toHaveProperty("password");
    expect(event).not.toHaveProperty("user_id");
    expect(event).not.toHaveProperty("path");
  }
});

test("denies regular users access to activity data", async ({ page }) => {
  await mockSupabase(page, { role: "user" });
  await loginAs(page);
  let activityRequests = 0;
  page.on("request", (request) => {
    if (request.url().includes("/rpc/admin_list_user_activity")) activityRequests += 1;
  });

  await page.goto("/admin/user-activity");
  await expect(page.locator("#user-activity-status")).toContainText("403");
  await expect(page.locator("#user-activity-panel")).toBeHidden();
  expect(activityRequests).toBe(0);
});

test("shows current members, filters activity, and renders a chronological journey", async ({ page }) => {
  await mockSupabase(page, { role: "admin" });
  await loginAs(page, "admin");
  const activityRequests: Record<string, unknown>[] = [];
  await page.route("**/rest/v1/rpc/admin_list_user_activity", async (route) => {
    activityRequests.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "content-type": "application/json",
      },
      body: JSON.stringify(activityRows),
    });
  });
  await page.route("**/rest/v1/rpc/admin_get_online_users", (route) => route.fulfill({
    status: 200,
    headers: {
      "access-control-allow-origin": "*",
      "content-type": "application/json",
    },
    body: JSON.stringify([{
      user_id: userId,
      username: "sultan",
      display_name: "Sultan",
      current_page: "Arcade",
      last_seen_at: "2026-12-03T12:04:00.000Z",
      ip_address: "192.168.1.0/24",
    }]),
  }));
  await page.goto("/admin/user-activity");

  await expect(page.locator("#user-activity-panel")).toBeVisible();
  await expect(page.locator("#admin-user-activity-link")).toBeVisible();
  await expect(page.locator("#activity-online-list")).toContainText("@sultan");
  await expect(page.locator("#activity-online-list")).toContainText("Looking around Arcade");
  await expect(page.locator("#activity-online-list")).toContainText("192.168.1.0/24");
  await expect(page.locator("#activity-feed-list")).toContainText("visited Arcade");

  await page.locator("#activity-user-filter").fill(userId);
  await page.locator("#activity-action-filter").selectOption("view_page");
  await page.locator("#activity-date-filter").fill("2026-12-03");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect.poll(() => activityRequests.length).toBeGreaterThan(1);
  expect(activityRequests.at(-1)).toMatchObject({
    p_user_id: userId,
    p_action_type: "view_page",
  });
  expect(activityRequests.at(-1)?.p_since).toBeTruthy();
  expect(activityRequests.at(-1)?.p_before).toBeTruthy();

  await page.getByRole("button", { name: "Journey" }).first().click();
  await expect(page.locator("#activity-journey-dialog")).toBeVisible();
  await expect(page.locator("#activity-journey-list li")).toContainText([
    "Sign in",
    "Home",
    "Tea Room",
    "Arcade",
    "Sign out",
  ]);
});
