import { useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import { X } from 'lucide-react';
import { dismissToast, toastAtom } from '../toast';

const VISIBLE_MS = 6000;

/**
 * Bottom-centre toast. Stays while hovered with a mouse or focused, so its action can be reached.
 * The pause belongs to one toast (by id): a replaced toast never sends mouseleave/blur, and a
 * stuck pause would keep every later toast on screen. Touch taps don't pause (they'd never unpause).
 */
export default function Toast({ isDarkMode }: { isDarkMode: boolean }) {
  const toast = useAtomValue(toastAtom);
  const [pausedId, setPausedId] = useState<number | null>(null);
  const paused = toast !== null && pausedId === toast.id;

  useEffect(() => {
    if (!toast || paused) return;
    const timer = setTimeout(() => dismissToast(toast.id), VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [toast, paused]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-0 z-50 flex justify-center px-4 pointer-events-none"
      style={{ bottom: 'calc(env(safe-area-inset-bottom, 0px) + 1.5rem)' }}
    >
      {toast && (
        <div
          key={toast.id}
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') setPausedId(toast.id); }}
          onPointerLeave={(e) => { if (e.pointerType === 'mouse') setPausedId(null); }}
          onFocus={() => setPausedId(toast.id)}
          onBlur={() => setPausedId(null)}
          className={`pointer-events-auto flex items-center gap-3 max-w-full pl-4 pr-2 py-2 rounded-lg border shadow-lg text-sm ${isDarkMode ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-200 text-slate-700'}`}
        >
          <span className="min-w-0 truncate">{toast.message}</span>
          {toast.action && (
            <button type="button"
              onClick={() => {
                dismissToast(toast.id);
                toast.action!.run();
              }}
              className={`shrink-0 px-2 py-1 rounded font-medium transition-colors ${isDarkMode ? 'text-emerald-400 hover:bg-slate-800' : 'text-emerald-700 hover:bg-slate-100'}`}
            >
              {toast.action.label}
            </button>
          )}
          <button type="button"
            onClick={() => {
              dismissToast(toast.id);
            }}
            aria-label="Dismiss"
            className={`shrink-0 p-1 rounded transition-colors ${isDarkMode ? 'text-slate-500 hover:text-slate-300 hover:bg-slate-800' : 'text-slate-400 hover:text-slate-600 hover:bg-slate-100'}`}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
