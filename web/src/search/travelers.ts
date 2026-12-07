export type Travelers = { adults: number; children: number };

export const defaultTravelers: Travelers = { adults: 2, children: 0 };

// At least one adult, and no more than 9 people in one search.
export const MAX_TRAVELERS = 9;
const MIN = { adults: 1, children: 0 } as const;

export type TravelerKind = keyof Travelers;

export function canChange(t: Travelers, kind: TravelerKind, by: 1 | -1): boolean {
  if (by === 1) return t.adults + t.children < MAX_TRAVELERS;
  return t[kind] > MIN[kind];
}

export function change(t: Travelers, kind: TravelerKind, by: 1 | -1): Travelers {
  return canChange(t, kind, by) ? { ...t, [kind]: t[kind] + by } : t;
}

/** "1 adult", "2 adults, 1 child". */
export function describeTravelers(t: Travelers): string {
  const adults = `${t.adults} ${t.adults === 1 ? 'adult' : 'adults'}`;
  if (t.children === 0) return adults;
  return `${adults}, ${t.children} ${t.children === 1 ? 'child' : 'children'}`;
}
