import { adminClient, HttpError, json, projectUrl, readObject, requireUser, serve, uuid } from '../_shared/http.ts';

const sourceBucket = 'rentcheck-tour-sources';
const assetBucket = 'rentcheck-tour-assets';
type Job = {
  id: string; state: string; stage: string | null; error_code: string | null; glb_path: string | null;
  file_size: number; source_path: string; attempt: number;
};

function publicJob(row: Job) {
  return { id: row.id, status: row.state, stage: row.stage, errorCode: row.error_code };
}

async function asset(db: ReturnType<typeof adminClient>, row: Pick<Job, 'id' | 'glb_path'>) {
  if (!row.glb_path) throw new HttpError(409, 'tour_not_ready');
  const { data, error } = await db.storage.from(assetBucket).createSignedUrl(row.glb_path, 300);
  if (error || !data) throw new HttpError(503, 'storage_unavailable');
  return { revisionId: row.id, glbUrl: data.signedUrl, expiresAt: new Date(Date.now() + 300_000).toISOString() };
}

serve(async req => {
  const match = new URL(req.url).pathname.match(/\/tours\/api\/v1\/listings\/([^/]+)(\/tour(?:-jobs)?)(?:\/([^/]+)\/(complete|cancel|preview))?$/);
  if (!match) throw new HttpError(404, 'not_found');
  const [, listingId, path, jobId, action] = match;
  if (!uuid(listingId) || (jobId && (!uuid(jobId) || path !== '/tour-jobs'))) throw new HttpError(404, 'not_found');

  const db = adminClient();
  if (path === '/tour' && req.method === 'GET') {
    const { data, error } = await db.rpc('rentcheck_public_tour', { p_listing: listingId }).maybeSingle();
    if (error) throw new HttpError(503, 'storage_unavailable');
    if (!data) throw new HttpError(404, 'not_found');
    return json(await asset(db, data as Pick<Job, 'id' | 'glb_path'>));
  }

  const { user, client } = await requireUser(req);
  const ownership = await client.from('rentcheck_listings').select('id').eq('id', listingId).eq('owner_id', user.id).maybeSingle();
  if (ownership.error) throw new HttpError(503, 'service_error');
  if (!ownership.data) throw new HttpError(404, 'not_found');

  const jobs = () => db.from('rentcheck_tour_jobs');
  const published = () => db.from('rentcheck_published_tours');
  if (path === '/tour') {
    if (req.method !== 'PUT' && req.method !== 'DELETE') throw new HttpError(405, 'method_not_allowed');
    const revision = req.method === 'PUT' ? (await readObject(req)).jobId : null;
    if (req.method === 'PUT' && !uuid(revision)) throw new HttpError(400, 'invalid_request');
    const { data, error } = await db.rpc('rentcheck_set_published_tour', {
      p_listing: listingId, p_owner: user.id, p_job: revision,
    });
    if (error) throw new HttpError(503, 'service_error');
    if (!data) throw new HttpError(409, 'tour_not_ready');
    if (!revision) return json(null, 204);
    const ready = await jobs().select('id,glb_path').eq('listing_id', listingId).eq('id', revision).single();
    if (ready.error) throw new HttpError(503, 'service_error');
    return json(await asset(db, ready.data));
  }

  if (!jobId && req.method === 'GET') {
    const [latest, publication] = await Promise.all([
      jobs().select('id,state,stage,error_code').eq('listing_id', listingId)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle(),
      published().select('job_id').eq('listing_id', listingId).maybeSingle(),
    ]);
    if (latest.error || publication.error) throw new HttpError(503, 'service_error');
    return json({ job: latest.data ? publicJob(latest.data as Job) : null, publishedRevisionId: publication.data?.job_id ?? null });
  }

  if (jobId && action === 'preview' && req.method === 'GET') {
    const { data, error } = await jobs().select('id,glb_path').eq('listing_id', listingId).eq('id', jobId).maybeSingle();
    if (error) throw new HttpError(503, 'service_error');
    if (!data) throw new HttpError(404, 'not_found');
    return json(await asset(db, data));
  }

  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  if ((!jobId || action === 'complete') && Deno.env.get('RENTCHECK_CV_UPLOADS_ENABLED') !== 'true') {
    throw new HttpError(503, 'worker_unavailable');
  }

  const store = db.storage.from(sourceBucket);
  if (!jobId) {
    const { clientUploadId, contentType, fileSize } = await readObject(req);
    if (!uuid(clientUploadId) || (contentType !== 'video/mp4' && contentType !== 'video/quicktime') ||
      typeof fileSize !== 'number' || !Number.isInteger(fileSize) || fileSize < 1 || fileSize > 40 * 1024 * 1024) {
      throw new HttpError(400, 'invalid_request');
    }
    const { data, error } = await db.rpc('rentcheck_allocate_tour', {
      p_listing: listingId, p_owner: user.id, p_upload: clientUploadId, p_type: contentType, p_size: fileSize,
    });
    if (error) throw new HttpError(error.code === '23505' ? 409 : 503, 'upload_unavailable');
    const job = data as Job | null;
    if (!job?.id) throw new HttpError(404, 'not_found');
    const signed = await store.createSignedUploadUrl(job.source_path, { upsert: false });
    if (signed.error) throw new HttpError(503, 'storage_unavailable');
    const storageUrl = new URL(projectUrl);
    if (storageUrl.hostname.endsWith('.supabase.co')) storageUrl.hostname = storageUrl.hostname.replace('.supabase.co', '.storage.supabase.co');
    return json({ job: publicJob(job), upload: {
      endpoint: new URL('/storage/v1/upload/resumable/sign', storageUrl).href,
      bucket: sourceBucket, objectPath: job.source_path, token: signed.data.token,
    } });
  }

  if (action !== 'cancel' && action !== 'complete') throw new HttpError(405, 'method_not_allowed');
  const found = await jobs().select('*').eq('listing_id', listingId).eq('id', jobId).maybeSingle();
  if (found.error) throw new HttpError(503, 'service_error');
  if (!found.data) throw new HttpError(404, 'not_found');
  const job = found.data as Job;
  if (action === 'complete' && (job.state === 'queued' || job.attempt > 0) ||
    action === 'cancel' && job.error_code === 'upload_canceled') return json({ job: publicJob(job) });
  if (job.state !== 'awaiting_upload') throw new HttpError(409, 'upload_closed');
  if (action === 'complete') {
    const info = await store.info(job.source_path);
    if (info.error) {
      const status = 'status' in info.error ? Number(info.error.status) : 0;
      if (status === 404 || status === 400) throw new HttpError(409, 'upload_incomplete');
      throw new HttpError(503, 'storage_unavailable');
    }
    if (info.data.size !== job.file_size) throw new HttpError(409, 'upload_incomplete');
  }
  const updates = action === 'complete' ? { state: 'queued', stage: 'queued' }
    : { state: 'failed', stage: null, error_code: 'upload_canceled' };
  let change = jobs().update({ ...updates, updated_at: new Date().toISOString() })
    .eq('listing_id', listingId).eq('id', jobId).eq('state', 'awaiting_upload');
  if (action === 'complete') change = change.gt('created_at', new Date(Date.now() - 7_200_000).toISOString());
  const changed = await change.select().maybeSingle();
  if (changed.error) throw new HttpError(503, 'service_error');
  if (!changed.data) throw new HttpError(409, 'upload_closed');
  return json({ job: publicJob(changed.data as Job) });
});
