import { useEffect } from 'react';
import { X, Link, Check, Copy } from 'lucide-react';
import { useCopyFeedback } from '../hooks/useCopyFeedback';

interface ShareModalProps {
  isDarkMode: boolean;
  /** The share link, built when the dialog opened: it's a snapshot of that moment. */
  url: string;
  onClose: () => void;
}

export default function ShareModal({ isDarkMode, url, onClose }: ShareModalProps) {
  const { copied, copy } = useCopyFeedback();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const statusText = isDarkMode ? 'text-slate-400' : 'text-slate-500';
  const primaryButton = 'w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors bg-emerald-600 text-white hover:bg-emerald-500 active:bg-emerald-700';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Share link"
        className={`w-full max-w-sm rounded-xl border shadow-2xl p-5 ${isDarkMode ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-200 text-slate-800'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Link size={17} />
            Share link
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className={`p-1 rounded-md ${isDarkMode ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-800' : 'text-slate-500 hover:text-slate-700 hover:bg-slate-100'}`}>
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-col gap-4">
          <p className={`text-sm ${statusText}`}>Send this link to share a read-only snapshot of your current notes.</p>
          <button type="button" onClick={() => copy(url)} className={primaryButton}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? 'Link copied' : 'Copy link'}
          </button>
        </div>
      </div>
    </div>
  );
}
