import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, Upload, Loader2, Play, Trash2, UserRound, X, CheckCircle2 } from 'lucide-react';
import { CustomVoice } from '../types';
import { VOICE_CONSENT_STATEMENT, VOICE_SAMPLE_SCRIPT } from '../constants';
import { prepareRecording, PreparedRecording, startMicRecording } from '../services/recordingUtils';
import { createReplicatedVoice } from '../services/geminiService';

interface VoiceClonePanelProps {
  voices: CustomVoice[];
  selectedVoice: string;
  previewingVoiceId: string | null;
  onSelect: (key: string) => void;
  onPreview: (key: string, e: React.MouseEvent) => void;
  onChange: (voices: CustomVoice[]) => void;
}

type Step = 'sample' | 'consent';

const LIMITS: Record<Step, { min: number; max: number }> = {
  sample: { min: 10, max: 30 },
  consent: { min: 2, max: 20 },
};

// One recording slot: record with the mic (or upload a file), check length and level, play back
const RecordingSlot: React.FC<{
  step: Step;
  value: PreparedRecording | null;
  onChange: (rec: PreparedRecording | null) => void;
}> = ({ step, value, onChange }) => {
  const [recording, setRecording] = useState<{ stop: () => Promise<Blob>; cancel: () => void } | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const recordingRef = useRef<typeof recording>(null);
  const { min, max } = LIMITS[step];
  recordingRef.current = recording;

  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    const id = setInterval(() => setSeconds((Date.now() - started) / 1000), 200);
    return () => clearInterval(id);
  }, [recording]);

  // Auto-stop at the maximum length
  useEffect(() => {
    if (recording && seconds >= max) stop();
  }, [seconds]);

  // Release the microphone if the panel closes mid-recording
  useEffect(() => () => recordingRef.current?.cancel(), []);

  const handle = async (blob: Blob) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await prepareRecording(blob));
    } catch {
      setError('녹음 파일을 읽지 못했습니다. 다시 녹음하거나 다른 파일을 올려주세요.');
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    setError(null);
    try {
      setSeconds(0);
      setRecording(await startMicRecording());
    } catch (e: any) {
      setError(e?.name === 'NotAllowedError' ? '마이크 권한이 거부되었습니다. 브라우저 주소창의 권한 설정에서 마이크를 허용해 주세요.' : e?.message || '마이크를 시작할 수 없습니다.');
    }
  };

  const stop = async () => {
    if (!recording) return;
    const r = recording;
    setRecording(null);
    await handle(await r.stop());
  };

  const problems: string[] = [];
  if (value) {
    if (value.duration < min) problems.push(`너무 짧아요 (${value.duration.toFixed(1)}초, 최소 ${min}초)`);
    if (value.duration > max + 0.5) problems.push(`너무 길어요 (${value.duration.toFixed(1)}초, 최대 ${max}초)`);
    if (value.rms < 0.04) problems.push('소리가 너무 작아요. 마이크에 가까이 대고 다시 녹음해 주세요');
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        {recording ? (
          <button onClick={stop} className="flex items-center gap-1.5 bg-red-600 hover:bg-red-500 text-white px-3 py-1.5 rounded-lg text-[11px] font-medium">
            <Square size={11} fill="currentColor" /> 멈추기 {seconds.toFixed(0)}초 / {max}초
          </button>
        ) : (
          <button onClick={start} disabled={busy} className="flex items-center gap-1.5 bg-primary-600 hover:bg-primary-500 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg text-[11px] font-medium">
            <Mic size={12} /> {value ? '다시 녹음' : '녹음 시작'}
          </button>
        )}
        <button
          onClick={() => fileRef.current?.click()}
          disabled={!!recording || busy}
          className="flex items-center gap-1 text-[11px] text-gray-400 hover:text-gray-200 disabled:opacity-40"
        >
          <Upload size={11} /> 파일로 올리기
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*"
          className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) handle(f); e.target.value = ''; }}
        />
        {busy && <Loader2 size={13} className="animate-spin text-gray-400" />}
      </div>
      {recording && (
        <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden">
          <div className={`h-full ${seconds < min ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.min(100, (seconds / max) * 100)}%` }} />
        </div>
      )}
      {value && !recording && (
        <div className="flex items-center gap-2">
          <audio src={value.url} controls className="h-7 flex-1 min-w-0" />
          {!problems.length && <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />}
        </div>
      )}
      {problems.map(p => <p key={p} className="text-[10px] text-amber-300">{p}</p>)}
      {error && <p className="text-[10px] text-red-400">{error}</p>}
    </div>
  );
};

// "내 목소리": replicate the user's own voice with Gemini (needs a short sample + spoken consent)
export const VoiceClonePanel: React.FC<VoiceClonePanelProps> = ({ voices, selectedVoice, previewingVoiceId, onSelect, onPreview, onChange }) => {
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState<PreparedRecording | null>(null);
  const [consent, setConsent] = useState<PreparedRecording | null>(null);
  const [name, setName] = useState('내 목소리');
  const [agreed, setAgreed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valid = (rec: PreparedRecording | null, step: Step) =>
    !!rec && rec.duration >= LIMITS[step].min && rec.duration <= LIMITS[step].max + 0.5 && rec.rms >= 0.04;
  const canCreate = valid(sample, 'sample') && valid(consent, 'consent') && agreed && name.trim() && !creating;

  const reset = () => {
    setSample(null);
    setConsent(null);
    setAgreed(false);
    setError(null);
    setOpen(false);
  };

  const create = async () => {
    if (!sample || !consent) return;
    setCreating(true);
    setError(null);
    try {
      const key = await createReplicatedVoice(sample.base64, consent.base64, name.trim());
      const voice: CustomVoice = { key, name: name.trim(), createdAt: new Date().toISOString() };
      onChange([voice, ...voices]);
      onSelect(key);
      reset();
    } catch (e: any) {
      const msg = e?.message || String(e);
      setError(/consent/i.test(msg)
        ? '동의 녹음을 확인하지 못했습니다. 샘플과 같은 사람이, 조용한 곳에서 영어 문장을 그대로 또박또박 읽어 다시 녹음해 주세요.'
        : `목소리를 만들지 못했습니다: ${msg}`);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-2">
      {voices.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {voices.map(v => (
            <div
              key={v.key}
              className={`p-2 rounded-lg border flex items-center justify-between transition-all ${
                selectedVoice === v.key ? 'bg-gray-800 border-emerald-500 ring-1 ring-emerald-500 text-white' : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:bg-gray-750'
              }`}
            >
              <button className="flex-1 min-w-0 text-left outline-none" onClick={() => onSelect(v.key)}>
                <div className="text-xs font-medium truncate flex items-center gap-1"><UserRound size={11} className="text-emerald-400" /> {v.name}</div>
                <div className="text-[10px] text-gray-500 truncate">내 목소리 · {new Date(v.createdAt).toLocaleDateString()}</div>
              </button>
              <button
                onClick={(e) => onPreview(v.key, e)}
                disabled={!!previewingVoiceId}
                className="p-1.5 rounded-full hover:bg-gray-600 disabled:opacity-50"
                title="미리듣기"
              >
                {previewingVoiceId === v.key ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} fill="currentColor" />}
              </button>
              <button
                onClick={() => {
                  if (!window.confirm(`"${v.name}" 목소리를 지울까요? 다시 쓰려면 새로 녹음해야 합니다.`)) return;
                  onChange(voices.filter(x => x.key !== v.key));
                  if (selectedVoice === v.key) onSelect('Kore');
                }}
                className="p-1 text-gray-500 hover:text-red-400"
                title="지우기"
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      )}

      {!open ? (
        <button
          onClick={() => setOpen(true)}
          className="w-full border border-dashed border-emerald-600/50 rounded-lg p-2.5 text-xs text-emerald-300 hover:bg-emerald-900/10 flex items-center justify-center gap-2"
        >
          <Mic size={13} /> 내 목소리로 만들기 (녹음 30초 + 동의 한 문장)
        </button>
      ) : (
        <div className="bg-gray-800/40 border border-emerald-600/40 rounded-lg p-3 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-emerald-300 flex items-center gap-1.5"><Mic size={13} /> 내 목소리 만들기</span>
            <button onClick={reset} className="text-gray-500 hover:text-gray-300"><X size={14} /></button>
          </div>
          <p className="text-[10px] text-gray-400 leading-relaxed">
            조용한 곳에서 평소 영상 말투로 녹음하세요. 지금 쓰는 Google 키로 만들어지며 별도 요금제 가입은 필요 없습니다.
            (무료 한도에서 되는지는 계정에 따라 다를 수 있어요)
          </p>

          <div className="space-y-1.5">
            <div className="font-medium text-gray-200">① 목소리 샘플 (10~30초)</div>
            <p className="text-[11px] text-gray-300 bg-gray-900/70 rounded p-2 leading-relaxed">{VOICE_SAMPLE_SCRIPT}</p>
            <RecordingSlot step="sample" value={sample} onChange={setSample} />
          </div>

          <div className="space-y-1.5">
            <div className="font-medium text-gray-200">② 동의 녹음 — 아래 영어 문장을 그대로 읽어주세요</div>
            <p className="text-[11px] text-yellow-100 bg-gray-900/70 rounded p-2 leading-relaxed font-medium">"{VOICE_CONSENT_STATEMENT}"</p>
            <p className="text-[10px] text-gray-500">Google 공식 동의 문장입니다. 샘플과 같은 사람이 읽어야 하며, 다른 사람 목소리는 복제할 수 없습니다.</p>
            <RecordingSlot step="consent" value={consent} onChange={setConsent} />
          </div>

          <div className="space-y-1.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="목소리 이름"
              className="w-full bg-gray-900 border border-gray-600 rounded p-2 text-xs focus:ring-1 focus:ring-emerald-500 focus:outline-none"
            />
            <label className="flex items-start gap-2 text-[10px] text-gray-300 cursor-pointer">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5 accent-emerald-500" />
              본인의 목소리이며, 이 목소리로 합성 음성을 만드는 데 동의합니다. 만들어진 목소리 키는 이 브라우저에만 저장됩니다.
            </label>
          </div>

          {error && <p className="text-[11px] text-red-400">{error}</p>}
          <button
            onClick={create}
            disabled={!canCreate}
            className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white py-2 rounded-lg font-medium"
          >
            {creating ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} 내 목소리 만들기
          </button>
        </div>
      )}
    </div>
  );
};
