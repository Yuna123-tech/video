import { AspectRatio, CardLayout, PresenterSettings, Scene, SceneCard, SubtitleMode, VideoStyle } from '../types';
import { buildTimeline, findCue, TimelineScene } from './subtitleUtils';
import { drawCover } from './thumbnailService';
import { audioEnvelope, drawPresenter, poseUrl, presenterBox, PresenterBox, showsPresenter } from './presenterService';
import { loadImage } from './imageUtils';

// One renderer for both the live preview and the exported video, so what you
// see while editing is exactly what gets recorded.

export interface RenderOptions {
  aspectRatio: string;
  subtitleMode: SubtitleMode;
  videoStyle: VideoStyle;
  presenter?: PresenterSettings;
  chapters?: string[];
  seriesLabel?: string;
}

export interface PreparedScene {
  entry: TimelineScene;
  visual: HTMLImageElement | HTMLVideoElement | null;
  isVideo: boolean;
  audio: AudioBuffer | null;
  backdrop: HTMLCanvasElement | null; // Blurred fill for photos whose ratio doesn't match the frame
  presenterImg: HTMLImageElement | null; // Presenter for this scene (pose-specific)
  envelope: Float32Array | null; // Narration loudness, drives the presenter's talking motion
}

export interface RenderProject {
  width: number;
  height: number;
  total: number;
  scenes: PreparedScene[];
  options: RenderOptions;
}

export const frameSize = (aspectRatio: string) => {
  if (aspectRatio === AspectRatio.Shorts) return { width: 720, height: 1280 };
  if (aspectRatio === AspectRatio.Square) return { width: 1080, height: 1080 };
  return { width: 1280, height: 720 };
};

// ---------- Asset loading (cached across preview rebuilds) ----------

const imageCache = new Map<string, Promise<HTMLImageElement>>();
const audioCache = new Map<string, Promise<AudioBuffer>>();
const videoCache = new Map<string, Promise<HTMLVideoElement | null>>();

const cachedImage = (url: string) => {
  if (!imageCache.has(url)) {
    const p = loadImage(url);
    p.catch(() => imageCache.delete(url));
    imageCache.set(url, p);
  }
  return imageCache.get(url)!;
};

const cachedAudio = (url: string, ctx: BaseAudioContext) => {
  if (!audioCache.has(url)) {
    const p = fetch(url).then(r => r.arrayBuffer()).then(buf => ctx.decodeAudioData(buf));
    p.catch(() => audioCache.delete(url));
    audioCache.set(url, p);
  }
  return audioCache.get(url)!;
};

const cachedVideo = (url: string) => {
  if (!videoCache.has(url)) {
    videoCache.set(url, new Promise(resolve => {
      const vid = document.createElement('video');
      vid.src = url;
      vid.muted = true;
      vid.playsInline = true;
      vid.loop = true;
      vid.onloadeddata = () => resolve(vid);
      vid.onerror = () => resolve(null);
    }));
  }
  return videoCache.get(url)!;
};

export const loadAudioBuffer = cachedAudio;

// A portrait photo in a 16:9 video (or vice versa) loses too much when cropped.
export const needsLetterbox = (visualAspect: number, frameAspect: number) =>
  Math.abs(Math.log(visualAspect / frameAspect)) > Math.log(1.35);

// Tiny, blurred, darkened copy of the image; scaled up it makes a soft background
const makeBackdrop = (img: HTMLImageElement, width: number, height: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = Math.max(8, Math.round(width / 12));
  c.height = Math.max(8, Math.round(height / 12));
  const bctx = c.getContext('2d')!;
  bctx.filter = 'blur(2px) brightness(0.6)';
  drawCover(bctx, img, 0, 0, c.width, c.height);
  return c;
};

export const prepareProject = async (
  scenes: Scene[],
  options: RenderOptions,
  audioCtx: BaseAudioContext,
  onProgress?: (fraction: number) => void
): Promise<RenderProject> => {
  const { width, height } = frameSize(options.aspectRatio);
  const timeline = buildTimeline(scenes, options.aspectRatio);
  const { presenter } = options;
  const isExplainer = options.videoStyle === 'explainer';

  const prepared = await Promise.all(timeline.map(async (entry, i) => {
    const scene = entry.scene;
    const [audio, visual, presenterImg] = await Promise.all([
      scene.audioUrl ? cachedAudio(scene.audioUrl, audioCtx).catch(() => null) : null,
      (async () => {
        if (scene.videoUrl && !isExplainer) {
          const vid = await cachedVideo(scene.videoUrl);
          if (vid) return vid;
        }
        return scene.imageUrl ? cachedImage(scene.imageUrl).catch(() => null) : null;
      })(),
      presenter?.asset && (isExplainer ? presenter.presence !== 'none' : showsPresenter(scene, presenter))
        ? cachedImage(poseUrl(presenter.asset, scene.pose)).catch(() => null)
        : null,
    ]);
    onProgress?.((i + 1) / timeline.length);
    const isVideo = visual instanceof HTMLVideoElement;
    const backdrop = !isExplainer && visual instanceof HTMLImageElement && needsLetterbox(visual.naturalWidth / visual.naturalHeight, width / height)
      ? makeBackdrop(visual, width, height)
      : null;
    return {
      entry,
      visual,
      isVideo,
      audio,
      backdrop,
      presenterImg,
      envelope: audio ? audioEnvelope(audio, 30) : null,
    } as PreparedScene;
  }));

  return {
    width,
    height,
    total: timeline.length ? timeline[timeline.length - 1].end : 0,
    scenes: prepared,
    options,
  };
};

export const sceneIndexAt = (project: RenderProject, t: number) => {
  const i = project.scenes.findIndex(s => t < s.entry.end);
  return i < 0 ? project.scenes.length - 1 : i;
};

// Keep the current scene's video element playing in step with the timeline
export const syncVideos = (project: RenderProject, t: number, playing: boolean) => {
  const idx = sceneIndexAt(project, t);
  project.scenes.forEach((s, i) => {
    if (!s.isVideo) return;
    const vid = s.visual as HTMLVideoElement;
    if (i === idx && playing) {
      if (vid.paused) {
        vid.currentTime = Math.max(0, t - s.entry.start) % Math.max(0.1, vid.duration || 1);
        vid.play().catch(() => {});
      }
    } else if (!vid.paused) {
      vid.pause();
    }
  });
};

// ---------- Small animation helpers ----------

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeOutCubic = (p: number) => 1 - Math.pow(1 - clamp01(p), 3);
const easeOutBack = (p: number) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = clamp01(p) - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
};
const appear = (local: number, start: number, dur: number) => clamp01((local - start) / dur);

const FONT = '"Noto Sans KR", sans-serif';
const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

// Word wrap that also breaks very long words, capped at maxLines (ellipsis on overflow)
const wrapLines = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = 3): string[] => {
  const lines: string[] = [];
  let current = '';
  const push = (line: string) => { if (line) lines.push(line); };
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      continue;
    }
    push(current);
    current = '';
    // A single word wider than the box: break it by characters
    let chunk = '';
    for (const ch of word) {
      if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
        push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    current = chunk;
  }
  push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/.{0,1}$/, '…');
    return kept;
  }
  return lines;
};

// Largest font (down to minSize) at which the text fits in the box
const fitFont = (ctx: CanvasRenderingContext2D, text: string, weight: number, maxW: number, maxH: number, startSize: number, minSize: number, maxLines = 3) => {
  let size = startSize;
  let lines: string[] = [];
  while (size >= minSize) {
    ctx.font = `${weight} ${size}px ${FONT}`;
    lines = wrapLines(ctx, text, maxW, maxLines);
    if (lines.length * size * 1.25 <= maxH && lines.every(l => ctx.measureText(l).width <= maxW)) break;
    size -= 2;
  }
  return { size, lines };
};

// ---------- Explainer style ----------

const THEME = {
  bg: '#F4F5F8',
  grid: 'rgba(30, 41, 59, 0.035)',
  card: '#FFFFFF',
  cardShadow: 'rgba(15, 23, 42, 0.12)',
  ink: '#1F2430',
  muted: '#8A90A0',
  accent: '#4F46E5',
  accentSoft: '#EEF0FF',
  paper: '#FFFCF4',
  paperEdge: '#E7D7A8',
  line: '#E8E1CC',
  red: '#E5484D',
  green: '#16A34A',
};

interface Rect { x: number; y: number; w: number; h: number }

const roundRect = (ctx: CanvasRenderingContext2D, r: Rect, radius: number) => {
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, radius);
};

const shadowCard = (ctx: CanvasRenderingContext2D, r: Rect, radius: number, fill = THEME.card, H = 720) => {
  ctx.save();
  ctx.shadowColor = THEME.cardShadow;
  ctx.shadowBlur = H * 0.04;
  ctx.shadowOffsetY = H * 0.01;
  roundRect(ctx, r, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
};

interface ExplainerLayout {
  isTall: boolean;
  presenterSide: 'left' | 'right' | null;
  presenter: { cx: number; footY: number; maxH: number; maxW: number };
  area: Rect; // Where the card goes
  subtitleY: number;
}

const explainerLayout = (W: number, H: number, side: 'left' | 'right' | null): ExplainerLayout => {
  const isTall = H > W * 1.2;
  const isSquare = !isTall && H > W * 0.8;
  if (isTall) {
    return {
      isTall,
      presenterSide: side,
      presenter: { cx: side === 'right' ? W * 0.72 : W * 0.3, footY: H * 0.85, maxH: H * 0.33, maxW: W * 0.5 },
      area: { x: W * 0.06, y: H * 0.13, w: W * 0.88, h: H * (side ? 0.38 : 0.6) },
      subtitleY: H * 0.915,
    };
  }
  const areaLeft = side === 'left' ? W * (isSquare ? 0.4 : 0.35) : W * 0.06;
  const areaRight = side === 'right' ? W * (isSquare ? 0.6 : 0.65) : W * 0.94;
  return {
    isTall,
    presenterSide: side,
    presenter: {
      cx: side === 'right' ? W * (isSquare ? 0.8 : 0.83) : W * (isSquare ? 0.2 : 0.17),
      footY: H * 0.86,
      maxH: H * (isSquare ? 0.52 : 0.62),
      maxW: W * (isSquare ? 0.34 : 0.27),
    },
    area: { x: areaLeft, y: H * 0.17, w: areaRight - areaLeft, h: H * 0.6 },
    subtitleY: H * 0.93,
  };
};

const drawExplainerBackground = (ctx: CanvasRenderingContext2D, W: number, H: number, t: number) => {
  ctx.fillStyle = THEME.bg;
  ctx.fillRect(0, 0, W, H);
  // Faint ruled lines, drifting very slowly so the frame never looks frozen
  const step = Math.round(H / 18);
  const drift = (t * 4) % step;
  ctx.strokeStyle = THEME.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let y = -step + drift; y < H; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
  }
  ctx.stroke();
  // Soft light from the top
  const g = ctx.createRadialGradient(W * 0.6, -H * 0.2, H * 0.1, W * 0.6, -H * 0.2, H * 1.3);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
};

// Series badge + chapter progress ("무엇이 ✓ › 왜 문제 › ...") in the top-left
const drawHeader = (ctx: CanvasRenderingContext2D, W: number, H: number, label: string | undefined, chapters: string[] | undefined, current: number | undefined) => {
  const base = Math.min(W, H);
  const fs = base * (H > W ? 0.026 : 0.03);
  const padX = fs * 0.75;
  const pillH = fs * 2;
  let x = W * 0.025;
  const y = H * 0.035;
  ctx.save();
  ctx.textBaseline = 'middle';

  if (label) {
    ctx.font = `800 ${fs}px ${FONT}`;
    const w = ctx.measureText(label).width + padX * 2;
    ctx.shadowColor = 'rgba(79,70,229,0.18)';
    ctx.shadowBlur = fs * 0.8;
    roundRect(ctx, { x, y, w, h: pillH }, pillH / 2);
    ctx.fillStyle = '#F1EEFF';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = THEME.accent;
    ctx.fillText(label, x + padX, y + pillH / 2);
    x += w + fs * 0.5;
  }

  if (chapters?.length) {
    ctx.font = `600 ${fs * 0.9}px ${FONT}`;
    const labels = chapters.map((c, i) => (current !== undefined && i < current ? `✓ ${c}` : c));
    const widths = labels.map(l => ctx.measureText(l).width + padX * 1.4);
    const total = widths.reduce((a, b) => a + b, 0) + fs * 0.4;
    if (x + total < W * 0.98) {
      ctx.shadowColor = 'rgba(15,23,42,0.08)';
      ctx.shadowBlur = fs * 0.8;
      roundRect(ctx, { x, y, w: total, h: pillH }, pillH / 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.shadowBlur = 0;
      let cx = x + fs * 0.2;
      labels.forEach((l, i) => {
        const isCurrent = i === current;
        if (isCurrent) {
          roundRect(ctx, { x: cx, y: y + pillH * 0.14, w: widths[i], h: pillH * 0.72 }, pillH * 0.36);
          ctx.fillStyle = '#E3E7FF';
          ctx.fill();
        }
        ctx.font = `${isCurrent ? 800 : 600} ${fs * 0.9}px ${FONT}`;
        ctx.fillStyle = isCurrent ? '#3730A3' : current !== undefined && i < current ? '#6B7280' : '#9CA3AF';
        ctx.fillText(l, cx + padX * 0.7, y + pillH / 2);
        cx += widths[i];
      });
    }
  }
  ctx.restore();
};

const parseStat = (stat: string) => {
  const m = stat.match(/^([^\d-]*)(-?[\d,]*\.?\d+)(.*)$/);
  if (!m) return null;
  const raw = m[2];
  const value = parseFloat(raw.replace(/,/g, ''));
  if (!isFinite(value)) return null;
  const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
  return { prefix: m[1], value, suffix: m[3], decimals, commas: raw.includes(',') };
};

const formatStat = (p: NonNullable<ReturnType<typeof parseStat>>, v: number) => {
  const num = v.toFixed(p.decimals);
  const withCommas = p.commas ? Number(num).toLocaleString('en-US', { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals }) : num;
  return `${p.prefix}${withCommas}${p.suffix}`;
};

// When the scene has no card (older projects, failed analysis), derive a simple one
const cardFor = (scene: Scene, visual: PreparedScene['visual']): SceneCard => {
  if (scene.card) return scene.card;
  if (visual) return { layout: 'image' };
  const firstSentence = (scene.text || '').split(/(?<=[.!?。])\s/)[0] || '';
  return { layout: 'quote', headline: firstSentence.slice(0, 40) };
};

interface CardTiming {
  local: number;
  speechStart: number;
  speechDur: number;
}

const drawIcon = (ctx: CanvasRenderingContext2D, icon: string, cx: number, cy: number, size: number, p: number, t: number) => {
  if (p <= 0) return;
  ctx.save();
  const s = easeOutBack(p);
  ctx.translate(cx, cy + Math.sin(t * 2.2) * size * 0.03);
  ctx.scale(s, s);
  ctx.globalAlpha *= clamp01(p * 2);
  ctx.font = `${size}px ${EMOJI_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(icon, 0, 0);
  ctx.restore();
};

// Image inside a white rounded frame (illustrations and photos)
const drawFramedImage = (ctx: CanvasRenderingContext2D, img: HTMLImageElement | HTMLVideoElement, box: Rect, scene: Scene, p: number, local: number, sceneLen: number, isPhoto: boolean, H: number) => {
  const iw = (img as HTMLImageElement).naturalWidth || (img as HTMLVideoElement).videoWidth;
  const ih = (img as HTMLImageElement).naturalHeight || (img as HTMLVideoElement).videoHeight;
  if (!iw || !ih) return;
  const aspect = iw / ih;
  let w = box.w;
  let h = w / aspect;
  if (h > box.h) { h = box.h; w = h * aspect; }
  const x = box.x + (box.w - w) / 2;
  const y = box.y + (box.h - h) / 2;
  const border = Math.max(6, H * 0.012);
  ctx.save();
  const s = 0.9 + 0.1 * easeOutBack(p);
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((isPhoto ? -0.025 : 0) * easeOutCubic(p));
  ctx.scale(s, s);
  ctx.globalAlpha *= clamp01(p * 1.6);
  shadowCard(ctx, { x: -w / 2 - border, y: -h / 2 - border, w: w + border * 2, h: h + border * 2 }, H * 0.02, '#FFFFFF', H);
  ctx.beginPath();
  ctx.roundRect(-w / 2, -h / 2, w, h, H * 0.012);
  ctx.clip();
  // Slow zoom inside the frame so the picture doesn't sit still
  const zoom = 1 + 0.06 * clamp01(local / Math.max(1, sceneLen));
  drawCover(ctx, img as any, -w / 2, -h / 2, w, h, scene.focusX ?? 0.5, scene.focusY ?? 0.5, zoom);
  ctx.restore();
};

const drawCard = (
  ctx: CanvasRenderingContext2D,
  prep: PreparedScene,
  area: Rect,
  W: number,
  H: number,
  time: CardTiming,
  t: number,
  pointTowardX: number | null,
  enterDelay = 0.05 // Later when an outgoing card is still fading out
) => {
  const scene = prep.entry.scene;
  const sceneLen = prep.entry.end - prep.entry.start;
  const card = cardFor(scene, prep.visual);
  const { local, speechStart, speechDur } = time;
  const base = Math.min(W, H);
  const inP = appear(local, enterDelay, 0.45);
  const enter = easeOutBack(inP);
  const layout: CardLayout = card.layout;

  ctx.save();
  ctx.globalAlpha *= clamp01(inP * 2);
  ctx.translate(0, (1 - enter) * H * 0.04);

  // Source line under the card area
  const sourceH = card.source ? base * 0.05 : 0;
  const body: Rect = { ...area, h: area.h - sourceH };

  if (layout === 'compare' && card.items?.length) {
    const items = card.items.slice(0, 3);
    let top = body.y;
    if (card.headline) {
      const { size, lines } = fitFont(ctx, card.headline, 800, body.w, body.h * 0.18, base * 0.06, base * 0.032, 1);
      ctx.font = `800 ${size}px ${FONT}`;
      ctx.fillStyle = THEME.ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(lines[0] || '', body.x + body.w / 2, top);
      top += size * 1.6;
    }
    const gap = body.w * 0.05;
    const cw = Math.min((body.w - gap * (items.length - 1)) / items.length, body.h * 0.85);
    const ch = Math.min(body.y + body.h - top, cw * 1.25);
    const startX = body.x + (body.w - (cw * items.length + gap * (items.length - 1))) / 2;
    items.forEach((label, i) => {
      const at = Math.max(0.15, speechStart + (speechDur * 0.55 * i) / items.length);
      const p = appear(local, at, 0.45);
      if (p <= 0) return;
      const x = startX + i * (cw + gap);
      ctx.save();
      const s = 0.85 + 0.15 * easeOutBack(p);
      ctx.translate(x + cw / 2, top + ch / 2);
      ctx.scale(s, s);
      ctx.globalAlpha *= clamp01(p * 2);
      const r: Rect = { x: -cw / 2, y: -ch / 2, w: cw, h: ch };
      shadowCard(ctx, r, base * 0.012, THEME.paper, H);
      ctx.strokeStyle = THEME.paperEdge;
      ctx.lineWidth = Math.max(2, base * 0.005);
      roundRect(ctx, { x: r.x + base * 0.008, y: r.y + base * 0.008, w: r.w - base * 0.016, h: r.h - base * 0.016 }, base * 0.008);
      ctx.stroke();
      const { size, lines } = fitFont(ctx, label, 900, cw * 0.8, ch * 0.22, base * 0.07, base * 0.03, 1);
      ctx.font = `900 ${size}px ${FONT}`;
      ctx.fillStyle = THEME.ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lines[0] || '', 0, r.y + ch * 0.2);
      ctx.strokeStyle = THEME.line;
      ctx.lineWidth = Math.max(3, base * 0.008);
      ctx.lineCap = 'round';
      for (let k = 0; k < 3; k++) {
        const ly = r.y + ch * (0.38 + k * 0.1);
        ctx.beginPath();
        ctx.moveTo(-cw * 0.32, ly);
        ctx.lineTo(cw * 0.32, ly);
        ctx.stroke();
      }
      // Stamp mark, drawn on like a pen stroke
      const mark = card.marks?.[i] || '';
      const mp = appear(local, at + 0.45, 0.4);
      if (mp > 0) {
        const mx = cw * 0.22;
        const my = r.y + ch * 0.78;
        const mr = cw * 0.11;
        ctx.strokeStyle = mark === 'o' ? THEME.red : mark === 'x' ? THEME.red : 'rgba(229,72,77,0.55)';
        ctx.lineWidth = Math.max(3, base * 0.007);
        ctx.beginPath();
        if (mark === 'x') {
          const e = easeOutCubic(mp);
          ctx.moveTo(mx - mr, my - mr);
          ctx.lineTo(mx - mr + 2 * mr * Math.min(1, e * 2), my - mr + 2 * mr * Math.min(1, e * 2));
          if (e > 0.5) {
            const e2 = (e - 0.5) * 2;
            ctx.moveTo(mx + mr, my - mr);
            ctx.lineTo(mx + mr - 2 * mr * e2, my - mr + 2 * mr * e2);
          }
        } else {
          ctx.arc(mx, my, mr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * easeOutCubic(mp));
        }
        ctx.stroke();
      }
      ctx.restore();
    });
  } else if (layout === 'list' && card.items?.length) {
    const r: Rect = { x: body.x, y: body.y, w: body.w, h: body.h };
    shadowCard(ctx, r, base * 0.025, THEME.card, H);
    const pad = base * 0.045;
    let y = r.y + pad;
    if (card.headline) {
      const { size, lines } = fitFont(ctx, card.headline, 900, r.w - pad * 2, r.h * 0.2, base * 0.06, base * 0.032, 1);
      ctx.font = `900 ${size}px ${FONT}`;
      ctx.fillStyle = THEME.ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(lines[0] || '', r.x + pad, y);
      y += size * 1.55;
    }
    const items = card.items.slice(0, 4);
    const rowH = Math.min((r.y + r.h - pad - y) / items.length, base * 0.11);
    items.forEach((item, i) => {
      // Points land roughly when the narration reaches them
      const at = Math.max(0.2, speechStart + (speechDur * (i + 0.3)) / (items.length + 0.6));
      const p = appear(local, at, 0.4);
      if (p <= 0) return;
      const e = easeOutCubic(p);
      const cy = y + rowH * i + rowH / 2;
      ctx.save();
      ctx.globalAlpha *= e;
      ctx.translate((1 - e) * base * 0.05, 0);
      const dot = rowH * 0.32;
      ctx.beginPath();
      ctx.arc(r.x + pad + dot, cy, dot, 0, Math.PI * 2);
      ctx.fillStyle = THEME.accent;
      ctx.fill();
      ctx.font = `800 ${dot * 1.1}px ${FONT}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), r.x + pad + dot, cy + dot * 0.05);
      const textX = r.x + pad + dot * 2 + base * 0.025;
      const { size, lines } = fitFont(ctx, item, 700, r.x + r.w - pad - textX, rowH * 0.8, rowH * 0.45, base * 0.026, 1);
      ctx.font = `700 ${size}px ${FONT}`;
      ctx.fillStyle = THEME.ink;
      ctx.textAlign = 'left';
      ctx.fillText(lines[0] || '', textX, cy);
      ctx.restore();
    });
  } else if (layout === 'stat' && card.stat) {
    const r: Rect = { x: body.x + body.w * 0.06, y: body.y + body.h * 0.08, w: body.w * 0.88, h: body.h * 0.84 };
    shadowCard(ctx, r, base * 0.025, THEME.card, H);
    const parsed = parseStat(card.stat);
    const cp = easeOutCubic(appear(local, 0.25, 0.9));
    const text = parsed ? formatStat(parsed, parsed.value * cp) : card.stat;
    const { size } = fitFont(ctx, parsed ? formatStat(parsed, parsed.value) : card.stat, 900, r.w * 0.8, r.h * 0.45, base * 0.2, base * 0.06, 1);
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.fillStyle = THEME.accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, r.x + r.w / 2, r.y + r.h * 0.45);
    if (card.statLabel) {
      const lp = appear(local, 0.8, 0.4);
      ctx.save();
      ctx.globalAlpha *= lp;
      const lf = fitFont(ctx, card.statLabel, 700, r.w * 0.85, r.h * 0.18, base * 0.05, base * 0.028, 1);
      ctx.font = `700 ${lf.size}px ${FONT}`;
      ctx.fillStyle = THEME.ink;
      ctx.fillText(lf.lines[0] || '', r.x + r.w / 2, r.y + r.h * 0.77);
      ctx.restore();
    }
    if (card.icon) drawIcon(ctx, card.icon, r.x + r.w * 0.86, r.y + r.h * 0.16, base * 0.08, appear(local, 0.5, 0.4), t);
  } else if (layout === 'quote') {
    const text = card.headline || '';
    const r: Rect = { x: body.x + body.w * 0.04, y: body.y + body.h * 0.12, w: body.w * 0.92, h: body.h * 0.7 };
    shadowCard(ctx, r, base * 0.04, THEME.card, H);
    // Speech-bubble tail toward the presenter
    if (pointTowardX !== null) {
      const towardLeft = pointTowardX < r.x;
      const tx = towardLeft ? r.x : r.x + r.w;
      ctx.beginPath();
      ctx.moveTo(tx, r.y + r.h * 0.55);
      ctx.lineTo(tx + (towardLeft ? -1 : 1) * base * 0.05, r.y + r.h * 0.72);
      ctx.lineTo(tx, r.y + r.h * 0.75);
      ctx.fillStyle = THEME.card;
      ctx.fill();
    }
    ctx.font = `900 ${base * 0.12}px Georgia, serif`;
    ctx.fillStyle = THEME.accentSoft;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('“', r.x + base * 0.03, r.y + base * 0.005);
    // Typewriter reveal paced to the start of the narration
    const shown = Math.ceil(text.length * clamp01((local - 0.25) / Math.max(0.8, Math.min(2.2, speechDur * 0.5))));
    const { size, lines } = fitFont(ctx, text, 800, r.w * 0.82, r.h * 0.7, base * 0.065, base * 0.03, 3);
    ctx.font = `800 ${size}px ${FONT}`;
    ctx.fillStyle = THEME.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let remaining = shown;
    const lineH = size * 1.3;
    const startY = r.y + r.h / 2 - ((lines.length - 1) * lineH) / 2;
    lines.forEach((line, i) => {
      const part = line.slice(0, Math.max(0, remaining));
      remaining -= line.length;
      ctx.fillText(part, r.x + r.w / 2, startY + i * lineH);
    });
  } else if (layout === 'image' && prep.visual) {
    const capH = card.headline ? base * 0.08 : 0;
    drawFramedImage(ctx, prep.visual, { x: body.x, y: body.y, w: body.w, h: body.h - capH }, scene, inP, local, sceneLen, scene.photoIndex !== undefined, H);
    if (card.headline) {
      const p = appear(local, 0.45, 0.4);
      ctx.save();
      ctx.globalAlpha *= p;
      const { size, lines } = fitFont(ctx, card.headline, 800, body.w, capH * 0.8, base * 0.045, base * 0.026, 1);
      ctx.font = `800 ${size}px ${FONT}`;
      ctx.fillStyle = THEME.ink;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lines[0] || '', body.x + body.w / 2, body.y + body.h - capH * 0.4);
      ctx.restore();
    }
  } else {
    // title (and fallback): headline + icon or illustration on a white card
    const r: Rect = { x: body.x + body.w * 0.04, y: body.y + body.h * 0.06, w: body.w * 0.92, h: body.h * 0.88 };
    shadowCard(ctx, r, base * 0.025, THEME.card, H);
    const pad = base * 0.045;
    let headlineBottom = r.y + pad;
    if (card.headline) {
      const { size, lines } = fitFont(ctx, card.headline, 900, r.w - pad * 2, r.h * 0.34, base * 0.075, base * 0.034, 2);
      ctx.font = `900 ${size}px ${FONT}`;
      ctx.fillStyle = THEME.ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      lines.forEach((l, i) => ctx.fillText(l, r.x + pad, r.y + pad + i * size * 1.2));
      headlineBottom = r.y + pad + lines.length * size * 1.2;
    }
    const visualBox: Rect = { x: r.x + pad, y: headlineBottom + pad * 0.5, w: r.w - pad * 2, h: r.y + r.h - pad - (headlineBottom + pad * 0.5) };
    const vp = appear(local, 0.35, 0.5);
    if (prep.visual && vp > 0) {
      // Illustrations are drawn on white, so they sit directly on the card
      const img = prep.visual;
      const iw = (img as HTMLImageElement).naturalWidth || (img as HTMLVideoElement).videoWidth;
      const ih = (img as HTMLImageElement).naturalHeight || (img as HTMLVideoElement).videoHeight;
      if (iw && ih) {
        const sc = Math.min(visualBox.w / iw, visualBox.h / ih);
        const w = iw * sc;
        const h = ih * sc;
        ctx.save();
        const s = 0.85 + 0.15 * easeOutBack(vp);
        ctx.translate(visualBox.x + visualBox.w / 2, visualBox.y + visualBox.h / 2 + Math.sin(t * 2) * base * 0.004);
        ctx.scale(s, s);
        ctx.globalAlpha *= clamp01(vp * 2);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
        ctx.restore();
      }
    } else if (card.icon) {
      drawIcon(ctx, card.icon, card.headline ? visualBox.x + Math.min(visualBox.h, visualBox.w) * 0.45 : visualBox.x + visualBox.w / 2,
        visualBox.y + visualBox.h / 2, Math.min(visualBox.h * 0.75, base * 0.18), vp, t);
    }
  }

  if (card.source) {
    const p = appear(local, 0.6, 0.4);
    ctx.save();
    ctx.globalAlpha *= p;
    ctx.font = `500 ${base * 0.024}px ${FONT}`;
    ctx.fillStyle = THEME.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(card.source, area.x + area.w / 2, area.y + area.h - sourceH * 0.35);
    ctx.restore();
  }
  ctx.restore();
};

// Standing presenter: breathes, bounces with the voice, "pops" on pose changes, leans toward new cards
const drawStandingPresenter = (
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  prevImg: HTMLImageElement | null,
  layout: ExplainerLayout,
  framing: 'full' | 'waist',
  amp: number,
  t: number,
  local: number,
  isFirstScene: boolean,
  isCutout: boolean
) => {
  const { cx, footY, maxH, maxW } = layout.presenter;
  const H = ctx.canvas.height;
  const aspect = img.naturalWidth / img.naturalHeight;
  let h = framing === 'full' ? maxH : maxH * 0.95;
  let w = h * aspect;
  if (w > maxW) { w = maxW; h = w / aspect; }
  const bottom = framing === 'full' ? footY : H;

  // Floor shadow under full-body characters
  if (framing === 'full' && isCutout) {
    ctx.save();
    ctx.fillStyle = 'rgba(15,23,42,0.10)';
    ctx.beginPath();
    ctx.ellipse(cx, bottom - h * 0.01, w * 0.36, H * 0.014, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const entrance = isFirstScene ? easeOutBack(appear(local, 0, 0.5)) : 1;
  const popP = clamp01(local / 0.32);
  const pop = isFirstScene || !prevImg || prevImg === img ? 0 : Math.sin(Math.PI * popP);
  const breathe = Math.sin(t * 2.4) * 0.007;
  const talk = amp * (0.6 + 0.4 * Math.abs(Math.sin(t * 9)));
  const scaleY = 1 + breathe + talk * 0.018 - pop * 0.07;
  const scaleX = 1 - breathe * 0.4 + pop * 0.05;
  const hop = talk * H * 0.008 + pop * H * 0.012;
  // Lean toward the card side while it appears
  const towardCard = layout.presenterSide === 'left' ? 1 : -1;
  const lean = towardCard * 0.03 * Math.sin(Math.PI * clamp01(local / 0.7)) + Math.sin(t * 1.1) * 0.008;

  const drawOne = (image: HTMLImageElement, alpha: number) => {
    ctx.save();
    ctx.globalAlpha *= alpha * clamp01(entrance * 1.5);
    ctx.translate(cx, bottom + (1 - entrance) * h * 0.3 - hop);
    ctx.rotate(lean);
    ctx.scale(scaleX * (0.9 + 0.1 * entrance), scaleY * (0.9 + 0.1 * entrance));
    if (isCutout) {
      ctx.drawImage(image, -w / 2, -h, w, h);
    } else {
      ctx.shadowColor = 'rgba(0,0,0,0.25)';
      ctx.shadowBlur = h * 0.05;
      ctx.beginPath();
      ctx.roundRect(-w / 2, -h, w, h, w * 0.08);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.clip();
      const b = Math.max(3, w * 0.025);
      ctx.drawImage(image, -w / 2 + b, -h + b, w - b * 2, h - b * 2);
    }
    ctx.restore();
  };

  // Quick crossfade from the previous pose: old pose stays solid underneath so the character never looks see-through
  const fade = clamp01(local / 0.12);
  if (prevImg && prevImg !== img && fade < 1) drawOne(prevImg, 1);
  drawOne(img, prevImg && prevImg !== img ? fade : 1);
};

// ---------- Cinematic style ----------

const TRANSITION_SECONDS = 0.5;
const KEN_BURNS_ZOOM = 0.08;

// Cover-fit with a slow zoom/pan ("Ken Burns") toward the subject so still images feel alive
const drawVisual = (ctx: CanvasRenderingContext2D, prepared: PreparedScene, progress: number, width: number, height: number) => {
  const el = prepared.visual;
  if (!el) return;
  const scene = prepared.entry.scene;

  if (prepared.isVideo) {
    drawCover(ctx, el, 0, 0, width, height);
    return;
  }

  const p = clamp01(progress);
  const eased = p * p * (3 - 2 * p);
  const zoomIn = prepared.entry.index % 2 === 0;
  const kb = KEN_BURNS_ZOOM * (zoomIn ? eased : 1 - eased);

  if (prepared.backdrop) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(prepared.backdrop, 0, 0, width, height);
    const img = el as HTMLImageElement;
    const scale = Math.min(width / img.naturalWidth, height / img.naturalHeight) * (1 + kb * 0.5);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 40;
    ctx.drawImage(img, (width - dw) / 2, (height - dh) / 2, dw, dh);
    ctx.restore();
    return;
  }

  const fx = scene.focusX ?? 0.5;
  const fy = scene.focusY ?? 0.5;
  const drift = prepared.entry.index % 4 < 2 ? 1 : -1;
  const focusX = fx + (scene.focusX === undefined ? drift * (eased - 0.5) * 0.06 : 0);
  const focusY = fy + (scene.focusY === undefined ? (eased - 0.5) * 0.04 : 0);
  drawCover(ctx, el, 0, 0, width, height, focusX, focusY, 1 + kb);
};

// ---------- Subtitles ----------

const drawSubtitle = (
  ctx: CanvasRenderingContext2D,
  ko: string,
  en: string,
  subtitleMode: SubtitleMode,
  width: number,
  height: number,
  opts: { centerY?: number; avoid?: PresenterBox | null; style: VideoStyle }
) => {
  const showKo = (subtitleMode === 'dual' || subtitleMode === 'ko') && !!ko;
  const showEn = (subtitleMode === 'dual' || subtitleMode === 'en') && !!(en || (!showKo && ko));
  if (!showKo && !showEn) return;
  const enLine = en || ko;

  const isTall = height > width * 1.2;
  const fontKo = isTall ? height * 0.03 : height * (opts.style === 'explainer' ? 0.04 : 0.045);
  const fontEn = fontKo * 0.72;
  const fontKoCss = `700 ${fontKo}px "Noto Sans KR", sans-serif`;
  const fontEnCss = `600 ${showKo ? fontEn : fontKo}px "Noto Sans KR", sans-serif`;

  ctx.save();
  ctx.font = fontKoCss;
  const wKo = showKo ? ctx.measureText(ko).width : 0;
  ctx.font = fontEnCss;
  const wEn = showEn ? ctx.measureText(enLine).width : 0;

  const padX = fontKo * 0.75;
  const padY = fontKo * 0.32;
  const gap = fontKo * 0.2;
  const hKo = showKo ? fontKo * 1.2 : 0;
  const hEn = showEn ? (showKo ? fontEn : fontKo) * 1.2 : 0;
  const rectH = hKo + hEn + (showKo && showEn ? gap : 0) + padY * 2;
  let areaLeft = width * 0.03;
  let areaRight = width * 0.97;
  let centerY = opts.centerY ?? height * (1 - (isTall ? 0.22 : 0.12));
  const avoid = opts.avoid;
  if (avoid) {
    if (isTall) {
      centerY = Math.min(centerY, avoid.y - rectH / 2 - height * 0.015);
    } else if (avoid.x < width / 2) {
      areaLeft = avoid.x + avoid.w + width * 0.01;
    } else {
      areaRight = avoid.x - width * 0.01;
    }
  }
  const rectW = Math.min(areaRight - areaLeft, Math.max(wKo, wEn) + padX * 2);
  const cx = (areaLeft + areaRight) / 2;
  const top = centerY - rectH / 2;

  ctx.fillStyle = opts.style === 'explainer' ? 'rgba(32, 34, 40, 0.92)' : 'rgba(0, 0, 0, 0.78)';
  ctx.beginPath();
  ctx.roundRect(cx - rectW / 2, top, rectW, rectH, opts.style === 'explainer' ? fontKo * 0.3 : 14);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const maxTextW = rectW - padX * 2;
  let y = top + padY;
  if (showKo) {
    ctx.font = fontKoCss;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(ko, cx, y + hKo / 2, maxTextW);
    y += hKo + gap;
  }
  if (showEn) {
    ctx.font = fontEnCss;
    ctx.fillStyle = '#FDE047';
    ctx.fillText(enLine, cx, y + hEn / 2, maxTextW);
  }
  ctx.restore();
};

// ---------- Frame ----------

export const drawFrame = (ctx: CanvasRenderingContext2D, project: RenderProject, time: number) => {
  const { width: W, height: H, options } = project;
  if (!project.scenes.length) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    return;
  }
  const t = Math.max(0, Math.min(time, Math.max(0, project.total - 0.001)));
  const idx = sceneIndexAt(project, t);
  const current = project.scenes[idx];
  const prev = project.scenes[idx - 1];
  const local = t - current.entry.start;
  const sceneLen = current.entry.end - current.entry.start;
  const scene = current.entry.scene;
  const env = current.envelope;
  const amp = env ? env[Math.min(env.length - 1, Math.floor(local * 30))] || 0 : 0;
  const presenter = options.presenter;
  const subtitleCue = options.subtitleMode !== 'none' ? findCue(current.entry.cues, local) : undefined;

  ctx.save();
  if (options.videoStyle === 'explainer') {
    drawExplainerBackground(ctx, W, H, t);
    const asset = presenter?.asset;
    const hasPresenter = !!(asset && current.presenterImg && presenter?.presence !== 'none');
    const layout = explainerLayout(W, H, hasPresenter ? presenter!.position : null);
    drawHeader(ctx, W, H, options.seriesLabel, options.chapters, scene.chapter);

    const speechStart = scene.speechOffset ?? 0;
    const speechDur = scene.speechDuration ?? Math.max(0.5, sceneLen - speechStart);
    const pointTowardX = hasPresenter ? layout.presenter.cx : null;

    // Outgoing card slides away first, then the new one pops in
    const OUT = 0.2;
    if (prev && local < OUT) {
      const p = local / OUT;
      ctx.save();
      ctx.globalAlpha = 1 - p;
      ctx.translate((layout.presenterSide === 'right' ? 1 : -1) * W * 0.03 * p, 0);
      const prevLen = prev.entry.end - prev.entry.start;
      drawCard(ctx, prev, layout.area, W, H, { local: prevLen, speechStart: 0, speechDur: prevLen }, t, pointTowardX);
      ctx.restore();
    }
    drawCard(ctx, current, layout.area, W, H, { local, speechStart, speechDur }, t, pointTowardX, prev ? OUT : 0.05);

    if (hasPresenter) {
      drawStandingPresenter(ctx, current.presenterImg!, prev?.presenterImg || null, layout, asset!.framing || 'waist',
        amp, t, local, idx === 0, asset!.isCutout);
    }
    if (subtitleCue) {
      const waistAvoid = hasPresenter && (asset!.framing || 'waist') === 'waist' && !layout.isTall
        ? { x: layout.presenter.cx - layout.presenter.maxW / 2, y: H * 0.4, w: layout.presenter.maxW, h: H * 0.6 }
        : null;
      drawSubtitle(ctx, subtitleCue.ko, subtitleCue.en, options.subtitleMode, W, H, { centerY: layout.subtitleY, avoid: waistAvoid, style: 'explainer' });
    }
  } else {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    if (prev && local < TRANSITION_SECONDS) {
      const prevLen = prev.entry.end - prev.entry.start;
      drawVisual(ctx, prev, (prevLen + local) / prevLen, W, H);
      ctx.globalAlpha = local / TRANSITION_SECONDS;
    }
    drawVisual(ctx, current, local / sceneLen, W, H);
    ctx.globalAlpha = 1;

    let box: PresenterBox | null = null;
    if (current.presenterImg && presenter) {
      const img = current.presenterImg;
      box = presenterBox(W, H, img.naturalWidth / img.naturalHeight, presenter.position, !!presenter.asset?.isCutout);
      const enter = prev?.presenterImg ? 1 : Math.min(1, local / 0.4);
      drawPresenter(ctx, img, !!presenter.asset?.isCutout, box, amp, t, enter);
    }
    if (subtitleCue) drawSubtitle(ctx, subtitleCue.ko, subtitleCue.en, options.subtitleMode, W, H, { avoid: box, style: 'cinematic' });
  }
  ctx.restore();
};
