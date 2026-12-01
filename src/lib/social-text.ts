import type { SupabaseClient } from "@supabase/supabase-js";

const SOCIAL_TOKEN_PATTERN = /#([A-Za-z0-9_]{1,50})|(^|[^A-Za-z0-9_])@([A-Za-z0-9_]{3,20})(?![A-Za-z0-9_])/g;
const MENTION_PATTERN = /(?:^|[^A-Za-z0-9_])@([A-Za-z0-9_]{3,20})(?![A-Za-z0-9_])/g;

export const loadVisibleMentionUsernames = async (
  client: SupabaseClient | null,
  texts: string[],
) => {
  const usernames = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(MENTION_PATTERN)) {
      if (match[1]) usernames.add(match[1].toLowerCase());
    }
  }
  if (!usernames.size) return new Set<string>();
  if (!client) throw new Error("Supabase is not configured for this build.");

  const { data, error } = await client.rpc("get_visible_mention_usernames", {
    p_usernames: [...usernames],
  });
  if (error) throw error;
  if (!Array.isArray(data)) {
    throw new Error("Visible mention profiles returned data in an unexpected format.");
  }
  return new Set(
    data.flatMap((row) =>
      typeof row === "object"
      && row !== null
      && "username" in row
      && typeof row.username === "string"
        ? [row.username.toLowerCase()]
        : []
    ),
  );
};

export const appendSocialTextLinks = (
  element: HTMLElement,
  text: string,
  visibleMentionUsernames: ReadonlySet<string>,
) => {
  let cursor = 0;
  for (const match of text.matchAll(SOCIAL_TOKEN_PATTERN)) {
    const index = match.index;
    if (index === undefined) continue;

    const hashtag = match[1];
    const mentionPrefix = match[2] ?? "";
    const mention = match[3];
    if (hashtag) {
      element.append(document.createTextNode(text.slice(cursor, index)));
      const link = document.createElement("a");
      link.className = "hashtag-link";
      link.href = `/hashtag/${encodeURIComponent(hashtag.toLowerCase())}`;
      link.textContent = `#${hashtag}`;
      element.append(link);
      cursor = index + match[0].length;
    } else if (mention && visibleMentionUsernames.has(mention.toLowerCase())) {
      element.append(document.createTextNode(text.slice(cursor, index + mentionPrefix.length)));
      const link = document.createElement("a");
      link.className = "mention-link";
      link.href = `/member?u=${encodeURIComponent(mention.toLowerCase())}`;
      link.textContent = `@${mention}`;
      element.append(link);
      cursor = index + mentionPrefix.length + mention.length + 1;
    }
  }
  element.append(document.createTextNode(text.slice(cursor)));
};

interface SocialSuggestion {
  value: string;
  label: string;
}

export const attachSocialAutocomplete = (
  input: HTMLInputElement | HTMLTextAreaElement,
  suggestions: HTMLDivElement,
  client: SupabaseClient | null,
  onError: (message: string) => void,
) => {
  let requestSequence = 0;
  let debounceTimer: number | undefined;

  const hideSuggestions = () => {
    requestSequence += 1;
    suggestions.replaceChildren();
    suggestions.hidden = true;
  };

  const activeToken = () => {
    const cursor = input.selectionStart ?? input.value.length;
    const beforeCursor = input.value.slice(0, cursor);
    const match = beforeCursor.match(/(?:^|[^A-Za-z0-9_])([#@])([A-Za-z0-9_]{0,50})$/);
    if (!match || match.index === undefined) return null;
    const triggerOffset = match[0].lastIndexOf(match[1]);
    return {
      trigger: match[1],
      prefix: match[2].toLowerCase(),
      start: match.index + triggerOffset,
      cursor,
    };
  };

  const insertSuggestion = (suggestion: SocialSuggestion) => {
    const token = activeToken();
    if (!token) return;
    const selectionEnd = input.selectionEnd ?? token.cursor;
    const insertion = `${token.trigger}${suggestion.value} `;
    input.value = input.value.slice(0, token.start)
      + insertion
      + input.value.slice(selectionEnd);
    const nextCursor = token.start + insertion.length;
    input.setSelectionRange(nextCursor, nextCursor);
    input.focus();
    hideSuggestions();
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const renderSuggestions = (items: SocialSuggestion[], token: NonNullable<ReturnType<typeof activeToken>>) => {
    suggestions.replaceChildren();
    for (const item of items) {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "social-suggestion";
      option.setAttribute("role", "option");
      option.textContent = item.label;
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => {
        const current = activeToken();
        if (
          current
          && current.trigger === token.trigger
          && current.prefix === token.prefix
        ) {
          insertSuggestion(item);
        }
      });
      suggestions.append(option);
    }
    suggestions.hidden = suggestions.childElementCount === 0;
  };

  const loadSuggestions = async () => {
    const token = activeToken();
    if (!token || !client || (token.trigger === "@" && token.prefix.length < 2)) {
      hideSuggestions();
      return;
    }

    const sequence = ++requestSequence;
    try {
      let items: SocialSuggestion[] = [];
      if (token.trigger === "#") {
        const { data, error } = await client
          .from("hashtags")
          .select("tag")
          .ilike("tag", `${token.prefix}%`)
          .order("tag")
          .limit(8);
        if (error) throw error;
        items = (data ?? [])
          .filter((row) => typeof row.tag === "string")
          .map((row) => ({
            value: row.tag,
            label: `#${row.tag}`,
          }));
      } else {
        const { data, error } = await client.rpc("search_social_profiles", {
          search_text: token.prefix,
        });
        if (error) throw error;
        items = (Array.isArray(data) ? data : [])
          .filter((row) =>
            typeof row === "object"
            && row !== null
            && "handle" in row
            && typeof row.handle === "string"
            && row.handle.toLowerCase().startsWith(token.prefix),
          )
          .slice(0, 8)
          .map((row) => {
            const handle = row.handle;
            const displayName = "display_name" in row && typeof row.display_name === "string"
              ? row.display_name
              : handle;
            return { value: handle, label: `@${handle} · ${displayName}` };
          });
      }

      if (sequence !== requestSequence) return;
      const current = activeToken();
      if (
        !current
        || current.trigger !== token.trigger
        || current.prefix !== token.prefix
      ) {
        hideSuggestions();
        return;
      }
      renderSuggestions(items, token);
    } catch (error) {
      if (sequence !== requestSequence) return;
      hideSuggestions();
      onError(error instanceof Error ? error.message : "Could not load suggestions.");
    }
  };

  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", suggestions.id);
  input.addEventListener("input", () => {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      void loadSuggestions();
    }, 150);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideSuggestions();
  });
  input.addEventListener("blur", () => {
    window.setTimeout(hideSuggestions, 120);
  });
};
