/** 360° tour data: types and loading. Kept apart from the viewer so pages can check for a tour without loading three.js. */
export type PanoLink = { to: string; u: number; v?: number };
export type PanoRoom = { id: string; label: string; image: string; width?: number; length?: number; startU?: number; vfov?: number; links: PanoLink[] };
export type PanoTourData = { id: string; title: string; source?: string; rooms: PanoRoom[] };

const base = (id: string) => `${import.meta.env.BASE_URL}tours/360/${encodeURIComponent(id)}/`;
/** Room images can be files in the tour folder or full URLs (data:, blob:, https:) for tours made in the studio. */
export const imageUrl = (tourId: string, image: string) => /^(data:|blob:|https?:)/.test(image) ? image : `${base(tourId)}${image}`;

export async function loadPanoTour(id: string, signal?: AbortSignal): Promise<PanoTourData | null> {
  try {
    const response = await fetch(`${base(id)}tour.json`, { signal });
    if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) return null;
    const data = await response.json() as PanoTourData;
    return Array.isArray(data.rooms) && data.rooms.length ? data : null;
  } catch { return null; }
}

