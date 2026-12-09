import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { errorText } from '../context/AppContext';
import {
  allocateTourUpload, changeTourJob, confirmStoredUpload, getOwnerTour, previewTour, publishTour, tourFailureMessage, tourUploadsEnabled,
  unpublishTour, videoInfo,
} from '../lib/tours';
import type { TourAsset, TourJob, TourState } from '../lib/tours';
import { readPendingUpload, uploadFileKey, uploadVideo, writePendingUpload } from '../lib/tourUpload';
import type { PendingUpload } from '../lib/tourUpload';
import { TourPreview } from './TourPanel';

const stages: Record<string, string> = {
  downloading: 'Downloading source video',
  normalizing: 'Preparing the source video',
  extracting_frames: 'Extracting frames',
  estimating_cameras: 'Estimating camera positions',
  building_mesh: 'Building room geometry',
  exporting_glb: 'Exporting the 3D scene',
  uploading_artifacts: 'Saving the 3D scene',
  reconstructing: 'Reconstructing the room',
  validating: 'Checking the 3D scene',
};

function statusFor(job: TourJob | null) {
  switch (job?.status) {
    case 'awaiting_upload': return 'Waiting for the video upload to finish.';
    case 'queued': return 'Your video is queued for processing.';
    case 'processing': return job.stage && stages[job.stage] ? `${stages[job.stage]}…` : 'Building the 3D tour…';
    case 'ready': return 'The 3D tour is ready to preview.';
    case 'failed': return tourFailureMessage(job.errorCode);
    default: return '';
  }
}

export default function TourEditor({
  listingId, ownerId, listingAvailable,
}: { listingId: string; ownerId: string; listingAvailable: boolean }) {
  const headingId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const action = useRef<AbortController | null>(null);
  const pending = useRef<PendingUpload | null>(null);
  const [state, setState] = useState<TourState | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [statusError, setStatusError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [preview, setPreview] = useState<TourAsset | null>(null);
  const [reviewed, setReviewed] = useState<string | null>(null);
  const job = state?.job ?? null;
  const published = state?.publishedRevisionId;
  const awaitingUpload = job?.status === 'awaiting_upload';
  const processing = job?.status === 'queued' || job?.status === 'processing';

  useEffect(() => () => action.current?.abort(), []);

  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function readStatus() {
      try {
        const current = await getOwnerTour(listingId, controller.signal);
        if (controller.signal.aborted) return;
        setState(current);
        setStatusError('');
      } catch {
        if (!controller.signal.aborted) setStatusError('Couldn’t refresh the 3D tour status.');
      }
      if (processing && !controller.signal.aborted) timer = setTimeout(() => void readStatus(), 4000);
    }
    if (processing) timer = setTimeout(() => void readStatus(), 4000);
    else void readStatus();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [busy, listingId, processing, refresh]);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true);
    setError('');
    try {
      await operation(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure));
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        setProgress(null);
      }
      if (action.current === controller) action.current = null;
    }
  }

  function remember(upload: PendingUpload | null) {
    pending.current = upload;
    writePendingUpload(ownerId, listingId, upload);
  }

  function chooseVideo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || processing) return;
    void run(async signal => {
      const info = videoInfo(file);
      const fileKey = await uploadFileKey(file);
      signal.throwIfAborted();
      const previous = !job || awaitingUpload ? pending.current ?? readPendingUpload(ownerId, listingId) : null;
      if (awaitingUpload && previous?.fileKey !== fileKey) {
        throw new Error('Select the same video to resume, or cancel the current upload and start a new one.');
      }
      const upload = previous?.fileKey === fileKey
        ? previous
        : { clientUploadId: crypto.randomUUID(), fileKey };
      remember(upload);
      const allocated = await allocateTourUpload(listingId, info, upload.clientUploadId, signal);
      signal.throwIfAborted();
      setPreview(null);
      setReviewed(null);
      setState(current => ({ job: allocated.job, publishedRevisionId: current?.publishedRevisionId ?? null }));
      const jobId = allocated.job.id;
      let completed = awaitingUpload ? await confirmStoredUpload(listingId, jobId, signal) : null;
      if (!completed) {
        setProgress(0);
        try {
          await uploadVideo(file, allocated.upload, signal, setProgress);
        } catch (failure) {
          signal.throwIfAborted();
          // Storage can finish the upload even when the browser loses the final response.
          completed = await confirmStoredUpload(listingId, jobId, signal).catch(() => null);
          if (!completed) throw failure;
        }
        completed ??= await changeTourJob(listingId, jobId, 'complete', signal);
      }
      signal.throwIfAborted();
      remember(null);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      setState(current => ({ job: completed.job, publishedRevisionId: current?.publishedRevisionId ?? null }));
    });
  }

  function cancelUpload() {
    if (!job || !awaitingUpload) return;
    void run(async signal => {
      const { job: canceled } = await changeTourJob(listingId, job.id, 'cancel', signal);
      signal.throwIfAborted();
      remember(null);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      setState(current => ({ job: canceled, publishedRevisionId: current?.publishedRevisionId ?? null }));
    });
  }

  function openPreview() {
    if (!job || job.status !== 'ready') return;
    void run(async signal => {
      const asset = await previewTour(listingId, job.id, signal);
      if (!signal.aborted) {
        setReviewed(null);
        setPreview(asset);
      }
    });
  }

  function setPublication(publish: boolean) {
    if (publish && (!job || job.status !== 'ready' || reviewed !== job.id || !listingAvailable)) return;
    void run(async signal => {
      const revision = publish && job ? await publishTour(listingId, job.id, signal) : null;
      if (!publish) await unpublishTour(listingId, signal);
      if (!signal.aborted) {
        setState(current => ({ job: current?.job ?? null, publishedRevisionId: revision?.revisionId ?? null }));
      }
    });
  }

  return <section className="tour-editor" aria-labelledby={headingId}>
    <h2 id={headingId}>3D tour</h2>
    <p className="tour-help">Record one room as you walk slowly through it. Show the same surfaces from several positions.</p>
    {!state && !statusError && <p className="tour-feedback" role="status">Checking tour status…</p>}
    <div aria-live="polite">
      {published && <p className="tour-feedback">{listingAvailable
        ? 'A 3D tour is published on this listing.'
        : 'The published tour is hidden while this place is marked rented.'}</p>}
      {job && <p className="tour-feedback">{statusFor(job)}</p>}
    </div>
    {statusError && <div className="tour-actions">
      <p className="tour-feedback" role="alert">{statusError}</p>
      <button type="button" className="button secondary" disabled={busy} onClick={() => setRefresh(value => value + 1)}>Refresh tour status</button>
    </div>}
    {!tourUploadsEnabled && !processing && <p className="tour-help">Walkthrough processing is currently unavailable.</p>}
    {!tourUploadsEnabled && awaitingUpload && <button type="button" className="button secondary" disabled={busy} onClick={cancelUpload}>Cancel upload</button>}
    {tourUploadsEnabled && state && !processing && <form className="tour-upload" onSubmit={chooseVideo}>
      <label className="field">Walkthrough video
        <input ref={fileInput} type="file" accept=".mp4,.mov,video/mp4,video/quicktime" disabled={busy}
          onChange={event => setFile(event.target.files?.[0] ?? null)} />
        <small>MP4 or MOV · 15–45 seconds · Up to 40 MiB</small>
      </label>
      <div className="tour-actions">
        <button type="submit" className="button primary" disabled={busy || !file}>
          {awaitingUpload ? 'Resume video upload' : 'Upload walkthrough'}
        </button>
        {awaitingUpload && <button type="button" className="button secondary" disabled={busy} onClick={cancelUpload}>Cancel upload</button>}
      </div>
    </form>}
    {progress !== null && <div className="tour-progress">
      <label>Video upload <progress value={progress} max={100} /></label>
      <span>{progress}%</span>
    </div>}
    {job?.status === 'ready' && <div className="tour-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={preview
        ? () => { setReviewed(null); setPreview(null); }
        : openPreview}>{preview ? 'Close preview' : 'Preview 3D tour'}</button>
      {published !== job.id && listingAvailable && <button type="button" className="button primary" disabled={busy || reviewed !== job.id}
        onClick={() => setPublication(true)}>Publish 3D tour</button>}
    </div>}
    {preview && job?.status === 'ready' && preview.revisionId === job.id && <TourPreview asset={preview} onReady={setReviewed} />}
    {published && <button type="button" className="button secondary" disabled={busy}
      onClick={() => setPublication(false)}>Unpublish 3D tour</button>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
}
