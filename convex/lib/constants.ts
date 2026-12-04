// Shared by the Convex schema and the Next.js UI. Keep this file free of
// imports so the browser bundle does not pull in server code.

export const CATEGORIES = [
  "power_tools",
  "hand_tools",
  "garden",
  "kitchen",
  "camping",
  "cleaning",
  "other",
] as const;

export const CONDITIONS = ["new", "good", "fair", "worn"] as const;
