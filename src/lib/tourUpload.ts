import { Upload } from 'tus-js-client';
import { videoInfo } from './tours';
import type { UploadDestination } from './tours';

export type PendingUpload = { clientUploadId: string; fileKey: string };

export async function uploadFileKey(file: File) {
  const metadata = new TextEncoder().encode(JSON.stringify([file.name, file.size, file.lastModified]));
  const digest = await crypto.subtle.digest('SHA-256', metadata);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

const storageKey = (ownerId: string, listingId: string) => `rentcheck-tour-upload-v1:${ownerId}:${listingId}`;

export function readPendingUpload(ownerId: string, listingId: string): PendingUpload | null {
  try {
    const pending = JSON.parse(localStorage.getItem(storageKey(ownerId, listingId)) || 'null');
    return pending && typeof pending.clientUploadId === 'string' && typeof pending.fileKey === 'string'
      ? { clientUploadId: pending.clientUploadId, fileKey: pending.fileKey }
      : null;
  } catch {
    return null;
  }
}

export function writePendingUpload(ownerId: string, listingId: string, pending: PendingUpload | null) {
  try {
    const key = storageKey(ownerId, listingId);
    if (pending) localStorage.setItem(key, JSON.stringify(pending));
    else localStorage.removeItem(key);
  } catch {
    // An upload can still complete without browser storage.
  }
}

export function uploadVideo(
  file: File,
  destination: UploadDestination,
  signal: AbortSignal,
  onProgress: (percentage: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const { endpoint, token, bucket, objectPath } = destination;
    const upload = new Upload(file, {
      endpoint,
      chunkSize: 6 * 1024 * 1024,
      fingerprint: () => Promise.resolve(`rentcheck-tour:${bucket}:${objectPath}`),
      headers: { 'x-signature': token },
      metadata: { bucketName: bucket, objectName: objectPath, contentType: videoInfo(file).contentType },
      removeFingerprintOnSuccess: true,
      retryDelays: [0, 1000, 3000, 5000, 10000],
      onProgress: (uploaded, total) => {
        if (!signal.aborted) onProgress(Math.round(uploaded / total * 100));
      },
      onSuccess: () => {
        signal.removeEventListener('abort', abort);
        resolve();
      },
      onError: () => {
        signal.removeEventListener('abort', abort);
        reject(new Error('The upload was interrupted. Select the same video and try again.'));
      },
    });
    function abort() {
      void upload.abort().catch(() => undefined);
      reject(signal.reason);
    }
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    void upload.findPreviousUploads().then(previous => {
      if (signal.aborted) return;
      if (previous[0]) upload.resumeFromPreviousUpload(previous[0]);
      upload.start();
    }).catch(() => {
      if (!signal.aborted) upload.start();
    });
  });
}
