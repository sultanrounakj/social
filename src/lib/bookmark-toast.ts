let dismissTimer: number | undefined;

export const showBookmarkToast = (message: string) => {
  let toast = document.querySelector<HTMLDivElement>("#bookmark-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "bookmark-toast";
    toast.className = "bookmark-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.append(toast);
  }

  window.clearTimeout(dismissTimer);
  toast.textContent = message;
  toast.hidden = false;
  dismissTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2200);
};
