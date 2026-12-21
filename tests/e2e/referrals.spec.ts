import { expect, test } from "@playwright/test";
import { loginAs, mockSupabase } from "./helpers/mock-supabase";
import {
  parseReferralReport,
  referralReportCsv,
  summarizeReferrals,
} from "../../src/lib/referral-report";

test("keeps an invite code from a landing visit and prefills signup", async ({ page }) => {
  await page.goto("/?ref=tejoc_42");

  await expect.poll(() => page.evaluate(() => localStorage.getItem("tejoc_ref"))).toBe("TEJOC_42");
  await page.goto("/signup");
  await expect(page.getByLabel("Invite code (optional)")).toHaveValue("TEJOC_42");
  await expect.poll(() => page.evaluate(() => document.cookie)).toContain("tejoc_ref=TEJOC_42");
});

test("redirects native root requests to login and preserves referral codes", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: "http://localhost:4321",
    userAgent: "Mozilla/5.0 TejocApp/1.0",
  });
  const page = await context.newPage();
  let nativeRootStatus: number | undefined;
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/" && response.request().isNavigationRequest()) {
      nativeRootStatus = response.status();
    }
  });

  await page.goto("/?ref=TEJOC_42");

  expect(nativeRootStatus).toBe(302);
  await expect(page).toHaveURL("http://localhost:4321/login?ref=TEJOC_42");
  await context.close();
});

test("ignores malformed invite codes", async ({ page }) => {
  await page.goto("/signup?ref=invalid%20code");
  await expect(page.getByLabel("Invite code (optional)")).toHaveValue("");
});

test("prefills signup from a direct referral link", async ({ page }) => {
  await page.goto("/signup?ref=TEJOC_42");
  await expect(page.getByLabel("Invite code (optional)")).toHaveValue("TEJOC_42");
});

test("protects the referral report page and CSV endpoint", async ({ page, request }) => {
  const csvResponse = await request.get("/api/admin/referrals.csv");
  expect(csvResponse.status()).toBe(401);

  await page.goto("/admin/referrals");
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Freferrals$/);
});

test("shows a member's invite link and joined count", async ({ page }) => {
  await mockSupabase(page);
  await page.context().grantPermissions(
    ["clipboard-read", "clipboard-write"],
    { origin: "http://localhost:4321" },
  );
  await loginAs(page);
  await page.goto("/profile");

  const profileInviteCard = page.locator(".profile-page [data-invite-card]");
  await expect(profileInviteCard).toBeVisible();
  await expect(profileInviteCard.locator(".invite-link"))
    .toHaveValue("https://tejoc.com/signup?ref=TEJOC123");
  await expect(profileInviteCard.locator("[data-invite-count]")).toHaveText("Friends joined: 0");
  await expect(profileInviteCard).toContainText("Your people. Your private little corner.");
  await expect(profileInviteCard).toContainText("No rewards are currently offered.");
  await profileInviteCard.getByRole("button", { name: "Copy link" }).click();
  await expect(profileInviteCard.locator("[data-invite-status]")).toHaveText("Link copied");
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("https://tejoc.com/signup?ref=TEJOC123");
});

test("summarizes referral sources and exports the requested BOM CSV columns", () => {
  const entries = parseReferralReport([
    {
      referrer_id: "referrer-1",
      referrer_name: '=HYPERLINK("https://example.test")',
      referrer_email: "tea@example.test",
      referrer_code: "TEJOC123",
      referee_id: "referee-1",
      referee_name: "Web friend",
      referee_email: "web@example.test",
      source: "web",
      created_at: "2026-12-19T10:00:00.000Z",
      last_active_at: "2026-12-19T10:30:00.000Z",
    },
    {
      referrer_id: "referrer-1",
      referrer_name: 'Tea, "Friend"',
      referrer_email: "tea@example.test",
      referrer_code: "TEJOC123",
      referee_id: "referee-2",
      referee_name: "APK friend",
      referee_email: "apk@example.test",
      source: "apk",
      created_at: "2026-12-20T10:00:00.000Z",
      last_active_at: null,
    },
  ]);
  const [summary] = summarizeReferrals(entries);
  const csv = referralReportCsv(entries);

  expect(summary).toMatchObject({
    total: 2,
    web: 1,
    apk: 1,
    latest_invite_at: "2026-12-20T10:00:00.000Z",
  });
  expect(csv).toMatch(/^\uFEFFReferrer Name,Referrer Email,Referrer Code,Referee Name,Referee Email,Source,Signup Date,Last Active At\r\n/);
  expect(csv).toContain(`"'=HYPERLINK(""https://example.test"")"`);
});
