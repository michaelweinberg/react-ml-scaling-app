// The 50 cities, read from the same file the model was trained on, so the
// form can never offer a city the pricing service does not know.
import list from '../../../model/destinations.json';

export type Destination = { code: string; city: string; country: string };

export const destinations: readonly Destination[] = list;

export const destinationLabel = (d: Destination) => `${d.city}, ${d.country}`;

/** Lower case, accents removed: "Bogotá" and "bogota" compare equal. */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

// Lower is better; undefined means no match.
function rank(d: Destination, query: string): number | undefined {
  const city = normalize(d.city);
  if (city.startsWith(query)) return 0;
  if (city.split(/[\s-]+/).some((word) => word.startsWith(query))) return 1;
  if (d.code.toLowerCase() === query) return 2;
  if (normalize(destinationLabel(d)).startsWith(query)) return 0;
  if (normalize(d.country).split(/\s+/).some((word) => word.startsWith(query))) return 3;
  return undefined;
}

/**
 * Cities matching what has been typed, best first: city name, then a later
 * word of the city name, then airport code, then country. An empty query
 * returns every city in list order.
 */
export function matchDestinations(text: string): Destination[] {
  const query = normalize(text);
  if (!query) return [...destinations];
  return destinations
    .map((d, index) => ({ d, index, rank: rank(d, query) }))
    .filter((m): m is { d: Destination; index: number; rank: number } => m.rank !== undefined)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((m) => m.d);
}

/** The city whose name, or "City, Country" label, is exactly what was typed. */
export function exactDestination(text: string): Destination | undefined {
  const query = normalize(text);
  return destinations.find(
    (d) => normalize(d.city) === query || normalize(destinationLabel(d)) === query,
  );
}
