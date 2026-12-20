const fallbackPalette = [
  "#e0e7ff",
  "#fce7f3",
  "#dcfce7",
  "#ffedd5",
  "#e0f2fe",
  "#f3e8ff",
  "#fef3c7",
  "#ccfbf1",
] as const;

export const avatarInitials = (name: string): string => {
  const words = name.trim().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.slice(0, 2).map((word) => Array.from(word)[0] ?? "").join("").toLocaleUpperCase("en") || "i";
};

export const avatarFallbackColor = (name: string): string => {
  let hash = 0;
  for (const character of name.trim().toLocaleLowerCase("en")) {
    hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  }
  return fallbackPalette[hash % fallbackPalette.length];
};

export const safeAvatarUrl = (value: string | null | undefined, origin: string): string | null => {
  if (!value) return null;
  try {
    const parsed = new URL(value, origin);
    const isLocalDevelopmentUrl = parsed.protocol === "http:"
      && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
    return parsed.protocol === "https:" || parsed.origin === origin || isLocalDevelopmentUrl
      ? parsed.href
      : null;
  } catch {
    return null;
  }
};

export const setAvatarElement = (
  element: HTMLElement,
  name: string,
  url: string | null | undefined,
) => {
  element.classList.add("tejoc-avatar");
  element.setAttribute("aria-hidden", "true");
  const safeUrl = safeAvatarUrl(url, window.location.origin);
  if (safeUrl) {
    const image = document.createElement("img");
    image.src = safeUrl;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    element.style.removeProperty("--tejoc-avatar-fallback");
    element.replaceChildren(image);
    return;
  }

  element.style.setProperty("--tejoc-avatar-fallback", avatarFallbackColor(name));
  element.textContent = avatarInitials(name);
};

export const createAvatarElement = (
  name: string,
  url: string | null | undefined,
  className: string,
): HTMLSpanElement => {
  const element = document.createElement("span");
  element.className = className;
  setAvatarElement(element, name, url);
  return element;
};
