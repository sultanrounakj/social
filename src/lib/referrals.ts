export const REFERRAL_STORAGE_KEY = "tejoc_ref";
export const REFERRAL_COOKIE_NAME = "tejoc_ref";
export const REFERRAL_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

const REFERRAL_CODE_PATTERN = /^[A-Z0-9_-]{3,20}$/;

export function normalizeReferralCode(value: string | null | undefined): string | null {
  const code = value?.trim().toUpperCase() ?? "";
  return REFERRAL_CODE_PATTERN.test(code) ? code : null;
}

export function storeReferralCode(value: string): string | null {
  const code = normalizeReferralCode(value);
  if (!code || typeof window === "undefined") return null;

  try {
    window.localStorage.setItem(REFERRAL_STORAGE_KEY, code);
  } catch (error) {
    console.warn("Could not save the Tejoc invite code in local storage:", error);
  }

  try {
    document.cookie = `${REFERRAL_COOKIE_NAME}=${encodeURIComponent(code)}; Max-Age=${REFERRAL_COOKIE_MAX_AGE}; Path=/; SameSite=Lax; Secure`;
  } catch (error) {
    console.warn("Could not save the Tejoc invite code in a cookie:", error);
  }

  return code;
}

export function getStoredReferralCode(): string | null {
  if (typeof window === "undefined") return null;

  let localCode: string | null = null;
  try {
    localCode = normalizeReferralCode(window.localStorage.getItem(REFERRAL_STORAGE_KEY));
  } catch (error) {
    console.warn("Could not read the Tejoc invite code from local storage:", error);
  }

  const cookie = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${REFERRAL_COOKIE_NAME}=`));
  const cookieValue = cookie?.slice(REFERRAL_COOKIE_NAME.length + 1);
  let cookieCode: string | null = null;
  try {
    cookieCode = normalizeReferralCode(
      cookieValue ? decodeURIComponent(cookieValue) : null,
    );
  } catch (error) {
    console.warn("Could not decode the Tejoc invite cookie:", error);
  }

  return localCode ?? cookieCode;
}

export function captureReferralCode(search = window.location.search): string | null {
  const queryCode = normalizeReferralCode(new URLSearchParams(search).get("ref"));
  if (queryCode) return storeReferralCode(queryCode);
  return getStoredReferralCode();
}
