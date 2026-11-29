import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { allocateTourUpload, changeTourJob, confirmStoredUpload, getPublicTour, tourFailureMessage, videoInfo } from './tours';

vi.mock('./supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'owner-jwt' } } }) } },
}));

afterEach(() => vi.unstubAllGlobals());

describe('tour contracts', () => {
  it('offers an anonymous published-tour lookup and treats 404 as no tour', async () => {
    const request = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', request);
    const signal = new AbortController().signal;
    await expect(getPublicTour('listing/a', signal)).resolves.toBeNull();
    const [url, options] = request.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/listings\/listing%2Fa\/tour$/);
    expect(options).toMatchObject({ cache: 'no-store', signal });
    expect(options.headers.has('Authorization')).toBe(false);
  });

  it('authenticates the owner, reuses the upload ID, and confirms with the job ID', async () => {
    const job = { id: 'job', status: 'awaiting_upload', stage: null, errorCode: null };
    const upload = { endpoint: 'https://storage.example/tus', bucket: 'private', objectPath: 'source.mov', token: 'signed' };
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ job, upload }))
      .mockResolvedValueOnce(Response.json({ job: { ...job, status: 'queued' } }));
    vi.stubGlobal('fetch', request);
    const signal = new AbortController().signal;
    const file = videoInfo({ name: 'room.MOV', size: 42 });
    await expect(allocateTourUpload('listing', file, 'upload-id', signal)).resolves.toEqual({ job, upload });
    await expect(changeTourJob('listing', job.id, 'complete', signal)).resolves.toMatchObject({ job: { status: 'queued' } });

    const [allocateUrl, allocateRequest] = request.mock.calls[0];
    expect(allocateUrl).toMatch(/\/listings\/listing\/tour-jobs$/);
    expect(allocateRequest.method).toBe('POST');
    expect(allocateRequest.headers.get('Authorization')).toBe('Bearer owner-jwt');
    expect(JSON.parse(allocateRequest.body)).toEqual({
      clientUploadId: 'upload-id', contentType: 'video/quicktime', fileSize: 42,
    });
    expect(request.mock.calls[1][0]).toMatch(/\/tour-jobs\/job\/complete$/);
  });

  it('rejects empty, unsupported, and oversized uploads before calling the service', () => {
    const max = 40 * 1024 * 1024;
    expect(videoInfo({ name: 'room.mp4', size: max })).toEqual({ contentType: 'video/mp4', fileSize: max });
    expect(() => videoInfo({ name: 'room.mp4', size: max + 1 })).toThrow('40 MiB');
    expect(() => videoInfo({ name: 'room.mov', size: 0 })).toThrow('0 bytes');
    expect(() => videoInfo({ name: 'room.webm', size: 42 })).toThrow('MP4 or MOV');
    expect(tourFailureMessage('insufficient_overlap')).toContain('different positions');
  });

  it('distinguishes a missing upload from a ready file when resuming', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ errorCode: 'upload_incomplete' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ job: { status: 'queued' } }));
    vi.stubGlobal('fetch', request);
    const signal = new AbortController().signal;
    await expect(confirmStoredUpload('listing', 'job', signal)).resolves.toBeNull();
    await expect(confirmStoredUpload('listing', 'job', signal)).resolves.toEqual({ job: { status: 'queued' } });
  });

  it('ships a small GLB with geometry and an embedded texture', async () => {
    const bytes = await readFile(new URL('../../public/tours/maple-loft.glb', import.meta.url));
    expect(bytes.subarray(0, 4).toString()).toBe('glTF');
    expect(bytes.readUInt32LE(4)).toBe(2);
    expect(bytes.readUInt32LE(8)).toBe(bytes.length);
    const metadata = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());
    expect(metadata.meshes.length).toBeGreaterThan(0);
    expect(metadata.images).toEqual([{ bufferView: expect.any(Number), mimeType: 'image/png' }]);
    expect(metadata.textures).toEqual([{ source: 0 }]);
    expect(metadata.buffers.every((buffer: { uri?: string }) => !buffer.uri)).toBe(true);
    expect(bytes.length).toBeLessThan(200_000);
  });
});
