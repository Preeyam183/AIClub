import type { PanoTourData } from '../components/PanoTour';

/** Tours made in the Tour studio, saved in this browser (IndexedDB) by listing id. */
const DB = 'rentcheck-tours', STORE = 'tours';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadStudioTour(id: string): Promise<PanoTourData | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await open();
    return await new Promise(resolve => {
      const request = db.transaction(STORE).objectStore(STORE).get(id);
      request.onsuccess = () => resolve((request.result as PanoTourData | undefined) ?? null);
      request.onerror = () => resolve(null);
    });
  } catch { return null; }
}

export async function saveStudioTour(tour: PanoTourData | null, id: string) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    if (tour) transaction.objectStore(STORE).put(tour, id); else transaction.objectStore(STORE).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}
