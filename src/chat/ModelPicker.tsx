import { useMemo, useRef, useState } from 'react';
import { Combobox as ComboboxPrimitive } from '@base-ui/react';
import { useAtom } from 'jotai';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox';
import { aiSettingsAtom, modelFor, withModel, type ProviderId } from './settings';
import { useModelList } from './useModelList';
import { fuzzyFilter } from './fuzzy';

interface Props {
  provider: ProviderId;
}

/**
 * The model switcher: a searchable list of the provider's models (OpenRouter has hundreds, so a
 * plain select would be a long scroll), plus, for OpenAI-compatible servers, the models added by
 * hand in setup. When nothing matches, the typed name can be used as is (and, for
 * OpenAI-compatible, is added to that list).
 */
export default function ModelPicker({ provider }: Props) {
  const [settings, setSettings] = useAtom(aiSettingsAtom);
  const { models: fetched, status } = useModelList(provider, settings);
  const current = modelFor(settings, provider);
  const [query, setQuery] = useState('');
  const typed = query.trim();
  // The popup is portalled here: inside .chat-root (theme tokens), and out of the flow and
  // zero-sized so the portal's wrapper and focus guards can't shift flex/gap layouts.
  const popupHost = useRef<HTMLSpanElement>(null);

  const { items, names, custom } = useMemo(() => {
    const names = new Map(fetched.map((m) => [m.id, m.name ?? m.id]));
    const manual = provider === 'compatible' ? (settings.customModels ?? []) : [];
    // Only tool-capable models are offered (the list sources filter for it). A typed name can be
    // used where that can't be checked: OpenAI-compatible servers, or when the list didn't load.
    const allowTyped = provider === 'compatible' || status === 'failed';
    const ids = [...new Set([...manual, ...fetched.map((m) => m.id), ...(current && allowTyped ? [current] : [])])];
    // Fuzzy, ranked here (Base UI's own filter is off): "son45" finds claude-sonnet-4-5.
    const matching = fuzzyFilter(ids, typed, (m) => `${names.get(m) ?? ''} ${m}`);
    // A typed name that isn't an exact id can still be used where typing is allowed, even when it
    // fuzzy-matches others ("llama3.3" next to "llama3.1").
    const custom = allowTyped && typed && !ids.includes(typed) ? typed : null;
    return { items: custom ? [...matching, custom] : matching, names, custom };
  }, [fetched, status, provider, settings.customModels, current, typed]);

  const label = (m: string) => names.get(m) ?? m;
  const placeholder = 'Choose a model';

  return (
    <Combobox
      items={items}
      value={current || null}
      inputValue={query}
      onInputValueChange={setQuery}
      itemToStringLabel={label}
      filter={null}
      // The best match is highlighted while typing, so Enter picks it.
      autoHighlight
      onOpenChange={(open) => {
        if (open) setQuery('');
      }}
      onValueChange={(value) => {
        if (typeof value !== 'string' || !value) return;
        setSettings((s) => {
          const list = s.customModels ?? [];
          const addToList = provider === 'compatible' && value === custom && !list.includes(value);
          return { ...withModel(s, provider, value), ...(addToList ? { customModels: [...list, value] } : {}) };
        });
      }}
    >
      <ComboboxPrimitive.Trigger
        aria-label={`Model: ${current ? label(current) : 'none'}`}
        render={
          <Button
            variant="ghost"
            size="xs"
            className={`-ml-1.5 min-w-0 font-normal ${current ? 'text-muted-foreground' : 'text-foreground'}`}
          />
        }
      >
        <span className={`truncate ${current ? '' : 'text-muted-foreground'}`}>
          {current ? label(current) : placeholder}
        </span>
        <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
      </ComboboxPrimitive.Trigger>
      <span ref={popupHost} className="absolute top-0 left-0 size-0" />
      <ComboboxContent
        container={popupHost}
        side="top"
        align="start"
        className="w-72 min-w-0"
      >
        <ComboboxInput showTrigger={false} placeholder="Search models" spellCheck={false} autoComplete="off" />
        <ComboboxEmpty>
          {typed ? 'No matching model' : status === 'loading' ? 'Loading models…' : status === 'failed' ? 'Couldn’t load models' : 'No models'}
        </ComboboxEmpty>
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item} className="text-xs">
              {item === custom ? (
                <span className="truncate">Use “{item}”</span>
              ) : (
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{label(item)}</span>
                  {label(item) !== item && <span className="truncate text-muted-foreground">{item}</span>}
                </span>
              )}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
