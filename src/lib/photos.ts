/** Client-side photo prep: shrink big phone photos before upload so they stay fast and under the size limits. */
export const MAX_PHOTOS = 5;
const MAX_EDGE = 1800;
const MAX_BYTES = 5 * 1024 * 1024;
export const PENDING = 'pending-photo:';

export async function preparePhoto(file: File): Promise<File> {
  if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) throw new Error(`"${file.name}" isn’t a photo.`);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && file.size <= MAX_BYTES) return file;
    throw new Error(`We couldn’t read "${file.name}". Try a JPG or PNG.`);
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  // Small enough already and a web format: keep the original bytes.
  if (scale === 1 && file.size <= 900 * 1024 && ['image/jpeg', 'image/webp'].includes(file.type)) { bitmap.close(); return file; }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  if (!context) { bitmap.close(); return file; }
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  if (!blob) return file;
  return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg', lastModified: Date.now() });
}

/** Replace `pending-photo:N` placeholders with uploaded URLs, keeping the owner’s chosen order. */
export function fillPending(images: string[], uploaded: string[]): string[] {
  const used = new Set<number>();
  const out = images.flatMap(image => {
    if (!image.startsWith(PENDING)) return [image];
    const index = Number(image.slice(PENDING.length));
    used.add(index);
    return uploaded[index] ? [uploaded[index]] : [];
  });
  return [...out, ...uploaded.filter((_, index) => !used.has(index))];
}
