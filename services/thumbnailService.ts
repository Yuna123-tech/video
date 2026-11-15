import { AspectRatio, ThumbnailDesign } from '../types';
import { loadImage } from './imageUtils';

const THUMB_FONT = '"Black Han Sans", "Noto Sans KR", sans-serif';

export const thumbnailSize = (aspectRatio: string) => {
  if (aspectRatio === AspectRatio.Shorts) return { width: 1080, height: 1920 };
  if (aspectRatio === AspectRatio.Square) return { width: 1080, height: 1080 };
  return { width: 1280, height: 720 }; // YouTube recommended thumbnail size
};

const ensureFonts = async () => {
  if (!document.fonts) return;
  await Promise.all([
    document.fonts.load(`100px "Black Han Sans"`),
    document.fonts.load(`900 100px "Noto Sans KR"`),
  ]).catch(() => {});
  await document.fonts.ready;
};

// Cover-fit, keeping the given focus point (0..1) as close to center as possible
export const drawCover = (
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource & { naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number },
  x: number, y: number, w: number, h: number,
  focusX = 0.5, focusY = 0.5, zoom = 1
) => {
  const iw = img.naturalWidth || img.videoWidth || 0;
  const ih = img.naturalHeight || img.videoHeight || 0;
  if (!iw || !ih) return;
  const scale = Math.max(w / iw, h / ih) * zoom;
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = Math.min(0, Math.max(w - dw, w / 2 - focusX * dw));
  const dy = Math.min(0, Math.max(h - dh, h / 2 - focusY * dh));
  ctx.drawImage(img, x + dx, y + dy, dw, dh);
};

// Split into lines: explicit '\n' first, then wrap words that overflow
const layoutLines = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] =>
  text
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .flatMap(line => {
      const words = line.split(' ');
      const lines: string[] = [];
      let current = '';
      words.forEach(word => {
        const candidate = current ? `${current} ${word}` : word;
        if (current && ctx.measureText(candidate).width > maxWidth) {
          lines.push(current);
          current = word;
        } else {
          current = candidate;
        }
      });
      if (current) lines.push(current);
      return lines;
    });

// Largest font size where every line fits the box
const fitText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxHeight: number, startSize: number) => {
  let size = startSize;
  let lines: string[] = [];
  while (size > 24) {
    ctx.font = `${size}px ${THUMB_FONT}`;
    lines = layoutLines(ctx, text, maxWidth);
    const widest = Math.max(...lines.map(l => ctx.measureText(l).width), 0);
    if (widest <= maxWidth && lines.length * size * 1.15 <= maxHeight) break;
    size -= 4;
  }
  return { size, lines };
};

export const composeThumbnail = async (
  design: ThumbnailDesign,
  aspectRatio: string,
  focus?: { x: number; y: number }
): Promise<string> => {
  await ensureFonts();
  const { width, height } = thumbnailSize(aspectRatio);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not available');

  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, width, height);
  if (design.baseUrl) {
    const img = await loadImage(design.baseUrl);
    drawCover(ctx, img, 0, 0, width, height, focus?.x, focus?.y);
  }

  // *word* marks the highlighted word; only the 'highlight' layout boxes it, the others just drop the marks
  const rawText = design.text.trim();
  const text = rawText.replace(/\*/g, '');
  if (!text) return canvas.toDataURL('image/jpeg', 0.92);

  const isTall = height > width;
  const pad = width * 0.05;
  ctx.lineJoin = 'round';
  ctx.textBaseline = 'top';

  if (design.layout === 'highlight') {
    drawHighlightLayout(ctx, rawText, width, height, design.highlightColor);
  } else if (design.layout === 'bold') {
    // Dark gradient from the bottom, huge outlined text bottom-left
    const g = ctx.createLinearGradient(0, height * 0.35, 0, height);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.85)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);

    const { size, lines } = fitText(ctx, text, width - pad * 2, height * (isTall ? 0.38 : 0.55), height * (isTall ? 0.09 : 0.2));
    const lineH = size * 1.12;
    let y = height - pad * (isTall ? 3 : 1) - lines.length * lineH;
    ctx.textAlign = 'left';
    lines.forEach((line, i) => {
      ctx.font = `${size}px ${THUMB_FONT}`;
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.shadowBlur = size * 0.25;
      ctx.lineWidth = size * 0.16;
      ctx.strokeStyle = '#000';
      ctx.strokeText(line, pad, y);
      ctx.shadowBlur = 0;
      ctx.fillStyle = i === lines.length - 1 && lines.length > 1 ? design.highlightColor : '#FFFFFF';
      ctx.fillText(line, pad, y);
      y += lineH;
    });
  } else if (design.layout === 'box') {
    // Each line on its own solid bar, top-left — the classic Korean YouTube look
    const { size, lines } = fitText(ctx, text, width - pad * 3, height * (isTall ? 0.35 : 0.6), height * (isTall ? 0.08 : 0.15));
    const barPadX = size * 0.3;
    const barPadY = size * 0.14;
    let y = pad * (isTall ? 3 : 1);
    ctx.textAlign = 'left';
    lines.forEach((line, i) => {
      ctx.font = `${size}px ${THUMB_FONT}`;
      const w = ctx.measureText(line).width;
      const highlighted = i % 2 === 0;
      ctx.shadowColor = 'rgba(0,0,0,0.45)';
      ctx.shadowBlur = size * 0.2;
      ctx.fillStyle = highlighted ? design.highlightColor : '#111111';
      ctx.fillRect(pad, y, w + barPadX * 2, size + barPadY * 2);
      ctx.shadowBlur = 0;
      ctx.fillStyle = highlighted ? '#111111' : '#FFFFFF';
      ctx.fillText(line, pad + barPadX, y + barPadY + size * 0.04);
      y += size + barPadY * 2 + size * 0.12;
    });
  } else {
    // Clean: vignette + centered white text with soft shadow
    const g = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * 0.2, width / 2, height / 2, Math.max(width, height) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0.15)');
    g.addColorStop(1, 'rgba(0,0,0,0.7)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width, height);

    const { size, lines } = fitText(ctx, text, width - pad * 2, height * 0.45, height * (isTall ? 0.08 : 0.16));
    const lineH = size * 1.15;
    let y = (height - lines.length * lineH) / 2;
    ctx.textAlign = 'center';
    lines.forEach((line, i) => {
      ctx.font = `${size}px ${THUMB_FONT}`;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = size * 0.35;
      ctx.fillStyle = i === 0 && lines.length > 1 ? design.highlightColor : '#FFFFFF';
      ctx.fillText(line, width / 2, y);
      y += lineH;
    });
    ctx.shadowBlur = 0;
  }

  return canvas.toDataURL('image/jpeg', 0.92);
};

const parseSegments = (line: string) =>
  line.split(/(\*[^*]+\*)/).filter(Boolean).map(part =>
    part.length > 2 && part.startsWith('*') && part.endsWith('*')
      ? { text: part.slice(1, -1), em: true }
      : { text: part.replace(/\*/g, ''), em: false });

// Big white lines top-left / bottom-left with one word on a colored box (classic Korean YouTube thumbnail)
const drawHighlightLayout = (ctx: CanvasRenderingContext2D, rawText: string, width: number, height: number, color: string) => {
  const isTall = height > width;
  const pad = width * 0.045;
  const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);

  // Darken top and bottom so white text always reads
  const top = ctx.createLinearGradient(0, 0, 0, height * 0.45);
  top.addColorStop(0, 'rgba(0,0,0,0.75)');
  top.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, width, height * 0.45);
  const bottom = ctx.createLinearGradient(0, height * 0.55, 0, height);
  bottom.addColorStop(0, 'rgba(0,0,0,0)');
  bottom.addColorStop(1, 'rgba(0,0,0,0.8)');
  ctx.fillStyle = bottom;
  ctx.fillRect(0, height * 0.55, width, height * 0.45);

  const boxPad = (size: number) => size * 0.12;
  const lineWidth = (line: string, size: number) => {
    ctx.font = `${size}px ${THUMB_FONT}`;
    return parseSegments(line).reduce((w, seg) => w + ctx.measureText(seg.text).width + (seg.em ? boxPad(size) * 2 : 0), 0);
  };
  let size = height * (isTall ? 0.085 : 0.17);
  while (size > 24 && (lines.some(l => lineWidth(l, size) > width - pad * 2) || lines.length * size * 1.2 > height * 0.85)) size -= 4;

  // Two lines: first at the top, second at the bottom; otherwise stack from the top
  const ys = lines.length === 2
    ? [pad * 0.8, height - pad * 0.8 - size * 1.08]
    : lines.length === 1
    ? [height - pad * 0.8 - size * 1.08]
    : lines.map((_, i) => pad * 0.8 + i * size * 1.2);

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  lines.forEach((line, i) => {
    let x = pad;
    const y = ys[i];
    ctx.font = `${size}px ${THUMB_FONT}`;
    parseSegments(line).forEach(seg => {
      const w = ctx.measureText(seg.text).width;
      if (seg.em) {
        const bp = boxPad(size);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.roundRect(x, y - size * 0.04, w + bp * 2, size * 1.12, size * 0.08);
        ctx.fill();
        ctx.fillStyle = '#111111';
        ctx.fillText(seg.text, x + bp, y + size * 0.02);
        x += w + bp * 2;
      } else {
        ctx.shadowColor = 'rgba(0,0,0,0.7)';
        ctx.shadowBlur = size * 0.2;
        ctx.lineWidth = size * 0.08;
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.strokeText(seg.text, x, y + size * 0.02);
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(seg.text, x, y + size * 0.02);
        x += w;
      }
    });
  });
};

export const downloadDataUrl = (dataUrl: string, filename: string) => {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
};
