import { Scene, AspectRatio, BgmSettings } from '../types';
import { buildTimeline } from './subtitleUtils';
import { drawFrame, loadAudioBuffer, prepareProject, RenderOptions, sceneIndexAt, syncVideos } from './frameRenderer';

// Helper to format SRT timestamp: 00:00:00,000
const formatSrtTime = (seconds: number): string => {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const hrs = Math.floor(totalMs / 3600000);
  const mins = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
};

/**
 * Generate YouTube-ready SRT Subtitle string.
 * Uses the same short, speech-timed cues as the rendered video instead of one block per scene.
 */
export const generateSrtContent = (scenes: Scene[], mode: 'dual' | 'en' | 'ko' = 'en', aspectRatio: string = AspectRatio.Landscape): string => {
  const blocks: string[] = [];
  buildTimeline(scenes, aspectRatio).forEach(entry => {
    if (mode === 'en') {
      // English reads better as one block per scene than split mid-sentence
      const en = entry.cues.map(c => c.en).filter(Boolean).join(' ') || entry.cues.map(c => c.ko).join(' ');
      const speechStart = entry.start + (entry.scene.speechOffset ?? 0);
      if (en) blocks.push(`${formatSrtTime(speechStart)} --> ${formatSrtTime(entry.end)}\n${en}`);
      return;
    }
    entry.cues.forEach(cue => {
      const text = mode === 'dual' && cue.en ? `${cue.ko}\n${cue.en}` : cue.ko;
      if (text) blocks.push(`${formatSrtTime(entry.start + cue.start)} --> ${formatSrtTime(entry.start + cue.end)}\n${text}`);
    });
  });
  return blocks.map((b, i) => `${i + 1}\n${b}\n`).join('\n');
};

/**
 * Download SRT file for YouTube upload
 */
export const downloadSrtFile = (scenes: Scene[], mode: 'dual' | 'en' | 'ko' = 'en', filename?: string, aspectRatio?: string) => {
  const defaultName = mode === 'en' ? 'youtube_english_subtitles.srt' : mode === 'dual' ? 'youtube_bilingual_subtitles.srt' : 'youtube_korean_subtitles.srt';
  const content = generateSrtContent(scenes, mode, aspectRatio);
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || defaultName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

// Ensure fonts are loaded
const loadFonts = async () => {
  if (!document.fonts) return;
  await Promise.all([
    document.fonts.load(`700 40px "Noto Sans KR"`),
    document.fonts.load(`900 40px "Noto Sans KR"`),
  ]).catch(() => {});
  await document.fonts.ready;
};

const pickMimeType = () => {
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ];
  return candidates.find(t => MediaRecorder.isTypeSupported(t)) || 'video/webm';
};

export const renderAndDownloadVideo = async (
  scenes: Scene[],
  options: RenderOptions,
  onProgress: (percent: number, message: string) => void,
  bgm?: BgmSettings,
  filename = 'video'
) => {
  await loadFonts();

  const audioCtx = new AudioContext();
  const dest = audioCtx.createMediaStreamDestination();

  try {
    onProgress(0, '장면 준비 중...');
    const project = await prepareProject(scenes, options, audioCtx, f => onProgress(f * 20, '장면 준비 중...'));
    const { width, height, total: totalDuration } = project;
    if (!totalDuration) throw new Error('렌더링할 장면이 없습니다.');

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error("Could not get canvas context");

    let bgmBuffer: AudioBuffer | null = null;
    if (bgm?.url) {
      onProgress(20, '배경음악 준비 중...');
      try { bgmBuffer = await loadAudioBuffer(bgm.url, audioCtx); } catch (e) { console.warn('Failed to load BGM', e); }
    }

    const stream = canvas.captureStream(30);
    dest.stream.getAudioTracks().forEach(track => stream.addTrack(track));
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 192_000 });
    const chunks: Blob[] = [];
    recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
    const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });

    // Draw the first frame before recording starts so the video doesn't open on black
    drawFrame(ctx, project, 0);
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    recorder.start(1000);

    // --- Schedule all audio on the AudioContext clock (sample-accurate, no drift) ---
    const t0 = audioCtx.currentTime + 0.15;
    project.scenes.forEach(p => {
      if (!p.audio) return;
      const src = audioCtx.createBufferSource();
      src.buffer = p.audio;
      src.connect(dest);
      src.start(t0 + p.entry.start);
    });

    if (bgmBuffer && bgm) {
      const gain = audioCtx.createGain();
      const vol = Math.max(0, Math.min(1, bgm.volume));
      const fadeOut = Math.min(2, totalDuration / 4);
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(vol, t0 + 1);
      gain.gain.setValueAtTime(vol, t0 + totalDuration - fadeOut);
      gain.gain.linearRampToValueAtTime(0, t0 + totalDuration);
      const src = audioCtx.createBufferSource();
      src.buffer = bgmBuffer;
      src.loop = true;
      src.connect(gain).connect(dest);
      src.start(t0);
      src.stop(t0 + totalDuration + 0.1);
    }

    // --- Frame loop driven by the audio clock ---
    while (true) {
      const now = audioCtx.currentTime - t0;
      if (now >= totalDuration) break;
      const t = Math.max(0, now);
      syncVideos(project, t, true);
      drawFrame(ctx, project, t);
      const idx = sceneIndexAt(project, t);
      onProgress(20 + (t / totalDuration) * 80, `비디오 합성 중... (${idx + 1}/${project.scenes.length})`);
      await new Promise(r => setTimeout(r, 1000 / 30));
    }
    syncVideos(project, 0, false);

    await new Promise(r => setTimeout(r, 300));
    recorder.stop();
    await stopped;

    const blob = new Blob(chunks, { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${filename}.${mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    onProgress(100, '완료');
  } finally {
    audioCtx.close();
  }
};

// YouTube chapters ("0:00 무엇이") from the real narration timing
export const buildChapterTimestamps = (scenes: Scene[], chapters: string[] | undefined, aspectRatio: string) => {
  if (!chapters?.length) return null;
  const timeline = buildTimeline(scenes, aspectRatio);
  const starts: { name: string; at: number }[] = [];
  timeline.forEach(entry => {
    const c = entry.scene.chapter;
    if (c === undefined || !chapters[c]) return;
    if (!starts.length || starts[starts.length - 1].name !== chapters[c]) starts.push({ name: chapters[c], at: entry.start });
  });
  if (!starts.length) return null;
  starts[0].at = 0;
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const total = timeline.length ? timeline[timeline.length - 1].end : 0;
  // YouTube only shows chapters when there are 3+, each at least 10 seconds long
  const valid = starts.length >= 3 && starts.every((c, i) => (starts[i + 1]?.at ?? total) - c.at >= 10);
  return { text: starts.map(c => `${fmt(c.at)} ${c.name}`).join('\n'), valid };
};
