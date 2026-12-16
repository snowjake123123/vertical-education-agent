import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';

interface Props {
  onSend: (text: string) => void;
  busy: boolean;
  placeholder?: string;
}

export default function Composer({ onSend, busy, placeholder }: Props) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, el.scrollHeight)}px`;
  }, [text]);

  const send = () => {
    const value = text.trim();
    if (!value || busy) return;
    onSend(value);
    setText('');
    requestAnimationFrame(() => ref.current?.focus());
  };

  return (
    <div className="border-t border-white/70 bg-white/70 px-3 pb-3 pt-3 backdrop-blur-xl sm:px-6">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-card transition focus-within:border-brand-300 focus-within:ring-2 focus-within:ring-brand-100">
          <textarea
            ref={ref}
            rows={1}
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value.slice(0, 1000))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={placeholder ?? '输入指令，例如：明天上午 10 点给李朵朵安排试听'}
            className="max-h-[140px] min-h-[40px] flex-1 resize-none border-0 bg-transparent px-2.5 py-2 text-[13px] leading-relaxed text-slate-700 outline-none placeholder:text-slate-400"
          />
          <button
            type="button"
            onClick={send}
            disabled={busy || !text.trim()}
            className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-600 text-white transition hover:bg-brand-700 disabled:bg-slate-200"
            title="发送"
          >
            {busy ? (
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
            ) : (
              <Icon name="send" className="h-4 w-4" />
            )}
          </button>
        </div>
        <div className="mt-1.5 flex items-center justify-between px-1 text-[10px] text-slate-400">
          <span>Enter 发送 · Shift + Enter 换行 · 高风险写操作会先请你确认</span>
          <span>{text.length}/1000</span>
        </div>
      </div>
    </div>
  );
}
