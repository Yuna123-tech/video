import React, { useRef, useState } from 'react';
import { Clapperboard, Loader2, Upload, Wand2, X } from 'lucide-react';
import { sampleReferenceVideo } from '../services/referenceService';
import { analyzeReferenceVideo, ReferenceStyle } from '../services/geminiService';
import { EXPLAINER_THEMES } from '../services/frameRenderer';
import { NARRATION_STYLES } from '../constants';
import { remainingCalls } from '../services/budgetService';

interface ReferencePanelProps {
  activeNotes: string; // Style notes currently fed to the script writer
  onApply: (style: ReferenceStyle) => void;
  onClear: () => void;
}

// "Make it like this video": break a reference video down and turn it into this app's settings
export const ReferencePanel: React.FC<ReferencePanelProps> = ({ activeNotes, onApply, onClear }) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<ReferenceStyle | null>(null);
  const [stats, setStats] = useState<{ cuts: number; avgShot: number; duration: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const analyse = async (file: File) => {
    if (remainingCalls('text') < 1) {
      setError("오늘 대본·분석 한도를 모두 썼습니다. 'API 키 · 사용량 · 한도'에서 확인하세요.");
      return;
    }
    setError(null);
    setResult(null);
    try {
      setBusy('영상에서 장면을 뽑는 중... 0%');
      const sample = await sampleReferenceVideo(file, f => setBusy(`영상에서 장면을 뽑는 중... ${Math.round(f * 100)}%`));
      setStats({ cuts: sample.cuts, avgShot: sample.avgShot, duration: sample.duration });
      setBusy('AI가 연출 방식을 분석하는 중...');
      const style = await analyzeReferenceVideo(
        sample.frames,
        sample.audioWavBase64,
        { duration: sample.duration, cuts: sample.cuts, avgShot: sample.avgShot, aspect: sample.aspect },
        EXPLAINER_THEMES.map(t => t.id),
        NARRATION_STYLES.filter(s => s.id !== 'custom').map(s => s.id)
      );
      setResult(style);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setBusy(null);
    }
  };

  const themeName = (id: string) => EXPLAINER_THEMES.find(t => t.id === id)?.name || id;
  const styleName = (id: string) => NARRATION_STYLES.find(s => s.id === id)?.name || id;

  return (
    <div className="bg-gray-800/30 border border-gray-700 rounded-lg p-3 space-y-2 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-medium text-gray-300 flex items-center gap-1.5"><Clapperboard size={13} className="text-primary-400" /> 레퍼런스 영상 따라 하기</span>
        {activeNotes && (
          <button onClick={onClear} className="text-[10px] text-gray-500 hover:text-red-400 flex items-center gap-0.5"><X size={10} /> 참고 해제</button>
        )}
      </div>
      <p className="text-[10px] text-gray-500 leading-relaxed">
        닮고 싶은 영상 파일을 올리면 장면 전환 속도·화면 구성·말투를 분석해서 이 프로그램 설정으로 바꿔 줍니다.
        영상 전체가 아니라 작은 장면 사진 몇 장과 앞부분 소리만 보내서, 대본 분석 1회 정도의 호출만 씁니다.
      </p>

      {activeNotes && !result && (
        <p className="text-[10px] text-emerald-300">✓ 레퍼런스 스타일이 적용되어 있어요. 다음 대본 분석에 반영됩니다.</p>
      )}

      <button
        onClick={() => fileRef.current?.click()}
        disabled={!!busy}
        className="w-full border border-dashed border-gray-600 rounded-lg p-2 text-gray-300 hover:border-primary-500 disabled:opacity-50 flex items-center justify-center gap-2"
      >
        {busy ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />} {busy || '레퍼런스 영상 올리기 (MP4)'}
      </button>
      <input ref={fileRef} type="file" accept="video/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) analyse(f); e.target.value = ''; }} />
      {error && <p className="text-[10px] text-red-400">{error}</p>}

      {result && (
        <div className="bg-gray-900/70 border border-gray-700 rounded-lg p-2.5 space-y-2">
          {stats && (
            <p className="text-[10px] text-gray-400">
              앞 {Math.round(stats.duration)}초 분석 · 화면 전환 {stats.cuts}번 · 평균 {stats.avgShot.toFixed(1)}초마다 바뀜
            </p>
          )}
          <ul className="space-y-1 text-[11px] text-gray-200 list-disc pl-4">
            {result.summary.map((s, i) => <li key={i}>{s}</li>)}
          </ul>
          <div className="flex flex-wrap gap-1 text-[10px]">
            {[
              result.videoStyle === 'explainer' ? `설명 카드형 · ${themeName(result.themeId)}` : '이미지 풀화면형',
              result.aspect === 'shorts' ? '쇼츠 9:16' : result.aspect === 'square' ? '정사각' : '가로 16:9',
              `말투: ${styleName(result.narrationStyleId)}`,
              result.speed === 'fast' ? '빠르게' : result.speed === 'slow' ? '느리게' : '보통 속도',
              result.presence === 'none' ? '캐릭터 없음' : `캐릭터 ${result.position === 'right' ? '오른쪽' : '왼쪽'}`,
            ].map(tag => <span key={tag} className="bg-gray-800 border border-gray-700 rounded-full px-2 py-0.5 text-gray-300">{tag}</span>)}
          </div>
          <button
            onClick={() => { onApply(result); setResult(null); }}
            className="w-full flex items-center justify-center gap-1.5 bg-primary-600 hover:bg-primary-500 text-white py-1.5 rounded-lg font-medium"
          >
            <Wand2 size={12} /> 이 스타일로 설정 바꾸기
          </button>
        </div>
      )}
    </div>
  );
};
