import type { ReactNode } from 'react';

interface Props {
  icon: ReactNode;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  isDarkMode: boolean;
}

/** An opt-in switch for an experimental feature in the ⋯ menu, with a Beta badge. */
export default function BetaSwitch({ icon, label, checked, onChange, isDarkMode }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`flex items-center gap-3 px-3.5 py-2 text-sm transition-colors ${isDarkMode ? 'text-slate-300 hover:bg-slate-800 active:bg-slate-700' : 'text-slate-600 hover:bg-slate-100 active:bg-slate-200'}`}
    >
      {icon}
      <span>{label}</span>
      <span className={`px-1.5 rounded border text-xs leading-4 ${isDarkMode ? 'border-slate-700 text-slate-400' : 'border-slate-300 text-slate-500'}`}>
        Beta
      </span>
      <span
        aria-hidden="true"
        className={`ml-auto relative inline-flex h-4 w-7 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-emerald-500' : isDarkMode ? 'bg-slate-600' : 'bg-slate-300'
        }`}
      >
        <span className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-3' : ''}`} />
      </span>
    </button>
  );
}
