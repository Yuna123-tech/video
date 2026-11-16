import { int16ToWav } from './audioUtils';

// Pull what the model needs out of a reference video, in the browser:
// a handful of small frames, a cut count (how fast the visuals change) and a short audio slice.
// Sending these instead of the whole file keeps the request small whatever the video size.

export interface ReferenceSample {
  frames: string[]; // JPEG data URLs
  duration: number; // Seconds analysed
  cuts: number;
  avgShot: number;
  aspect: number; // width / height
  audioWavBase64: string | null;
}

const MAX_ANALYSE_SECONDS = 120;
const MAX_FRAMES = 24;
const STEP = 0.5; // Seconds between cut-detection samples

const seek = (video: HTMLVideoElement, t: number) => new Promise<void>((resolve) => {
  const done = () => { video.removeEventListener('seeked', done); resolve(); };
  video.addEventListener('seeked', done);
  video.currentTime = t;
});

const toBase64 = async (blob: Blob) => {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
};

// First ~40 s of narration, 16 kHz mono: enough to judge tone and pace
const extractAudio = async (file: File): Promise<string | null> => {
  try {
    const ctx = new AudioContext();
    let decoded: AudioBuffer;
    try {
      decoded = await ctx.decodeAudioData(await file.arrayBuffer());
    } finally {
      ctx.close();
    }
    const seconds = Math.min(40, decoded.duration);
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.ceil(seconds * rate), rate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0, 0, seconds);
    const data = (await offline.startRendering()).getChannelData(0);
    const pcm = new Int16Array(data.length);
    for (let i = 0; i < data.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(data[i] * 32767)));
    return await toBase64(int16ToWav(pcm, rate));
  } catch {
    return null; // No audio track, or a codec the browser can't decode
  }
};

export const sampleReferenceVideo = async (file: File, onProgress?: (fraction: number) => void): Promise<ReferenceSample> => {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('이 브라우저에서 열 수 없는 영상 형식입니다. MP4(H.264)로 올려주세요.'));
    });
    const duration = Math.min(video.duration || 0, MAX_ANALYSE_SECONDS);
    if (!duration) throw new Error('영상 길이를 읽지 못했습니다.');
    const aspect = video.videoWidth / video.videoHeight;

    // Tiny grayscale thumbnails to detect cuts
    const tiny = document.createElement('canvas');
    tiny.width = 32;
    tiny.height = 18;
    const tctx = tiny.getContext('2d', { willReadFrequently: true })!;
    // Frames for the model
    const big = document.createElement('canvas');
    const scale = Math.min(1, 512 / Math.max(video.videoWidth, video.videoHeight));
    big.width = Math.round(video.videoWidth * scale);
    big.height = Math.round(video.videoHeight * scale);
    const bctx = big.getContext('2d')!;

    const steps = Math.max(1, Math.floor(duration / STEP));
    const frameEvery = Math.max(1, Math.floor(steps / MAX_FRAMES));
    const frames: string[] = [];
    let prev: Uint8ClampedArray | null = null;
    let cuts = 0;
    for (let i = 0; i < steps; i++) {
      await seek(video, i * STEP);
      tctx.drawImage(video, 0, 0, tiny.width, tiny.height);
      const px = tctx.getImageData(0, 0, tiny.width, tiny.height).data;
      if (prev) {
        let diff = 0;
        for (let k = 0; k < px.length; k += 4) diff += Math.abs(px[k] - prev[k]) + Math.abs(px[k + 1] - prev[k + 1]) + Math.abs(px[k + 2] - prev[k + 2]);
        if (diff / (px.length / 4) / 3 > 28) cuts++; // Mean per-channel change; animation drift stays well below this
      }
      prev = new Uint8ClampedArray(px);
      if (i % frameEvery === 0 && frames.length < MAX_FRAMES) {
        bctx.drawImage(video, 0, 0, big.width, big.height);
        frames.push(big.toDataURL('image/jpeg', 0.72));
      }
      onProgress?.((i + 1) / steps * 0.85);
    }
    const audioWavBase64 = await extractAudio(file);
    onProgress?.(1);
    return { frames, duration, cuts, avgShot: duration / (cuts + 1), aspect, audioWavBase64 };
  } finally {
    URL.revokeObjectURL(url);
  }
};
