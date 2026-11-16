import { Scene, VideoMetadata, PresenterAsset, AspectRatio } from '../types';
import { buildTimeline } from './subtitleUtils';
import { generateSrtContent } from './recorderService';
import { frameSize } from './frameRenderer';

// "Hand off to Claude Code": everything this app already paid for (script, timing, narration audio,
// pictures, subtitles) in one folder, so a coding agent (HyperFrames, Remotion, lemo-opuscar...) only
// has to build the visuals — no re-writing, no re-voicing.

// ---------- Minimal ZIP writer (stored, no compression; media is already compressed) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

const crc32 = (data: Uint8Array) => {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

interface ZipEntry { name: string; data: Uint8Array }

const buildZip = (entries: ZipEntry[]): Blob => {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const crc = crc32(e.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 file names (Korean)
    local.setUint16(8, 0, true); // stored
    local.setUint32(14, crc, true);
    local.setUint32(18, e.data.length, true);
    local.setUint32(22, e.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, e.data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, e.data.length, true);
    cd.setUint32(24, e.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + e.data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
};

// ---------- Helpers ----------

const text = (s: string) => new TextEncoder().encode(s);

const fetchBytes = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());

const extFromDataUrl = (url: string) => {
  const m = url.match(/^data:image\/(\w+)/);
  return m ? (m[1] === 'jpeg' ? 'jpg' : m[1]) : 'png';
};

const pad = (n: number) => String(n).padStart(2, '0');

// Our narration WAVs are 16-bit mono with a 44-byte header; join them into one track if the rates match
const concatWavs = (wavs: Uint8Array[]): Uint8Array | null => {
  if (!wavs.length) return null;
  const rate = (w: Uint8Array) => new DataView(w.buffer, w.byteOffset).getUint32(24, true);
  const r0 = rate(wavs[0]);
  if (!wavs.every(w => w.length > 44 && rate(w) === r0)) return null;
  const total = wavs.reduce((a, w) => a + w.length - 44, 0);
  const out = new Uint8Array(44 + total);
  out.set(wavs[0].subarray(0, 44));
  const view = new DataView(out.buffer);
  view.setUint32(4, 36 + total, true);
  view.setUint32(40, total, true);
  let pos = 44;
  wavs.forEach(w => { out.set(w.subarray(44), pos); pos += w.length - 44; });
  return out;
};

const AGENT_GUIDE = (metadata: VideoMetadata, size: { width: number; height: number }) => `# 영상 제작 지시서 (Claude Code용)

이 폴더는 "AI Video Studio"에서 만든 영상의 재료입니다. **대본, 장면 타이밍, 내레이션 음성은 이미 완성**되어 있습니다.
당신(코딩 에이전트)의 일은 **화면(비주얼)만 코드로 만드는 것**입니다.

## 지켜야 할 것
- 내레이션은 \`narration/full.wav\`(또는 장면별 \`narration/scene_XX.wav\`)를 그대로 쓰세요. 다시 녹음하거나 TTS를 새로 만들지 마세요.
- 장면 시작·끝 시간은 \`project.json\`의 \`scenes[].start\` / \`end\`(초)를 따르세요. 화면 전환이 음성과 맞아야 합니다.
- 화면 크기: ${size.width}×${size.height}, 30fps.
- 자막은 \`subtitles/ko.srt\` 타이밍을 쓰거나, 영상에 직접 넣으세요.
- 장면별 \`card\`(제목·항목·숫자 등)는 화면에 보여줄 핵심 정보입니다. 대본 문장을 화면에 그대로 다 쓰지 마세요.
- 진행자 캐릭터 이미지는 \`presenter/\`에 있습니다(배경이 투명할 수 있음). 장면의 \`pose\`에 맞는 파일을 쓰세요.
- 그림이 있는 장면은 \`images/scene_XX.*\`를 쓰세요. 새 그림 생성이 꼭 필요하면 먼저 사용자에게 물어보세요(비용 발생).

## 영상 정보
- 제목: ${metadata.title || ''}
- 챕터: ${(metadata.chapters || []).join(' → ') || '(없음)'}

## 추천 도구
- HyperFrames(HTML → MP4), Remotion(React → MP4), lemo-opuscar 스타일 중 사용자가 고른 것.
- 결과물은 \`out/\` 폴더에 MP4로 렌더링하세요.
`;

const USER_GUIDE = (metadata: VideoMetadata) => `# Claude Code에서 이어서 만들기

1. 이 압축을 푼 폴더를 Claude 데스크톱 앱의 **코드 탭**에서 엽니다.
2. 영상 스킬이 설치돼 있어야 합니다 (예: HyperFrames, Remotion, lemo-opuscar).
3. 아래 중 하나를 복사해서 붙여 넣습니다.

\`\`\`
CLAUDE.md를 읽고, project.json의 장면 타이밍과 narration/full.wav를 그대로 써서 HyperFrames로 영상을 만들어 줘.
\`\`\`

\`\`\`
CLAUDE.md를 읽고, lemo-opuscar의 Neon Tubes 스타일로 이 대본과 음성에 맞춰 영상을 만들어 줘. 음성은 새로 만들지 마.
\`\`\`

\`\`\`
CLAUDE.md를 읽고, Remotion으로 이 장면 구성 그대로 영상을 만들어 줘. 진행자 캐릭터는 presenter 폴더 이미지를 써.
\`\`\`

- 대본·음성·자막은 이미 만들어져 있어서, Claude는 화면 코드만 작성하면 됩니다. 처음부터 시키는 것보다 Claude 사용량이 줄어듭니다.
- 영상 제목: ${metadata.title || ''}
`;

export const exportClaudeCodeBundle = async (
  scenes: Scene[],
  metadata: VideoMetadata,
  opts: { aspectRatio: AspectRatio; presenter: PresenterAsset | null; chapterText?: string; fileTitle: string },
  onProgress?: (fraction: number) => void
) => {
  const entries: ZipEntry[] = [];
  const timeline = buildTimeline(scenes, opts.aspectRatio);
  const size = frameSize(opts.aspectRatio);
  const wavs: Uint8Array[] = [];

  const sceneRecords = [];
  for (let i = 0; i < timeline.length; i++) {
    const { scene, start, end, cues } = timeline[i];
    const n = pad(i + 1);
    let audio: string | null = null;
    if (scene.audioUrl) {
      const bytes = await fetchBytes(scene.audioUrl);
      wavs.push(bytes);
      audio = `narration/scene_${n}.wav`;
      entries.push({ name: audio, data: bytes });
    }
    let image: string | null = null;
    if (scene.imageUrl) {
      image = `images/scene_${n}.${extFromDataUrl(scene.imageUrl)}`;
      entries.push({ name: image, data: await fetchBytes(scene.imageUrl) });
    }
    sceneRecords.push({
      index: i + 1,
      start: +start.toFixed(3),
      end: +end.toFixed(3),
      speechStart: +(start + (scene.speechOffset ?? 0)).toFixed(3),
      narration: scene.text,
      subtitleEn: scene.textEn || '',
      chapter: scene.chapter !== undefined ? metadata.chapters?.[scene.chapter] : undefined,
      card: scene.card,
      pose: scene.pose,
      image,
      imageIsUserPhoto: scene.photoIndex !== undefined,
      audio,
      subtitleCues: cues.map(c => ({ start: +(start + c.start).toFixed(3), end: +(start + c.end).toFixed(3), ko: c.ko, en: c.en })),
    });
    onProgress?.((i + 1) / timeline.length * 0.8);
  }

  const full = concatWavs(wavs);
  if (full) entries.push({ name: 'narration/full.wav', data: full });

  const presenterFiles: Record<string, string> = {};
  if (opts.presenter) {
    const base = `presenter/explain.${extFromDataUrl(opts.presenter.base)}`;
    entries.push({ name: base, data: await fetchBytes(opts.presenter.base) });
    presenterFiles.explain = base;
    for (const [pose, url] of Object.entries(opts.presenter.poses)) {
      if (!url) continue;
      const name = `presenter/${pose}.${extFromDataUrl(url)}`;
      entries.push({ name, data: await fetchBytes(url) });
      presenterFiles[pose] = name;
    }
  }
  if (metadata.thumbnailUrl) {
    entries.push({ name: `thumbnail/background.${extFromDataUrl(metadata.thumbnailUrl)}`, data: await fetchBytes(metadata.thumbnailUrl) });
  }

  const project = {
    format: 'ai-video-studio/v1',
    title: metadata.title,
    titleEn: metadata.titleEn,
    description: metadata.description,
    tags: metadata.tags,
    thumbnailText: metadata.thumbnailText,
    chapters: metadata.chapters,
    seriesLabel: metadata.seriesLabel,
    width: size.width,
    height: size.height,
    fps: 30,
    duration: timeline.length ? +timeline[timeline.length - 1].end.toFixed(3) : 0,
    narration: full ? 'narration/full.wav' : null,
    presenter: presenterFiles,
    scenes: sceneRecords,
  };

  const script = sceneRecords.map(s =>
    `## 장면 ${s.index} (${s.start.toFixed(1)}–${s.end.toFixed(1)}초)${s.chapter ? ` · ${s.chapter}` : ''}\n${s.narration}\n${s.subtitleEn ? `> ${s.subtitleEn}\n` : ''}${s.card ? `- 화면 카드: ${JSON.stringify(s.card)}\n` : ''}`
  ).join('\n');

  entries.push(
    { name: 'CLAUDE.md', data: text(AGENT_GUIDE(metadata, size)) },
    { name: 'README.md', data: text(USER_GUIDE(metadata)) },
    { name: 'project.json', data: text(JSON.stringify(project, null, 2)) },
    { name: 'script.md', data: text(`# ${metadata.title || ''}\n\n${script}`) },
    { name: 'subtitles/ko.srt', data: text(generateSrtContent(scenes, 'ko', opts.aspectRatio)) },
    { name: 'subtitles/en.srt', data: text(generateSrtContent(scenes, 'en', opts.aspectRatio)) },
    { name: 'subtitles/dual.srt', data: text(generateSrtContent(scenes, 'dual', opts.aspectRatio)) },
  );
  if (opts.chapterText) entries.push({ name: 'youtube_chapters.txt', data: text(opts.chapterText) });

  const zip = buildZip(entries);
  const url = URL.createObjectURL(zip);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${opts.fileTitle}_claude_code.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  onProgress?.(1);
};
