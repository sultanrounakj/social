export interface XpProgress {
  level: number;
  currentLevelFloor: number;
  nextLevelFloor: number;
  progressPercent: number;
}

export const xpFloorForLevel = (level: number): number => {
  if (level <= 1) return 0;
  if (level === 2) return 101;
  if (level === 3) return 301;
  return 601 + (level - 4) * 400;
};

export const getXpProgress = (xpPoints: number): XpProgress => {
  const safeXp = Math.max(0, Math.floor(xpPoints));
  const level = safeXp <= 100
    ? 1
    : safeXp <= 300
      ? 2
      : safeXp <= 600
        ? 3
        : 4 + Math.floor((safeXp - 601) / 400);

  const currentLevelFloor = xpFloorForLevel(level);
  const nextLevelFloor = xpFloorForLevel(level + 1);
  const progressPercent = Math.min(
    100,
    Math.max(0, ((safeXp - currentLevelFloor) / (nextLevelFloor - currentLevelFloor)) * 100),
  );

  return { level, currentLevelFloor, nextLevelFloor, progressPercent };
};
