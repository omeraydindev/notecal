import { memo, type ComponentProps } from 'react';
import { defaultRehypePlugins, Streamdown } from 'streamdown/core';
import NoteLink from './NoteLink';

/**
 * Assistant text as markdown, locked down because a note can carry a prompt injection (notes
 * arrive through sync, imports and share links): `streamdown/core` has no raw-HTML plugin and
 * skipHtml drops any HTML; images never render, so nothing can leak data through an image URL
 * the moment a message appears; links must be http(s) or mailto and always show their full URL.
 * `note:ID` links (the agent's way to mention a note) become chips that open the note in the app.
 * Every element gets its own plain renderer, so Streamdown's default styles never apply.
 */

type Extra = { node?: unknown };

const SAFE_URL = /^(https?:|mailto:)/i;
const NOTE_URL = /^note:(\S+)$/;

// Streamdown's sanitizer drops hrefs whose protocol isn't on its list before any of this runs;
// add note: to it and keep its other rules (and the plugins after it) as they are.
const rehypePlugins = Object.entries(defaultRehypePlugins).map(([name, plugin]) => {
  if (name !== 'sanitize' || !Array.isArray(plugin)) return plugin;
  const [sanitize, schema] = plugin as [unknown, { protocols?: Record<string, string[]> }];
  const protocols = { ...schema.protocols, href: [...(schema.protocols?.href ?? []), 'note'] };
  return [sanitize, { ...schema, protocols }];
}) as (typeof defaultRehypePlugins)[string][];

const safeUrl = (url: string) => (SAFE_URL.test(url.trim()) || NOTE_URL.test(url.trim()) ? url.trim() : '');

const plainText = (children: unknown): string =>
  typeof children === 'string' || typeof children === 'number'
    ? String(children)
    : Array.isArray(children)
      ? children.map(plainText).join('')
      : '';

const components = {
  img: () => null,
  a: ({ href, children, node: _node, ...rest }: ComponentProps<'a'> & Extra) => {
    void _node;
    const noteId = href?.match(NOTE_URL)?.[1];
    if (noteId) return <NoteLink id={decodeURIComponent(noteId)} text={plainText(children) || noteId} />;
    if (!href || !SAFE_URL.test(href)) return <span {...rest}>{children}</span>;
    const text = typeof children === 'string' ? children : null;
    return (
      <>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-primary underline underline-offset-2"
        >
          {children}
        </a>
        {text !== href && <span className="text-muted-foreground break-all"> ({href})</span>}
      </>
    );
  },
  p: ({ children }: ComponentProps<'p'> & Extra) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }: ComponentProps<'ul'> & Extra) => <ul className="my-2 list-disc pl-5 space-y-1">{children}</ul>,
  ol: ({ children }: ComponentProps<'ol'> & Extra) => <ol className="my-2 list-decimal pl-5 space-y-1">{children}</ol>,
  li: ({ children }: ComponentProps<'li'> & Extra) => <li>{children}</li>,
  h1: ({ children }: ComponentProps<'h1'> & Extra) => <p className="my-2 font-semibold">{children}</p>,
  h2: ({ children }: ComponentProps<'h2'> & Extra) => <p className="my-2 font-semibold">{children}</p>,
  h3: ({ children }: ComponentProps<'h3'> & Extra) => <p className="my-2 font-semibold">{children}</p>,
  h4: ({ children }: ComponentProps<'h4'> & Extra) => <p className="my-2 font-semibold">{children}</p>,
  strong: ({ children }: ComponentProps<'strong'> & Extra) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }: ComponentProps<'em'> & Extra) => <em>{children}</em>,
  blockquote: ({ children }: ComponentProps<'blockquote'> & Extra) => (
    <blockquote className="my-2 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>
  ),
  hr: () => <hr className="my-3" />,
  inlineCode: ({ children }: ComponentProps<'code'> & Extra) => (
    <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{children}</code>
  ),
  code: ({ children }: ComponentProps<'code'> & Extra) => <code className="font-mono">{children}</code>,
  pre: ({ children }: ComponentProps<'pre'> & Extra) => (
    <pre className="my-2 overflow-x-auto rounded-lg border bg-muted/50 p-2.5 font-mono text-xs leading-relaxed">
      {children}
    </pre>
  ),
  table: ({ children }: ComponentProps<'table'> & Extra) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }: ComponentProps<'th'> & Extra) => (
    <th className="border px-2 py-1 text-left font-semibold">{children}</th>
  ),
  td: ({ children }: ComponentProps<'td'> & Extra) => <td className="border px-2 py-1">{children}</td>,
};

function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <div className="text-sm leading-relaxed wrap-break-word">
      <Streamdown
        mode={streaming ? 'streaming' : 'static'}
        isAnimating={streaming}
        skipHtml
        controls={false}
        linkSafety={{ enabled: false }}
        rehypePlugins={rehypePlugins}
        urlTransform={safeUrl}
        components={components}
      >
        {text}
      </Streamdown>
    </div>
  );
}

export default memo(Markdown);
