import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { useAtomValue } from 'jotai';
import { ArrowLeft, Settings, Sparkles, SquarePen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { buildModelContext, getChat, resetChat, type ChatContext } from './agent';
import { aiSettingsAtom, missingConnection, missingSetting } from './settings';
import SetupView from './SetupView';
import type { OpenRouterAuthStatus } from './openRouterAuth';
import Transcript from './Transcript';
import Composer from './Composer';

export interface ChatPanelProps {
  isDarkMode: boolean;
  /** 'docked': a column beside the notes (wide screens); 'sheet': covers the app (narrow screens). */
  layout: 'docked' | 'sheet';
  /** The note open in this window and its selection, for the composer's context chip. */
  context: ChatContext | null;
  /** Progress of the return from OpenRouter's sign-in, shown in setup. */
  auth: OpenRouterAuthStatus | null;
  onOpenNote: (id: string) => void;
  onClose: () => void;
  /** Focus the message box when it appears (opened from the header, or back from setup). */
  focusComposer: boolean;
}

export default function ChatPanel({
  isDarkMode,
  layout,
  context,
  auth,
  onOpenNote,
  onClose,
  focusComposer,
}: ChatPanelProps) {
  const settings = useAtomValue(aiSettingsAtom);
  const [chat, setChat] = useState(getChat);
  const { messages, sendMessage, status, error, stop, regenerate, clearError } = useChat({ chat });
  // Setup is about the connection and opens by itself while there is none; it can always be left.
  // The model is chosen in the chat, and sending waits for a connection and a model.
  const needsSetup = missingConnection(settings) !== null;
  const canSend = missingSetting(settings) === null;
  const [setupOpen, setSetupOpen] = useState(auth?.state === 'connected' ? false : needsSetup || auth !== null);
  // Once OpenRouter's sign-in completes, go straight to the chat (it asks for a model there).
  const [seenAuth, setSeenAuth] = useState(auth);
  if (auth !== seenAuth) {
    setSeenAuth(auth);
    if (auth?.state === 'connected') setSetupOpen(false);
  }
  const showSetup = setupOpen;
  const busy = status === 'submitted' || status === 'streaming';
  const sheet = layout === 'sheet';
  const headerButton = sheet ? 'icon-lg' : 'icon-sm';
  const [draft, setDraft] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // App re-renders on every keystroke in the editor; stable callbacks let the memoized
  // transcript skip those renders.
  const onOpenNoteRef = useRef(onOpenNote);
  useLayoutEffect(() => {
    onOpenNoteRef.current = onOpenNote;
  });
  const openNote = useCallback((id: string) => onOpenNoteRef.current(id), []);
  const openSetup = useCallback(() => setSetupOpen(true), []);
  const retry = useCallback(() => {
    clearError();
    void regenerate();
  }, [clearError, regenerate]);

  const send = (text: string, ctx: ChatContext | null) => {
    if (error) clearError();
    void sendMessage({ text, metadata: { ...(ctx ? { context: ctx } : {}), modelContext: buildModelContext(ctx) } });
  };

  const newChat = () => {
    setChat(resetChat());
    setSetupOpen(false);
  };

  return (
    <aside
      aria-label="AI assistant"
      className={`chat-root ${isDarkMode ? 'dark' : ''} flex min-h-0 flex-col ${
        layout === 'docked' ? 'h-full w-[360px] shrink-0 border-l' : 'fixed inset-0 z-40 pt-[env(safe-area-inset-top)]'
      }`}
      onKeyDown={(e) => {
        // An open popup (the model list) handles its own Escape; it lives inside this panel.
        const inPopup = (e.target as Element).closest('[data-slot=combobox-content]');
        if (e.key === 'Escape' && !e.defaultPrevented && !inPopup) {
          e.stopPropagation();
          if (showSetup) setSetupOpen(false);
          else onClose();
        }
      }}
    >
      {/* 37px = the tabs bar beside it (36px tabs + border), so the bottom borders line up. */}
      {/* On phones (sheet) there's no tabs bar to line up with: taller, with touch-sized buttons. */}
      <header
        className={`flex shrink-0 items-center gap-1 border-b ${
          sheet ? 'h-13 pr-2 [&_svg]:size-5!' : 'h-[37px] pr-1.5'
        } ${showSetup ? (sheet ? 'pl-2' : 'pl-1.5') : 'pl-4'}`}
      >
        {/* Setup is a page of the panel, with a way back like any other. */}
        {showSetup && (
          <Button
            variant="ghost"
            size={headerButton}
            aria-label="Back to chat"
            title="Back"
            onClick={() => setSetupOpen(false)}
          >
            <ArrowLeft />
          </Button>
        )}
        <h2 className={`flex-1 font-semibold ${sheet ? 'text-base' : 'text-sm'}`}>
          {showSetup ? 'AI assistant setup' : 'AI assistant'}
        </h2>
        {!showSetup && messages.length > 0 && (
          <Button variant="ghost" size={headerButton} aria-label="New chat" title="New chat" onClick={newChat}>
            <SquarePen />
          </Button>
        )}
        {/* Only to get into setup: inside it, the back arrow (or Escape) leaves. */}
        {!showSetup && (
          <Button variant="ghost" size={headerButton} aria-label="AI assistant setup" title="Setup" onClick={openSetup}>
            <Settings />
          </Button>
        )}
        <Button variant="ghost" size={headerButton} aria-label="Close AI assistant" title="Close" onClick={onClose}>
          <X />
        </Button>
      </header>

      {showSetup ? (
        <SetupView auth={auth} />
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col">
            {messages.length ? (
              <Transcript
                messages={messages}
                busy={busy}
                error={error}
                onRetry={retry}
                onOpenSetup={openSetup}
                onOpenNote={openNote}
              />
            ) : (
              <ChatStart />
            )}
          </div>
          <Composer
            text={draft}
            onTextChange={setDraft}
            textareaRef={textareaRef}
            busy={busy}
            autoFocus={focusComposer}
            canSend={canSend}
            connected={!needsSetup}
            onOpenSetup={openSetup}
            context={context}
            onSend={send}
            onStop={() => void stop()}
          />
        </>
      )}
    </aside>
  );
}

/** The empty chat. */
function ChatStart() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Sparkles />
        </EmptyMedia>
        <EmptyTitle>Ask about your notes</EmptyTitle>
        <EmptyDescription>Questions, calculations and edits across all your notes</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
