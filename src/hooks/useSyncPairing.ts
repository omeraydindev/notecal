import { useCallback, useEffect, useRef, useState } from 'react';
import type { Room } from '@trystero-p2p/core';

/**
 * Hands a sync code from a synced device to a new one, for when the new device
 * can't scan (a desktop): the new device shows a pairing QR, the synced device
 * scans it, confirms, and sends its sync code over a short-lived peer-to-peer
 * room (Trystero: Nostr signaling, WebRTC data channel; lazy-loaded) keyed by
 * an 8-char pairing code.
 */

const APP_ID = 'notecal-sync-pairing-v1';
const ACTION_NAMESPACE = 'sync-code';
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // No ambiguous 0/O, 1/I/L
const PAIR_CODE_LENGTH = 8;
const WAIT_TIMEOUT_MS = 2 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 45000;

export type SyncPairingStatus =
  | 'idle'
  /** New device: pairing QR is on screen. */
  | 'waiting'
  /** Synced device: looking for the device that showed the QR. */
  | 'connecting'
  | 'sent'
  | 'error';

export interface SyncPairingState {
  status: SyncPairingStatus;
  /** Pairing code (what the QR encodes). */
  pairCode: string;
  error: string;
}

// Trystero's signaling requires WebCrypto, which only exists in secure contexts
// (HTTPS or localhost). On plain-HTTP origins it hangs silently, so fail explicitly.
const SECURE_CONTEXT_ERROR = 'Pairing needs a secure connection (HTTPS or localhost).';
const hasWebCrypto = () => typeof crypto !== 'undefined' && !!crypto.subtle;

const createPairCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(PAIR_CODE_LENGTH));
  return Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
};

export const isPairCode = (code: string) =>
  new RegExp(`^[${CODE_ALPHABET}]{${PAIR_CODE_LENGTH}}$`).test(code);

/** Joins the room for `pairCode`, or returns null if Trystero failed to load. */
async function joinPairRoom(pairCode: string): Promise<Room | null> {
  try {
    const { joinRoom } = await import('@trystero-p2p/nostr');
    return joinRoom({ appId: APP_ID }, `notecal-pair-${pairCode.toLowerCase()}`);
  } catch {
    return null;
  }
}

const IDLE: SyncPairingState = { status: 'idle', pairCode: '', error: '' };

interface Session {
  room: Room | null;
  timer: number;
}

export function useSyncPairing() {
  const [state, setState] = useState<SyncPairingState>(IDLE);
  const sessionRef = useRef<Session | null>(null);

  const leave = useCallback(() => {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (!session) return;
    clearTimeout(session.timer);
    session.room?.leave().catch(() => {});
  }, []);

  useEffect(() => leave, [leave]);

  /** Joins `pairCode`'s room and lets `setup` wire it; handles timeouts and stale sessions. */
  const open = useCallback(async (
    pairCode: string,
    status: SyncPairingStatus,
    timeoutMs: number,
    timeoutError: string,
    setup: (room: Room, isCurrent: () => boolean) => void,
  ) => {
    leave();
    if (!hasWebCrypto()) {
      setState({ ...IDLE, status: 'error', error: SECURE_CONTEXT_ERROR });
      return;
    }
    const fail = (error: string) => {
      leave();
      setState({ ...IDLE, status: 'error', error });
    };
    const session: Session = {
      room: null,
      timer: window.setTimeout(() => {
        if (sessionRef.current === session) fail(timeoutError);
      }, timeoutMs),
    };
    sessionRef.current = session;
    setState({ ...IDLE, status, pairCode });

    const room = await joinPairRoom(pairCode);
    if (sessionRef.current !== session) {
      room?.leave().catch(() => {}); // Cancelled while loading
      return;
    }
    if (!room) {
      fail('Could not connect. Check your connection and try again.');
      return;
    }
    session.room = room;
    setup(room, () => sessionRef.current === session);
  }, [leave]);

  /** New device: show a pairing QR and hand the received sync code to `onCode`. */
  const showQr = useCallback((onCode: (code: string) => void) => open(
    createPairCode(),
    'waiting',
    WAIT_TIMEOUT_MS,
    'That QR expired. Show a new one and scan it again.',
    (room, isCurrent) => {
      room.makeAction<string>(ACTION_NAMESPACE, {
        onMessage: (code) => {
          if (!isCurrent() || typeof code !== 'string') return;
          leave();
          setState(IDLE);
          onCode(code);
        },
      });
    },
  ), [leave, open]);

  /**
   * Synced device, after the user confirmed a scanned pairing link: send our
   * sync code to the device showing the QR.
   */
  const sendCode = useCallback((pairCode: string, syncCode: string) => open(
    pairCode,
    'connecting',
    CONNECT_TIMEOUT_MS,
    'Could not reach that device. The QR may have expired. Show a new one and scan it again.',
    (room, isCurrent) => {
      const action = room.makeAction<string>(ACTION_NAMESPACE);
      room.onPeerJoin = (peerId) => {
        // Send to the first device that joins, never to anyone after it: the
        // code is a long-lived secret and the pairing QR could have been seen.
        room.onPeerJoin = null;
        action.send(syncCode, { target: peerId }).then(() => {
          if (!isCurrent()) return;
          // Stay in the room until the dialog closes so delivery isn't cut short.
          clearTimeout(sessionRef.current!.timer);
          setState((prev) => ({ ...prev, status: 'sent' }));
        }).catch(() => {
          if (isCurrent()) setState({ ...IDLE, status: 'error', error: 'Sending failed. Try again.' });
        });
      };
    },
  ), [open]);

  const reset = useCallback(() => {
    leave();
    setState(IDLE);
  }, [leave]);

  return { state, showQr, sendCode, reset };
}
