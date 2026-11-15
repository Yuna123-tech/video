import { int16ToWav } from './audioUtils';

// Gemini voice replication wants 16-bit, mono, 24 kHz WAV. Browsers record webm/ogg/mp4,
// so decode whatever we got and resample it.
const TARGET_RATE = 24000;

export interface PreparedRecording {
  base64: string; // WAV, base64 without the data: prefix
  duration: number; // Seconds
  rms: number; // 0..1 average loudness of the voiced part
  url: string; // Object URL for playback
}

const toBase64 = async (blob: Blob): Promise<string> => {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) bin += String.fromCharCode(...buf.subarray(i, i + CHUNK));
  return btoa(bin);
};

export const prepareRecording = async (blob: Blob): Promise<PreparedRecording> => {
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally {
    ctx.close();
  }
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * TARGET_RATE)), TARGET_RATE);
  const src = offline.createBufferSource();
  src.buffer = decoded; // Multi-channel input is downmixed to mono by the 1-channel context
  src.connect(offline.destination);
  src.start();
  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);

  let peak = 0;
  let sumSq = 0;
  let voiced = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
    if (a > 0.02) { sumSq += samples[i] * samples[i]; voiced++; }
  }
  // Gentle normalization so quiet phone recordings still have enough level
  const gain = peak > 0 ? Math.min(4, 0.9 / peak) : 1;
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * gain * 32767)));

  const wav = int16ToWav(pcm, TARGET_RATE);
  return {
    base64: await toBase64(wav),
    duration: rendered.duration,
    rms: voiced ? Math.sqrt(sumSq / voiced) * gain : 0,
    url: URL.createObjectURL(wav),
  };
};

// Microphone recorder with a stop() that resolves to the recorded audio
export const startMicRecording = async (): Promise<{ stop: () => Promise<Blob>; cancel: () => void }> => {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('이 브라우저에서는 마이크 녹음을 지원하지 않습니다.');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  recorder.start();
  const release = () => stream.getTracks().forEach(t => t.stop());
  return {
    stop: () => new Promise<Blob>(resolve => {
      recorder.onstop = () => {
        release();
        resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
      };
      recorder.stop();
    }),
    cancel: () => {
      recorder.onstop = release;
      if (recorder.state !== 'inactive') recorder.stop();
      else release();
    },
  };
};

const STORAGE_KEY = 'customVoices';

export const loadCustomVoices = <T,>(): T[] => {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
};

export const saveCustomVoices = (list: unknown[]) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch { /* storage unavailable */ }
};
