import { useEffect, useRef, useState } from 'react';
import { X, Cloud, CloudUpload, KeyRound, Check, Copy, ScanQrCode } from 'lucide-react';
import type { SyncStatus } from '../sync/types';
import { SYNC_CODE_LENGTH, formatSyncCode, normalizeSyncCode } from '../sync/syncCrypto';
import { buildSyncLink, type SyncLink } from '../sync/syncLink';
import { useCopyFeedback } from '../hooks/useCopyFeedback';
import { useSyncPairing, isPairCode } from '../hooks/useSyncPairing';
import { QRCodeSVG } from 'qrcode.react';

interface SyncModalProps {
  isDarkMode: boolean;
  status: SyncStatus;
  /**
   * A scanned/opened sync link. A join link pre-fills the join form; a pairing
   * link offers to send this device's code. Either way nothing happens without a tap.
   */
  link?: SyncLink | null;
  onCreate: () => void | Promise<void>;
  onJoin: (code: string) => void | Promise<void>;
  onStop: () => void | Promise<void>;
  onClose: () => void;
}

/** QR on a white card, so it scans in dark mode too. */
const QrCode = ({ value }: { value: string }) => (
  <div className="rounded-xl bg-white p-2 shadow-sm border border-slate-200">
    <QRCodeSVG value={value} />
  </div>
);

const PHASE_LABEL: Record<SyncStatus['phase'], string> = {
  off: 'Off',
  standby: 'Synced in another tab',
  connecting: 'Connecting…',
  synced: 'Synced',
  offline: 'Offline, will retry',
  error: 'Error',
};

export default function SyncModal({ isDarkMode, status, link, onCreate, onJoin, onStop, onClose }: SyncModalProps) {
  // The modal unmounts when closed, so the link seeds state without an effect.
  const linkedCode = link?.kind === 'join' ? normalizeSyncCode(link.code) : '';
  const [joining, setJoining] = useState(Boolean(linkedCode));
  const [codeInput, setCodeInput] = useState(linkedCode);
  const [codeReceived, setCodeReceived] = useState(false);
  // Pairing link scanned on this (synced) device: the new device's pairing code.
  const [pendingPair, setPendingPair] = useState(link?.kind === 'pair' ? link.code.toUpperCase() : '');
  const pairing = useSyncPairing();
  // Hidden by default: a QR on screen can be scanned or photographed from across the room.
  const [showQr, setShowQr] = useState(false);
  const { copied, copy } = useCopyFeedback();
  const inputRef = useRef<HTMLInputElement>(null);
  const isActive = status.code !== null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Not when pre-filled from a link: popping the phone keyboard over it just gets in the way.
  useEffect(() => {
    if (joining && !isActive && !linkedCode) inputRef.current?.focus();
  }, [joining, isActive, linkedCode]);

  const joinLink = status.code ? buildSyncLink({ kind: 'join', code: status.code }) : '';

  const showPairingQr = () => pairing.showQr((code) => {
    setCodeInput(code);
    setCodeReceived(true);
  });

  const cancelPairSend = () => {
    pairing.reset();
    setPendingPair('');
  };

  const normalizedInput = normalizeSyncCode(codeInput);
  const statusText = isDarkMode ? 'text-slate-400' : 'text-slate-500';
  const optionButton = `flex items-center gap-3 px-4 py-3 rounded-lg border text-sm transition-colors ${
    isDarkMode
      ? 'border-slate-700 text-slate-200 hover:bg-slate-800 hover:border-emerald-700 active:bg-slate-700'
      : 'border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-emerald-300 active:bg-slate-100'
  }`;
  const secondaryButton = `flex-1 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
    isDarkMode
      ? 'border-slate-700 text-slate-300 hover:bg-slate-800 active:bg-slate-700'
      : 'border-slate-200 text-slate-600 hover:bg-slate-100 active:bg-slate-200'
  }`;
  const primaryButton = 'flex-1 px-3 py-2 rounded-lg text-sm font-medium transition-colors bg-emerald-600 text-white hover:bg-emerald-500 active:bg-emerald-700 disabled:opacity-50 disabled:pointer-events-none';
  const codeChip = `flex items-center gap-2 font-mono text-xl font-bold tracking-wider py-1.5 px-4 rounded-lg border transition-colors ${
    isDarkMode
      ? 'bg-slate-800/60 border-slate-700 text-emerald-400 hover:border-emerald-600'
      : 'bg-slate-50 border-slate-200 text-emerald-600 hover:border-emerald-400'
  }`;
  const codeInputClass = `w-full font-mono text-xl font-bold tracking-wider text-center uppercase py-2 px-3 rounded-lg border outline-none transition-colors ${
    isDarkMode
      ? 'bg-slate-800/60 border-slate-700 text-emerald-400 focus:border-emerald-600'
      : 'bg-slate-50 border-slate-200 text-emerald-600 focus:border-emerald-400'
  }`;
  const linkButton = `flex items-center gap-1.5 text-xs transition-colors ${
    isDarkMode ? 'text-slate-400 hover:text-slate-200' : 'text-slate-500 hover:text-slate-700'
  }`;
  const divider = `flex items-center gap-2 text-xs ${statusText}`;
  const dividerLine = `h-px flex-1 ${isDarkMode ? 'bg-slate-700' : 'bg-slate-200'}`;
  const note = `mb-3 text-sm rounded-lg px-3 py-2 ${isDarkMode ? 'bg-slate-800 text-slate-300' : 'bg-slate-100 text-slate-600'}`;
  const dotColor = {
    off: 'bg-slate-400',
    standby: 'bg-emerald-500',
    connecting: 'bg-amber-400 animate-pulse',
    synced: 'bg-emerald-500',
    offline: 'bg-slate-400',
    error: 'bg-red-500',
  }[status.phase];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cloud sync"
        className={`w-full max-w-sm rounded-xl border shadow-2xl p-5 ${isDarkMode ? 'bg-slate-900 border-slate-700 text-slate-200' : 'bg-white border-slate-200 text-slate-800'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Cloud size={17} />
            Cloud sync
            {isActive && (
              <span className={`flex items-center gap-1.5 text-xs font-normal ${statusText}`} role="status">
                <span className={`inline-block h-2 w-2 rounded-full ${dotColor}`} />
                {PHASE_LABEL[status.phase]}
              </span>
            )}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className={`p-1 rounded-md ${isDarkMode ? 'text-slate-400 hover:text-slate-200 hover:bg-slate-800' : 'text-slate-500 hover:text-slate-700 hover:bg-slate-100'}`}>
            <X size={16} />
          </button>
        </div>

        {(status.error || pairing.state.error) && (
          <p role="alert" className={`mb-3 text-sm rounded-lg px-3 py-2 ${isDarkMode ? 'bg-red-950/50 text-red-300' : 'bg-red-50 text-red-700'}`}>
            {status.error || pairing.state.error}
          </p>
        )}

        {isActive && linkedCode && (
          <p className={note}>
            {linkedCode === status.code
              ? 'This device is already syncing the notebook from that link.'
              : 'This device is syncing a different notebook. Stop syncing first to join this one.'}
          </p>
        )}

        {!isActive && pendingPair && (
          <p className={note}>
            This device isn't syncing, so it has no code to send.
          </p>
        )}

        {isActive && pendingPair && (
          <div className="flex flex-col gap-3">
            {!isPairCode(pendingPair) ? (
              <p className={`text-sm ${statusText}`}>That QR isn't a valid pairing code. Show a new one on the other device.</p>
            ) : pairing.state.status === 'sent' ? (
              <p className="text-sm text-emerald-500" role="status">✓ Sent. Finish joining on the other device.</p>
            ) : pairing.state.status === 'connecting' ? (
              <p className={`text-sm ${statusText}`}>Connecting to the other device… keep both devices on this screen.</p>
            ) : (
              <p className={`text-sm ${statusText}`}>
                Send this notebook's sync code to the device showing the QR? It will be able to read and edit these notes.
              </p>
            )}
            <div className="flex gap-2">
              <button type="button" onClick={cancelPairSend} className={secondaryButton}>
                {pairing.state.status === 'sent' || !isPairCode(pendingPair) ? 'Done' : 'Cancel'}
              </button>
              {isPairCode(pendingPair) && (pairing.state.status === 'idle' || pairing.state.status === 'error') && (
                <button type="button" onClick={() => void pairing.sendCode(pendingPair, status.code!)} className={primaryButton}>
                  Send code
                </button>
              )}
            </div>
          </div>
        )}

        {isActive && !pendingPair && (
          <div className="flex flex-col items-center gap-3">
            <div className={`w-full text-center text-sm ${statusText}`}>
              On your other devices, choose "I have a sync code", then enter this code:
            </div>
            <button
              type="button"
              onClick={() => copy(formatSyncCode(status.code!))}
              className={codeChip}
              aria-label="Copy sync code"
              data-tooltip-id="header-tooltip"
              data-tooltip-content="Copy code"
            >
              {formatSyncCode(status.code!)}
              {copied ? <Check size={16} /> : <Copy size={16} className="opacity-60" />}
            </button>
            {showQr && <QrCode value={joinLink} />}
            <button type="button" onClick={() => setShowQr((v) => !v)} className={linkButton}>
              <ScanQrCode size={13} />
              {showQr ? 'Hide QR code' : 'Show QR code'}
            </button>
            <p className={`text-xs text-center ${statusText}`}>
              Anyone with the code can read and edit these notes. Importing a file replaces them on every synced device.
            </p>
            <button type="button" onClick={() => void onStop()} className={`w-full ${secondaryButton}`}>
              Stop syncing on this device
            </button>
          </div>
        )}

        {!isActive && !joining && (
          <div className="flex flex-col gap-2.5">
            <button type="button" onClick={() => void onCreate()} className={optionButton}>
              <CloudUpload size={17} className="text-emerald-500 shrink-0" />
              <span className="text-left">
                Sync this notebook
                <span className={`block text-xs ${statusText}`}>Get a code to use on your other devices</span>
              </span>
            </button>
            <button type="button" onClick={() => setJoining(true)} className={optionButton}>
              <KeyRound size={17} className="text-emerald-500 shrink-0" />
              <span className="text-left">
                I have a sync code
                <span className={`block text-xs ${statusText}`}>Load a notebook synced from another device</span>
              </span>
            </button>
          </div>
        )}

        {!isActive && joining && pairing.state.status === 'waiting' && (
          <div className="flex flex-col items-center gap-3">
            <p className={`w-full text-center text-sm ${statusText}`}>
              On a device that's already syncing, scan this with the camera:
            </p>
            <QrCode value={buildSyncLink({ kind: 'pair', code: pairing.state.pairCode })} />
            <div className={`text-xs text-center ${statusText}`} role="status">Waiting for the other device to scan…</div>
            <button type="button" onClick={pairing.reset} className={`w-full ${secondaryButton}`}>
              Back
            </button>
          </div>
        )}

        {!isActive && joining && pairing.state.status !== 'waiting' && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (normalizedInput.length === SYNC_CODE_LENGTH) void onJoin(normalizedInput);
            }}
          >
            <div className={`w-full text-sm ${statusText}`}>
              Enter the sync code shown on your other device:
            </div>
            <input
              ref={inputRef}
              value={formatSyncCode(normalizedInput)}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-label="Sync code"
              className={codeInputClass}
            />
            {codeReceived && <p className="text-xs text-emerald-500" role="status">✓ Code received from your other device</p>}
            <p className={`text-xs ${statusText}`}>
              Joining replaces the notes on this device with the synced notebook.
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setJoining(false)} className={secondaryButton}>Back</button>
              <button type="submit" disabled={normalizedInput.length !== SYNC_CODE_LENGTH} className={primaryButton}>
                Join
              </button>
            </div>
            {!codeReceived && (
              <>
                <div className={divider}>
                  <div className={dividerLine} />
                  or
                  <div className={dividerLine} />
                </div>
                <button type="button" onClick={() => void showPairingQr()} className={`flex items-center justify-center gap-2 ${secondaryButton}`}>
                  <ScanQrCode size={16} />
                  Show a QR to scan from a synced device
                </button>
              </>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
