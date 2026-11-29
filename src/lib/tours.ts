import { supabase } from './supabase';

export type TourJob = {
  id: string;
  status: 'awaiting_upload' | 'queued' | 'processing' | 'ready' | 'failed';
  stage: string | null;
  errorCode: string | null;
};

export type TourAsset = { revisionId: string; glbUrl: string; expiresAt: string };
export type TourState = { job: TourJob | null; publishedRevisionId: string | null };
export type UploadDestination = { endpoint: string; bucket: string; objectPath: string; token: string };
type Allocation = { job: TourJob; upload: UploadDestination };
type FileInfo = { contentType: 'video/mp4' | 'video/quicktime'; fileSize: number };
type RequestOptions = { owner?: boolean; method?: string; body?: object; signal?: AbortSignal };

export const tourEnabled = import.meta.env.VITE_TOUR_ENABLED === 'true';
const apiOrigin = String(import.meta.env.VITE_TOUR_API_ORIGIN || '').replace(/\/+$/, '');
export const connectedTours = tourEnabled && Boolean(apiOrigin);
export const demoTour: TourAsset = {
  revisionId: 'maple-loft-demo',
  glbUrl: import.meta.env.BASE_URL + 'tours/maple-loft.glb',
  expiresAt: '9999-12-31T00:00:00Z',
};

class TourApiError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(status === 401 || status === 403
      ? 'Sign in again with the listing owner’s account.'
      : status === 409
        ? 'The tour has changed or another upload is active. Refresh its status and try again.'
        : 'The tour service couldn’t complete this request. Try again.');
  }
}

async function request<T>(listingId: string, path: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers();
  if (options.body) headers.set('Content-Type', 'application/json');
  if (options.owner) {
    const session = await supabase?.auth.getSession();
    const token = session?.data.session?.access_token;
    if (!token) throw new TourApiError(401);
    headers.set('Authorization', `Bearer ${token}`);
  }
  let response: Response;
  try {
    response = await fetch(`${apiOrigin}/api/v1/listings/${encodeURIComponent(listingId)}${path}`, {
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      credentials: 'omit',
      headers,
      method: options.method,
      referrerPolicy: 'no-referrer',
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Error('Couldn’t reach the tour service. Check your connection and try again.');
  }
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new TourApiError(response.status, typeof error?.errorCode === 'string' ? error.errorCode : undefined);
  }
  return response.status === 204 ? undefined as T : await response.json();
}

export async function getPublicTour(listingId: string, signal: AbortSignal) {
  try {
    return await request<TourAsset>(listingId, '/tour', { signal });
  } catch (error) {
    if (error instanceof TourApiError && error.status === 404) return null;
    throw error;
  }
}

export function getOwnerTour(listingId: string, signal: AbortSignal) {
  return request<TourState>(listingId, '/tour-jobs', { owner: true, signal });
}

export function allocateTourUpload(listingId: string, file: FileInfo, clientUploadId: string, signal: AbortSignal) {
  return request<Allocation>(listingId, '/tour-jobs', {
    body: { ...file, clientUploadId }, method: 'POST', owner: true, signal,
  });
}

export function changeTourJob(listingId: string, jobId: string, action: 'complete' | 'cancel', signal: AbortSignal) {
  return request<{ job: TourJob }>(listingId, `/tour-jobs/${encodeURIComponent(jobId)}/${action}`, {
    method: 'POST', owner: true, signal,
  });
}

export async function confirmStoredUpload(listingId: string, jobId: string, signal: AbortSignal) {
  try {
    return await changeTourJob(listingId, jobId, 'complete', signal);
  } catch (error) {
    if (error instanceof TourApiError && error.code === 'upload_incomplete') return null;
    throw error;
  }
}

export function previewTour(listingId: string, jobId: string, signal: AbortSignal) {
  return request<TourAsset>(listingId, `/tour-jobs/${encodeURIComponent(jobId)}/preview`, { owner: true, signal });
}

export function publishTour(listingId: string, jobId: string, signal: AbortSignal) {
  return request<TourAsset>(listingId, '/tour', { body: { jobId }, method: 'PUT', owner: true, signal });
}

export function unpublishTour(listingId: string, signal: AbortSignal) {
  return request<void>(listingId, '/tour', { method: 'DELETE', owner: true, signal });
}

export function videoInfo(file: Pick<File, 'name' | 'size'>): FileInfo {
  if (file.size <= 0 || file.size > 40 * 1024 * 1024) {
    throw new Error('Use a video that is larger than 0 bytes and no more than 40 MiB.');
  }
  if (/\.mp4$/i.test(file.name)) return { contentType: 'video/mp4', fileSize: file.size };
  if (/\.mov$/i.test(file.name)) return { contentType: 'video/quicktime', fileSize: file.size };
  throw new Error('Choose an MP4 or MOV video.');
}

export const tourFailureMessage = (code: string | null) => {
  switch (code) {
    case 'invalid_video':
    case 'unsupported_video':
      return 'This video couldn’t be read. Try a 15–45 second MP4 or MOV.';
    case 'insufficient_overlap':
      return 'The video didn’t show enough overlapping views. Walk slowly through one room, showing the same surfaces from different positions.';
    case 'upload_expired':
      return 'This upload expired. Start a new upload.';
    case 'upload_canceled':
      return 'This upload was canceled.';
    default:
      return 'This video couldn’t be turned into a 3D tour. Try uploading another walkthrough.';
  }
};
