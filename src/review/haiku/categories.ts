export const HAIKU_CATEGORIES = [
	"information-leakage",
	"temporal-decomposition",
	"special-general-mixture",
	"design-it-twice",
] as const;
export type HaikuCategory = (typeof HAIKU_CATEGORIES)[number];
