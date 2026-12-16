import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import type { ChatContext } from './agent';

function contextLabel({ title, selection }: ChatContext) {
  if (!selection) return title;
  const { fromLine, toLine } = selection;
  return `${title} · ${fromLine === toLine ? `line ${fromLine}` : `lines ${fromLine}–${toLine}`}`;
}

interface Props {
  context: ChatContext;
  /** Makes the chip a button (sent messages: opens the note). */
  onClick?: () => void;
  /** With onClick: the note is gone, so there's nothing to open. */
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
}

/** The note (and selected lines) sent with a message: in the composer and in sent messages. */
export default function ContextChip({ context, onClick, disabled, className, children }: Props) {
  const content = (
    <>
      <FileText data-icon="inline-start" aria-hidden />
      <span className="truncate">{contextLabel(context)}</span>
      {children}
    </>
  );
  if (!onClick) {
    return (
      <Badge variant="outline" className={cn('max-w-full bg-background font-normal', className)}>
        {content}
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className={cn(
        'max-w-full bg-background font-normal hover:bg-accent disabled:text-muted-foreground disabled:hover:bg-background',
        className,
      )}
      render={
        <button
          type="button"
          title={disabled ? 'This note was closed' : `Open ${context.title}`}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      {content}
    </Badge>
  );
}
