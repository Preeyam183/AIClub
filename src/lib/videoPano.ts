/**
 * Turns a "spin" video (stand in the middle of a room, turn a full circle) into a 360° panorama in the
 * browser. Frames are sampled, the horizontal turn between frames is measured by matching downscaled
 * grayscale frames, and a strip from the centre of each frame is laid side by side (a strip panorama).
 * When the view returns to the first frame the loop is closed. The result is padded into a 2:1
 * equirectangular image the 360° viewer can show. Works with any phone video; no 360° camera needed.
 */
export type PanoResult = { dataUrl: string; vfov: number; degrees: number; closed: boolean; frames: number };
export type Progress = (fraction: number, label: string) => void;

const SMALL_W = 240;
const OUT_H = 640;
const STEP_S = 1 / 8;

function gray(context: CanvasRenderingContext2D, w: number, h: number) {
  const data = context.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
  return out;
}

/** Horizontal offset (in small-frame pixels) that best maps `a` onto `b`, and how good the match is. */
function bestShift(a: Float32Array, b: Float32Array, w: number, h: number, max: number) {
  const rowFrom = Math.floor(h * 0.2), rowTo = Math.floor(h * 0.8);
  const errors = new Map<number, number>();
  const errorAt = (dx: number) => {
    let err = 0, n = 0;
    for (let y = rowFrom; y < rowTo; y += 2) {
      const row = y * w;
      for (let x = Math.max(0, -dx) + 4; x < Math.min(w, w - dx) - 4; x += 2) { err += Math.abs(a[row + x + dx] - b[row + x]); n++; }
    }
    return err / Math.max(n, 1);
  };
  let best = 0, bestErr = Infinity;
  for (let dx = -max; dx <= max; dx++) { const err = errorAt(dx); errors.set(dx, err); if (err < bestErr) { bestErr = err; best = dx; } }
  // Sub-pixel refinement: fit a parabola through the best offset and its neighbours.
  const left = errors.get(best - 1), right = errors.get(best + 1);
  let refined = best;
  if (left != null && right != null) { const curve = left - 2 * bestErr + right; if (curve > 1e-6) refined = best + Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curve))); }
  return { dx: refined, err: bestErr };
}

function seek(video: HTMLVideoElement, time: number) {
  return new Promise<void>(resolve => {
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    video.currentTime = time;
  });
}

export async function videoToPanorama(file: File, onProgress: Progress = () => undefined): Promise<PanoResult> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('This video format can’t be read by the browser. Try an MP4 (H.264).'));
    });
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) throw new Error('The video has no picture.');
    const scale = OUT_H / vh;
    const fw = Math.round(vw * scale);
    const sh = Math.round(SMALL_W * vh / vw);
    const frame = document.createElement('canvas'); frame.width = fw; frame.height = OUT_H;
    const fctx = frame.getContext('2d', { willReadFrequently: true })!;
    const small = document.createElement('canvas'); small.width = SMALL_W; small.height = sh;
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    const strips: { canvas: HTMLCanvasElement; width: number }[] = [];
    const duration = Number.isFinite(video.duration) ? video.duration : 30;
    const ratio = fw / SMALL_W;
    let first: Float32Array | null = null, previous: Float32Array | null = null;
    let direction = 0, total = 0, exact = 0, frames = 0, closed = false, closeTrim = 0, bestClose = Infinity;

    for (let time = 0; time < duration - 0.05; time += STEP_S) {
      await seek(video, time);
      fctx.drawImage(video, 0, 0, fw, OUT_H);
      sctx.drawImage(video, 0, 0, SMALL_W, sh);
      const g = gray(sctx, SMALL_W, sh);
      frames++;
      onProgress(Math.min(0.9, time / duration * 0.9), 'Reading the video');
      if (!previous) { first = g; previous = g; continue; }
      const { dx } = bestShift(previous, g, SMALL_W, sh, Math.floor(SMALL_W * 0.3));
      if (!direction && Math.abs(dx) >= 2) direction = Math.sign(dx);
      const move = direction ? Math.max(0, dx * direction) : 0;
      if (move < 1.5) continue; // too little turn to measure well (or turning back): wait for more
      previous = g;
      exact += move * ratio;
      const width = Math.round(exact) - total;
      if (width < 1) continue;
      const strip = document.createElement('canvas'); strip.width = width; strip.height = OUT_H;
      // Turning right moves the picture left (dx > 0 here), so new content enters on the right of centre.
      const from = Math.round(fw / 2 - (direction > 0 ? 0 : width));
      strip.getContext('2d')!.drawImage(frame, from, 0, width, OUT_H, 0, 0, width, OUT_H);
      strips.push({ canvas: strip, width });
      total += width;
      // After most of a turn, look for the first frame coming back into view to close the loop.
      if (first && total > fw * 2.5) {
        const { dx: back, err } = bestShift(first, g, SMALL_W, sh, Math.floor(SMALL_W * 0.45));
        if (err < bestClose) bestClose = err;
        // Only close once we've reached or passed the start (back * direction >= 0); trim the overlap.
        if (err < 9 && back * direction >= 0 && back * direction < SMALL_W * 0.45) { closed = true; closeTrim = Math.round(back * direction * ratio); break; }
      }
    }
    if (total < fw * 1.2) throw new Error('Not enough turning in this video. Stand in the middle of the room and turn slowly in a full circle.');

    onProgress(0.93, 'Stitching the panorama');
    const width = Math.max(fw, total - closeTrim);
    const strip = document.createElement('canvas'); strip.width = width; strip.height = OUT_H;
    const stx = strip.getContext('2d')!;
    let x = direction > 0 ? 0 : width;
    for (const part of strips) {
      if (direction > 0) { stx.drawImage(part.canvas, x, 0); x += part.width; } else { x -= part.width; stx.drawImage(part.canvas, x, 0); }
    }
    // How much of the circle the strip covers, and the vertical field of view that implies.
    // Cylinder focal length in pixels: a full turn spans 2πf. Without a closed loop, assume a typical 65° phone lens.
    const focal = closed ? width / (2 * Math.PI) : fw / (2 * Math.tan(65 * Math.PI / 360));
    const degrees = closed ? 360 : Math.min(360, width / focal * 180 / Math.PI);
    const vfov = Math.min(140, 2 * Math.atan(OUT_H / 2 / focal) * 180 / Math.PI);

    onProgress(0.97, 'Making it 360°');
    const eqW = Math.round(width * 360 / degrees);
    const eqH = Math.round(eqW / 2);
    const bandH = Math.round(eqH * vfov / 180);
    const top = Math.round((eqH - bandH) / 2);
    const out = document.createElement('canvas'); out.width = eqW; out.height = eqH;
    const ctx = out.getContext('2d')!;
    // Fill above and below with the edge colours, softened, so looking up or down isn't a hard edge.
    ctx.filter = 'blur(28px)';
    ctx.drawImage(strip, 0, 0, width, OUT_H, 0, 0, eqW, eqH);
    ctx.drawImage(strip, 0, 0, width, 4, 0, -20, eqW, top + 40);
    ctx.drawImage(strip, 0, OUT_H - 4, width, 4, 0, top + bandH - 20, eqW, eqH - top - bandH + 40);
    ctx.filter = 'none';
    ctx.drawImage(strip, 0, top, width, bandH);
    onProgress(1, 'Done');
    return { dataUrl: out.toDataURL('image/jpeg', 0.85), vfov, degrees: Math.round(degrees), closed, frames };
  } finally {
    URL.revokeObjectURL(url);
  }
}
