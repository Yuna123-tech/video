import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Scene, AspectRatio, SubtitleMode, PresenterSettings, VideoStyle } from '../types';
import { Play, Pause, SkipBack, SkipForward, Subtitles, Loader2 } from 'lucide-react';
import { drawFrame, frameSize, loadAudioBuffer, prepareProject, RenderProject, sceneIndexAt, syncVideos } from '../services/frameRenderer';

interface VideoPlayerProps {
  scenes: Scene[];
  aspectRatio: AspectRatio;
  subtitleMode?: SubtitleMode;
  onSubtitleModeChange?: (mode: SubtitleMode) => void;
  bgmUrl?: string | null;
  bgmVolume?: number;
  presenter?: PresenterSettings;
  videoStyle: VideoStyle;
  chapters?: string[];
  seriesLabel?: string;
}

const formatTime = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// Preview draws with the same renderer as the export, driven by the same audio clock
export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  scenes,
  aspectRatio,
  subtitleMode = 'dual',
  onSubtitleModeChange,
  bgmUrl,
  bgmVolume = 0.15,
  presenter,
  videoStyle,
  chapters,
  seriesLabel,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const projectRef = useRef<RenderProject | null>(null);
  const sourcesRef = useRef<AudioScheduledSourceNode[]>([]);
  const bgmBufferRef = useRef<AudioBuffer | null>(null);
  const bgmGainRef = useRef<GainNode | null>(null);
  const clockRef = useRef<{ ctxTime: number; t: number } | null>(null); // Set while playing
  const pausedAtRef = useRef(0);
  const playingRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [loading, setLoading] = useState(true);

  const { width, height } = frameSize(aspectRatio);
  const getCtx = () => (audioCtxRef.current ??= new AudioContext());

  const currentTime = () => {
    const clock = clockRef.current;
    const ctx = audioCtxRef.current;
    return clock && ctx ? ctx.currentTime - clock.ctxTime + clock.t : pausedAtRef.current;
  };

  const stopAudio = () => {
    sourcesRef.current.forEach(s => { try { s.stop(); } catch { /* already stopped */ } });
    sourcesRef.current = [];
    clockRef.current = null;
  };

  // Schedule every scene's narration (and the BGM) from position t
  const startAudio = (t: number) => {
    const project = projectRef.current;
    if (!project) return;
    const ctx = getCtx();
    const now = ctx.currentTime + 0.05;
    project.scenes.forEach(s => {
      if (!s.audio || s.entry.end <= t) return;
      const src = ctx.createBufferSource();
      src.buffer = s.audio;
      src.connect(ctx.destination);
      const offset = Math.max(0, t - s.entry.start);
      if (offset >= s.audio.duration) return;
      src.start(now + Math.max(0, s.entry.start - t), offset);
      sourcesRef.current.push(src);
    });
    if (bgmBufferRef.current) {
      const gain = ctx.createGain();
      gain.gain.value = Math.max(0, Math.min(1, bgmVolume));
      const src = ctx.createBufferSource();
      src.buffer = bgmBufferRef.current;
      src.loop = true;
      src.connect(gain).connect(ctx.destination);
      src.start(now, t % bgmBufferRef.current.duration);
      sourcesRef.current.push(src);
      bgmGainRef.current = gain;
    }
    clockRef.current = { ctxTime: now, t };
  };

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const project = projectRef.current;
    if (!canvas || !project) return;
    const ctx = canvas.getContext('2d');
    if (ctx) drawFrame(ctx, project, currentTime());
  }, []);

  const play = async () => {
    const project = projectRef.current;
    if (!project || !project.total) return;
    const ctx = getCtx();
    if (ctx.state === 'suspended') await ctx.resume();
    if (pausedAtRef.current >= project.total - 0.05) pausedAtRef.current = 0;
    startAudio(pausedAtRef.current);
    playingRef.current = true;
    setIsPlaying(true);
  };

  const pause = () => {
    pausedAtRef.current = currentTime();
    stopAudio();
    playingRef.current = false;
    setIsPlaying(false);
    if (projectRef.current) syncVideos(projectRef.current, pausedAtRef.current, false);
    draw();
  };

  const seek = (t: number) => {
    const project = projectRef.current;
    if (!project) return;
    const target = Math.max(0, Math.min(t, project.total));
    const wasPlaying = playingRef.current;
    stopAudio();
    pausedAtRef.current = target;
    if (wasPlaying) startAudio(target);
    setTime(target);
    draw();
  };

  // Rebuild the render project when anything visible changes (assets are cached, so this is cheap)
  useEffect(() => {
    let cancelled = false;
    const id = setTimeout(async () => {
      if (document.fonts) {
        await Promise.all([
          document.fonts.load(`700 40px "Noto Sans KR"`),
          document.fonts.load(`900 40px "Noto Sans KR"`),
        ]).catch(() => {});
      }
      const project = await prepareProject(scenes, { aspectRatio, subtitleMode, videoStyle, presenter, chapters, seriesLabel }, getCtx());
      if (cancelled) return;
      const wasPlaying = playingRef.current;
      const t = Math.min(currentTime(), project.total);
      if (wasPlaying) stopAudio();
      projectRef.current = project;
      pausedAtRef.current = t;
      setDuration(project.total);
      setLoading(false);
      if (wasPlaying) startAudio(t);
      draw();
    }, 150);
    return () => { cancelled = true; clearTimeout(id); };
  }, [scenes, aspectRatio, subtitleMode, videoStyle, presenter, chapters, seriesLabel]);

  // New set of scenes (a new video): back to the start
  const sceneCount = scenes.length;
  useEffect(() => {
    if (playingRef.current) pause();
    pausedAtRef.current = 0;
    setTime(0);
  }, [sceneCount]);

  useEffect(() => {
    if (!bgmUrl) { bgmBufferRef.current = null; return; }
    loadAudioBuffer(bgmUrl, getCtx()).then(buf => { bgmBufferRef.current = buf; }).catch(() => { bgmBufferRef.current = null; });
  }, [bgmUrl]);

  useEffect(() => {
    if (bgmGainRef.current) bgmGainRef.current.gain.value = Math.max(0, Math.min(1, bgmVolume));
  }, [bgmVolume]);

  // Draw loop
  useEffect(() => {
    let raf = 0;
    let lastShown = -1;
    const tick = () => {
      const project = projectRef.current;
      if (project) {
        let t = currentTime();
        if (playingRef.current && t >= project.total) {
          pause();
          pausedAtRef.current = project.total;
          t = project.total;
        }
        syncVideos(project, t, playingRef.current);
        const ctx = canvasRef.current?.getContext('2d');
        if (ctx) drawFrame(ctx, project, t);
        if (Math.abs(t - lastShown) >= 0.1) {
          lastShown = t;
          setTime(t);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => () => {
    stopAudio();
    audioCtxRef.current?.close();
  }, []);

  const togglePlay = () => (isPlaying ? pause() : play());
  const project = projectRef.current;
  const sceneIdx = project ? sceneIndexAt(project, time) : 0;
  const jumpScene = (delta: number) => {
    if (!project) return;
    const target = project.scenes[Math.max(0, Math.min(project.scenes.length - 1, sceneIdx + delta))];
    if (target) seek(target.entry.start);
  };

  const containerClass = aspectRatio === AspectRatio.Shorts ? 'aspect-[9/16] max-w-sm' : aspectRatio === AspectRatio.Square ? 'aspect-square max-w-lg' : 'aspect-video max-w-2xl';

  if (!scenes.length) {
    return (
      <div className={`w-full mx-auto bg-black rounded-lg flex items-center justify-center text-gray-500 border-2 border-dashed border-gray-700 ${containerClass}`}>
        <p>미리보기 준비 중...</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 w-full">
      <div className={`relative w-full overflow-hidden rounded-2xl shadow-2xl bg-black border border-gray-800 ${containerClass}`}>
        <canvas ref={canvasRef} width={width} height={height} className="w-full h-full block cursor-pointer" onClick={togglePlay} />
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/40">
            <Loader2 className="w-8 h-8 animate-spin text-white" />
          </div>
        )}
        {!isPlaying && !loading && (
          <button
            onClick={togglePlay}
            className="absolute inset-0 m-auto w-16 h-16 bg-primary-600/90 text-white rounded-full shadow-xl hover:scale-110 transition-transform flex items-center justify-center"
            aria-label="재생"
          >
            <Play className="w-7 h-7 fill-white translate-x-0.5" />
          </button>
        )}
      </div>

      {/* Timeline */}
      <div className="w-full max-w-2xl flex items-center gap-2 text-[11px] text-gray-400 font-mono">
        <span>{formatTime(time)}</span>
        <input
          type="range"
          min={0}
          max={Math.max(0.1, duration)}
          step={0.05}
          value={Math.min(time, duration)}
          onChange={(e) => seek(parseFloat(e.target.value))}
          className="flex-1 accent-primary-500"
          aria-label="재생 위치"
        />
        <span>{formatTime(duration)}</span>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-3 w-full max-w-2xl justify-between">
        {onSubtitleModeChange && (
          <div className="flex items-center gap-1 bg-gray-900/90 p-1 rounded-xl border border-gray-800 text-xs">
            <span className="text-gray-400 px-2 flex items-center gap-1 text-[11px]">
              <Subtitles size={13} className="text-primary-400" /> 자막:
            </span>
            {([['dual', '한/영 동시'], ['en', '영어만'], ['ko', '한글만'], ['none', '숨김']] as const).map(([mode, label]) => (
              <button
                key={mode}
                onClick={() => onSubtitleModeChange(mode)}
                className={`px-2 py-1 rounded-lg transition font-medium ${subtitleMode === mode ? (mode === 'none' ? 'bg-gray-700 text-white' : 'bg-primary-600 text-white') : 'text-gray-400 hover:text-white'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-3 bg-gray-900/90 px-4 py-1.5 rounded-xl shadow-lg border border-gray-800 ml-auto">
          <button onClick={() => jumpScene(-1)} className="text-gray-400 hover:text-white transition p-1" aria-label="이전 장면"><SkipBack size={18} /></button>
          <button onClick={togglePlay} className="bg-primary-600 hover:bg-primary-500 text-white p-2 rounded-full shadow transition transform hover:scale-105" aria-label={isPlaying ? '일시정지' : '재생'}>
            {isPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          </button>
          <button onClick={() => jumpScene(1)} className="text-gray-400 hover:text-white transition p-1" aria-label="다음 장면"><SkipForward size={18} /></button>
          <div className="h-4 w-px bg-gray-700 mx-1"></div>
          <span className="text-xs text-gray-400 font-mono">{sceneIdx + 1} / {scenes.length}</span>
        </div>
      </div>
    </div>
  );
};
