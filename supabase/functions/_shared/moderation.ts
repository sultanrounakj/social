const bannedWords = new Set([
  "fuck", "fucking", "fucked", "shit", "bullshit", "bitch", "bastard",
  "asshole", "arsehole", "motherfucker", "cunt", "dick", "piss", "slut", "whore",
  "madarchod", "madarch0d", "behenchod", "bhenchod", "bhosdike", "bhosdi",
  "chutiya", "chutia", "gaand", "gandu", "randi", "harami", "saala", "sala",
  "kamina", "kaminey",
]);

export const containsProfanity = (text: string): boolean => {
  const normalized = text
    .normalize("NFKC")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u200B-\u200F\uFEFF]/g, "");
  const words = normalized.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.some((word) => bannedWords.has(word));
};
