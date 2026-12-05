import { adminClient, equalSecret, HttpError, json, readObject, serve } from '../_shared/http.ts';

const acceptedSources = new Set(['property_site', 'rentcast', 'survey', 'reddit', 'facebook_submitted']);

serve(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const secret = Deno.env.get('RENTCHECK_IMPORT_TOKEN');
  if (!secret) throw new HttpError(503, 'import_unavailable');
  if (!await equalSecret(req.headers.get('x-rentcheck-import-token') ?? '', secret)) {
    throw new HttpError(401, 'authentication_required');
  }
  const payload = await readObject(req, 1024 * 1024);
  for (const field of ['raw', 'offers', 'tiers', 'market']) {
    const rows = payload[field];
    if (!Array.isArray(rows) || rows.length > 200 || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new HttpError(400, 'invalid_import');
    }
    if (field === 'raw' || field === 'offers') {
      const ids = new Set<string>();
      for (const row of rows) {
        if (!acceptedSources.has(row.source) || typeof row.source_id !== 'string' || !row.source_id.trim() || row.source_id.length > 250) {
          throw new HttpError(400, 'invalid_source_record');
        }
        const id = `${row.source}:${row.source_id}`;
        if (ids.has(id)) throw new HttpError(400, 'duplicate_source_record');
        ids.add(id);
      }
    }
  }
  const { data, error } = await adminClient().rpc('rentcheck_import_batch', { payload });
  if (error) {
    console.error('Catalog batch rejected', error.code);
    throw new HttpError(422, 'catalog_batch_rejected');
  }
  return json(data);
});
