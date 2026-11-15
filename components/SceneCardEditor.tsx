import React from 'react';
import { LayoutTemplate } from 'lucide-react';
import { CardLayout, SceneCard } from '../types';

interface SceneCardEditorProps {
  card: SceneCard | undefined;
  hasPicture: boolean;
  onChange: (card: SceneCard) => void;
}

const LAYOUT_LABELS: Record<CardLayout, string> = {
  title: '제목 + 아이콘',
  compare: '비교 카드',
  list: '단계·목록',
  stat: '큰 숫자',
  quote: '말풍선 인용',
  image: '그림·사진',
};

const MARK_LABELS = { o: '○', x: '✕', '': '없음' } as const;

const inputClass = 'w-full bg-gray-900 border border-gray-700 rounded-md px-2 py-1 text-[11px] text-white focus:border-primary-500 focus:outline-none';

// Edit the on-screen explainer card of one scene
export const SceneCardEditor: React.FC<SceneCardEditorProps> = ({ card, hasPicture, onChange }) => {
  const current: SceneCard = card || { layout: hasPicture ? 'image' : 'title' };
  const set = (patch: Partial<SceneCard>) => onChange({ ...current, ...patch });
  const items = current.items || [];

  return (
    <div className="bg-gray-900/60 border border-indigo-500/20 rounded-lg p-2 space-y-1.5">
      <div className="flex items-center gap-2">
        <span className="text-[10px] text-indigo-300 font-medium flex items-center gap-1 shrink-0"><LayoutTemplate size={10} /> 화면 카드</span>
        <select
          value={current.layout}
          onChange={(e) => set({ layout: e.target.value as CardLayout })}
          className="bg-gray-800 border border-gray-700 rounded text-[10px] text-gray-200 px-1 py-0.5"
        >
          {(Object.keys(LAYOUT_LABELS) as CardLayout[]).map(l => <option key={l} value={l}>{LAYOUT_LABELS[l]}</option>)}
        </select>
        {(current.layout === 'title' || current.layout === 'stat') && (
          <input
            value={current.icon || ''}
            onChange={(e) => set({ icon: e.target.value.slice(0, 4) })}
            placeholder="이모지"
            className="w-14 bg-gray-900 border border-gray-700 rounded-md px-1 py-0.5 text-[11px] text-center"
            title="카드 아이콘 (이모지 1개)"
          />
        )}
      </div>

      {current.layout === 'stat' ? (
        <div className="flex gap-1.5">
          <input value={current.stat || ''} onChange={(e) => set({ stat: e.target.value })} placeholder="숫자 (예: 30%)" className={`${inputClass} w-28`} />
          <input value={current.statLabel || ''} onChange={(e) => set({ statLabel: e.target.value })} placeholder="설명 (예: 사무직 비율)" className={inputClass} />
        </div>
      ) : (
        <input
          value={current.headline || ''}
          onChange={(e) => set({ headline: e.target.value })}
          placeholder={current.layout === 'quote' ? '말풍선 문구' : current.layout === 'image' ? '그림 아래 설명' : '카드 제목'}
          className={inputClass}
        />
      )}

      {(current.layout === 'compare' || current.layout === 'list') && (
        <div className="space-y-1">
          <input
            value={items.join(', ')}
            onChange={(e) => set({ items: e.target.value.split(',').map(s => s.trim()).filter(Boolean).slice(0, current.layout === 'compare' ? 3 : 4) })}
            placeholder={current.layout === 'compare' ? '비교 항목, 쉼표로 구분 (예: 자격증, 수능)' : '항목, 쉼표로 구분 (최대 4개)'}
            className={inputClass}
          />
          {current.layout === 'compare' && items.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {items.map((item, i) => (
                <label key={i} className="flex items-center gap-1 text-[10px] text-gray-400">
                  {item}
                  <select
                    value={current.marks?.[i] || ''}
                    onChange={(e) => {
                      const marks = items.map((_, k) => (k === i ? e.target.value : current.marks?.[k] || '')) as SceneCard['marks'];
                      set({ marks });
                    }}
                    className="bg-gray-800 border border-gray-700 rounded text-[10px] px-0.5"
                  >
                    {Object.entries(MARK_LABELS).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      <input
        value={current.source || ''}
        onChange={(e) => set({ source: e.target.value })}
        placeholder="출처 (선택, 예: 출처: MBC 2026.5)"
        className={`${inputClass} text-gray-400`}
      />
    </div>
  );
};
