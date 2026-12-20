import { expect, test, type Page, type Route } from "@playwright/test";

const signupUser = {
  id: "00000000-0000-4000-8000-000000000091",
  aud: "authenticated",
  role: "authenticated",
  email: "kavya@example.test",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { full_name: "Kavya Rao", username: "kavya_rao", interests: ["Design", "Gaming"] },
  identities: [{ identity_id: "signup-identity", id: "signup-identity", user_id: "00000000-0000-4000-8000-000000000091" }],
  created_at: "2026-12-03T10:00:00.000Z",
};

const mockSignup = async (
  page: Page,
  responseBody: unknown = { user: signupUser, session: null },
  responseStatus = 200,
) => {
  let submittedPayload: unknown;
  await page.route("**/functions/v1/signup", async (route: Route) => {
    if (route.request().method() === "OPTIONS") {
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

    submittedPayload = route.request().postDataJSON();
    await route.fulfill({
      status: responseStatus,
      headers: {
        "access-control-allow-origin": "*",
        "content-type": "application/json",
      },
      body: JSON.stringify(responseBody),
    });
  });
  return () => submittedPayload;
};

test("keeps signup details and sends interests on desktop and mobile", async ({ page }) => {
  const getSubmittedPayload = await mockSignup(page);
  const debugPayloads: Promise<unknown>[] = [];
  page.on("console", (message) => {
    if (message.type() !== "debug" || !message.text().includes("[signup] request payload")) return;
    const args = message.args();
    if (args[1]) debugPayloads.push(args[1].jsonValue());
  });

  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/signup");
    await page.getByLabel("Your name").fill("Kavya Rao");
    await page.getByLabel("Username").fill("kavya_rao");
    await page.getByLabel("Email address").fill("kavya@example.test");
    await page.getByLabel("Password", { exact: true }).fill("A-safe-test-password-123!");
    await page.getByLabel("Confirm password").fill("A-safe-test-password-123!");
    await page.locator("#adult-confirmation").check();
    if (viewport.width <= 600) {
      await expect(page.locator("#profile-step")).toBeVisible();
      await expect(page.locator("#interests-step")).toBeVisible();
      await expect(page.getByRole("button", { name: "Continue" })).toBeHidden();
    } else {
      await page.getByRole("button", { name: "Continue" }).click();
    }
    await page.getByLabel("Design").check();
    await page.getByLabel("Gaming").check();
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page.locator("#signup-message")).toContainText("Check your email to confirm");
    expect(getSubmittedPayload()).toMatchObject({
      fullName: "Kavya Rao",
      username: "kavya_rao",
      email: "kavya@example.test",
      password: "A-safe-test-password-123!",
      adultConfirmed: true,
      privateProfile: false,
      interests: ["Design", "Gaming"],
    });
    await expect(page.locator("#signup-message")).toBeVisible();
  }

  const diagnostics = await Promise.all(debugPayloads);
  expect(diagnostics).toHaveLength(2);
  for (const payload of diagnostics) {
    expect(payload).toMatchObject({
      fullName: "Kavya Rao",
      username: "kavya_rao",
      email: "k***@example.test",
      password: "[REDACTED]",
      adultConfirmed: true,
      interests: ["Design", "Gaming"],
    });
    expect(JSON.stringify(payload)).not.toContain("A-safe-test-password-123!");
    expect(JSON.stringify(payload)).not.toContain("kavya@example.test");
  }
});

test("shows the specific signup service error", async ({ page }) => {
  await mockSignup(page, { message: "This email address is already registered. Log in or reset your password." }, 400);
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Kavya Rao");
  await page.getByLabel("Username").fill("kavya_rao");
  await page.getByLabel("Email address").fill("kavya@example.test");
  await page.getByLabel("Password", { exact: true }).fill("A-safe-test-password-123!");
  await page.getByLabel("Confirm password").fill("A-safe-test-password-123!");
  await page.locator("#adult-confirmation").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.locator("#signup-message")).toContainText(
    "This email address is already registered. Log in or reset your password.",
  );
});

test("requires an 18+ confirmation before moving to the next signup step", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Aarav Sharma");
  await page.getByLabel("Username").fill("aarav_builds");
  await page.getByLabel("Email address").fill("aarav@example.com");
  await page.getByLabel("Password", { exact: true }).fill("A-safe-test-password-123!");
  await page.getByLabel("Confirm password").fill("A-safe-test-password-123!");

  await page.getByRole("button", { name: "Continue" }).click();
  const ageCheckbox = page.locator("#adult-confirmation");
  await expect(ageCheckbox).toHaveAttribute("required", "");
  await expect(ageCheckbox).not.toBeChecked();
  await expect(page.locator("#step-profile")).toHaveAttribute("aria-current", "step");
  await expect(page.locator("#step-interests")).not.toHaveAttribute("aria-current", "step");
});
