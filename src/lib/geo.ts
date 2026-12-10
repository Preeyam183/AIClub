/**
 * Approximate map positions for listings. The catalog has addresses but no coordinates, so we place
 * each listing on its street (offset by house number) or in its area. Positions are approximate and
 * labelled that way in the UI. When a Google Maps key is set, MapView geocodes addresses precisely
 * and caches the result in the browser (see preciseLocation).
 */
export type LatLng = { lat: number; lng: number };
export type Placed = LatLng & { precision: 'street' | 'area' | 'exact' };

export const CAMPUSES: { name: string; short: string; at: LatLng }[] = [
  { name: 'College Avenue', short: 'College Ave', at: { lat: 40.5013, lng: -74.4479 } },
  { name: 'Busch', short: 'Busch', at: { lat: 40.5236, lng: -74.4583 } },
  { name: 'Livingston', short: 'Livingston', at: { lat: 40.5240, lng: -74.4366 } },
  { name: 'Cook/Douglass', short: 'Cook/Douglass', at: { lat: 40.4806, lng: -74.4372 } },
];

/** Street midpoints and rough direction (dLat, dLng per 100 house numbers). */
const STREETS: Record<string, [number, number, number, number]> = {
  'easton ave': [40.5010, -74.4545, 0.0011, -0.0014],
  'hamilton st': [40.4978, -74.4540, -0.0006, -0.0016],
  'somerset st': [40.4945, -74.4520, -0.0005, -0.0016],
  'union st': [40.4964, -74.4545, -0.0003, -0.0012],
  'mine st': [40.4990, -74.4522, -0.0002, -0.0010],
  'new st': [40.4948, -74.4468, -0.0002, -0.0010],
  'george st': [40.4935, -74.4452, -0.0010, 0.0006],
  'college ave': [40.5010, -74.4482, 0.0012, -0.0004],
  'college avenue': [40.5010, -74.4482, 0.0012, -0.0004],
  'sicard st': [40.5030, -74.4542, 0.0003, -0.0006],
  'huntington st': [40.5003, -74.4512, 0.0003, -0.0006],
  'morrell st': [40.5038, -74.4520, 0.0003, -0.0006],
  'guilden st': [40.5045, -74.4560, 0.0003, -0.0006],
  'wyckoff st': [40.4998, -74.4505, 0.0002, -0.0005],
  'richardson st': [40.5049, -74.4538, 0.0003, -0.0006],
  'hassart st': [40.5004, -74.4495, 0.0002, -0.0005],
  'hale st': [40.5022, -74.4578, 0.0002, -0.0005],
  'duke st': [40.4968, -74.4562, 0.0002, -0.0005],
  'maple st': [40.4887, -74.4566, -0.0004, -0.0008],
  'livingston ave': [40.4885, -74.4497, -0.0009, -0.0006],
  'neilson st': [40.4958, -74.4438, -0.0008, 0.0004],
  'paterson st': [40.4952, -74.4478, -0.0003, -0.0008],
  'paul robeson blvd': [40.4918, -74.4447, -0.0003, -0.0008],
  'richmond st': [40.4904, -74.4458, -0.0003, -0.0006],
  'lafayette st': [40.4906, -74.4405, -0.0003, -0.0006],
  'carman st': [40.4903, -74.4542, -0.0003, -0.0006],
  'landing ln': [40.5112, -74.4618, 0.0004, -0.0004],
  'raritan ave': [40.4985, -74.4262, 0.0004, 0.0010],
  's 2nd ave': [40.4950, -74.4255, -0.0005, 0.0002],
  'river road': [40.5150, -74.4440, 0.0010, 0.0004],
  'river rd': [40.5150, -74.4440, 0.0010, 0.0004],
  'princeton rd': [40.5385, -74.4550, 0.0003, -0.0004],
  'sterling dr': [40.5340, -74.4430, 0.0003, 0.0002],
  'gates ave': [40.5290, -74.4490, 0.0003, -0.0004],
  'charlton ave': [40.5305, -74.4515, 0.0003, -0.0004],
  's randolphville rd': [40.5385, -74.4715, 0.0005, -0.0002],
  'international ave': [40.5360, -74.4385, 0.0002, 0.0002],
  'johnson apartments': [40.5222, -74.4672, 0, 0],
  'vermella dr': [40.4862, -74.4525, 0.0002, -0.0003],
  'edpas rd': [40.4795, -74.4612, 0.0002, -0.0003],
};

const AREAS: Record<string, LatLng> = {
  downtown: { lat: 40.4945, lng: -74.4460 },
  'highland park': { lat: 40.4962, lng: -74.4268 },
  piscataway: { lat: 40.5300, lng: -74.4560 },
  busch: { lat: 40.5236, lng: -74.4583 },
  livingston: { lat: 40.5240, lng: -74.4366 },
  'cook/douglass': { lat: 40.4806, lng: -74.4372 },
  'college ave': { lat: 40.5013, lng: -74.4479 },
  'college avenue': { lat: 40.5013, lng: -74.4479 },
  'easton avenue': { lat: 40.5010, lng: -74.4545 },
  '08901': { lat: 40.4960, lng: -74.4500 },
  '08904': { lat: 40.4962, lng: -74.4268 },
  '08854': { lat: 40.5300, lng: -74.4560 },
};

/** Small stable offset so listings at the same spot don't sit on top of each other. */
function spread(seed: string): LatLng {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const angle = ((hash >>> 0) % 360) * Math.PI / 180;
  const radius = 0.00018 + ((hash >>> 9) % 100) / 100 * 0.00028;
  return { lat: Math.sin(angle) * radius, lng: Math.cos(angle) * radius * 1.3 };
}

export function locate(input: { id: string; address?: string | null; area?: string | null; zip?: string | null; campus?: string | null }): Placed | null {
  const address = (input.address ?? '').toLowerCase().replace(/\./g, '');
  const match = address.match(/^\s*(\d+)?[a-z-]*\s*([^,]+)/);
  const offset = spread(input.id);
  if (match) {
    const street = match[2].replace(/\bunit\b.*$/, '').replace(/\bstreet\b/, 'st').replace(/\bavenue\b/, 'ave').replace(/\broad\b/, 'rd').trim();
    const known = STREETS[street] ?? Object.entries(STREETS).find(([name]) => street.startsWith(name))?.[1];
    if (known) {
      const number = match[1] ? Math.min(Number(match[1]), 600) : 100;
      const step = (number - 100) / 100;
      return { lat: known[0] + known[2] * step + offset.lat, lng: known[1] + known[3] * step + offset.lng, precision: 'street' };
    }
  }
  for (const key of [input.area, input.campus, input.zip]) {
    const area = key ? AREAS[key.toLowerCase()] : undefined;
    if (area) return { lat: area.lat + offset.lat * 3, lng: area.lng + offset.lng * 3, precision: 'area' };
  }
  return null;
}

export function metres(a: LatLng, b: LatLng) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(h));
}

/** Walking minutes along streets, estimated as 1.3× the straight line at 80 m a minute. */
export const walkMinutes = (a: LatLng, b: LatLng) => Math.max(1, Math.round(metres(a, b) * 1.3 / 80));

export function nearestCampus(at: LatLng) {
  return CAMPUSES.map(campus => ({ ...campus, minutes: walkMinutes(at, campus.at) }))
    .sort((a, b) => a.minutes - b.minutes)[0];
}

export const commuteLabel = (minutes: number) => minutes <= 25 ? `${minutes} min walk` : `${Math.round(minutes / 3.2)} min by bus`;

const CACHE_KEY = 'rentcheck-geocode-v1';
function readCache(): Record<string, LatLng> {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') as Record<string, LatLng>; } catch { return {}; }
}
export function cachedPrecise(address: string): LatLng | undefined { return readCache()[address]; }
export function storePrecise(address: string, at: LatLng) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ...readCache(), [address]: at })); } catch { /* storage full or blocked */ }
}
