import { useState, type KeyboardEvent, type RefObject } from 'react';
import { ArrowUp, Plus, Settings, Square, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group';
import { useAtomValue } from 'jotai';
import type { ChatContext } from './agent';
import { aiSettingsAtom } from './settings';
import ContextChip from './ContextChip';
import ModelPicker from './ModelPicker';

interface Props {
  /** The message being written; owned by the panel so the empty chat's suggestions can fill it. */
  text: string;
  onTextChange: (text: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  /** Connected and a model chosen; until then the message can be typed but not sent. */
  canSend: boolean;
  autoFocus: boolean;
  /** A provider is connected (key or base URL); until then the model button is a Set up button. */
  connected: boolean;
  onOpenSetup: () => void;
  /** The open note and selection, offered as a removable chip. */
  context: ChatContext | null;
  onSend: (text: string, context: ChatContext | null) => void;
  onStop: () => void;
}

export default function Composer({
  text,
  onTextChange: setText,
  textareaRef,
  busy,
  autoFocus,
  canSend,
  connected,
  context,
  onSend,
  onStop,
  onOpenSetup,
}: Props) {
  // The open note is attached by default so "this note" / "these lines" work. Detaching applies to
  // that note until the message is sent; another note opened meanwhile is attached again.
  const [detachedId, setDetachedId] = useState<string | null>(null);
  const provider = useAtomValue(aiSettingsAtom).provider;
  const shownContext = context && context.noteId !== detachedId ? context : null;

  const send = () => {
    const trimmed = text.trim();
    if (!trimmed || busy || !canSend) return;
    onSend(trimmed, shownContext);
    setText('');
    setDetachedId(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div className="relative px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {/* A permanent accent border (the default input border all but vanishes against the panel).
          Focus only firms it up: the default focus ring on top of it read as a neon glow. The
          variant is spelled exactly like InputGroup's so cn() replaces its ring and border. */}
      <InputGroup className="border-primary/60 bg-background shadow-xs has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:border-primary has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:ring-0">
        {context && (
          <InputGroupAddon align="block-start">
            {shownContext ? (
              <ContextChip context={shownContext}>
                <button
                  type="button"
                  aria-label="Don't include the open note"
                  title="Don't include"
                  className="shrink-0 rounded text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setDetachedId(context.noteId);
                    textareaRef.current?.focus();
                  }}
                >
                  <X className="size-3" />
                </button>
              </ContextChip>
            ) : (
              <Badge
                variant="outline"
                className="max-w-full border-dashed font-normal text-muted-foreground hover:text-foreground"
                render={
                  <button
                    type="button"
                    aria-label={`Include ${context.title}`}
                    onClick={() => {
                      setDetachedId(null);
                      textareaRef.current?.focus();
                    }}
                  />
                }
              >
                <Plus data-icon="inline-start" aria-hidden />
                <span className="truncate">{context.title}</span>
              </Badge>
            )}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={textareaRef}
          value={text}
          rows={1}
          autoFocus={autoFocus}
          placeholder="Ask about or edit your notes"
          className="max-h-40 min-h-10"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <InputGroupAddon align="block-end" className="justify-between">
          {connected && provider ? (
            <ModelPicker provider={provider} />
          ) : (
            <InputGroupButton variant="ghost" size="xs" className="-ml-1.5 font-normal" onClick={onOpenSetup}>
              <Settings data-icon="inline-start" />
              Set up
            </InputGroupButton>
          )}
          {busy ? (
            <InputGroupButton size="icon-xs" variant="secondary" aria-label="Stop" onClick={onStop}>
              <Square className="fill-current" />
            </InputGroupButton>
          ) : (
            <InputGroupButton size="icon-xs" variant="default" aria-label="Send" disabled={!text.trim() || !canSend} onClick={send}>
              <ArrowUp />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}
