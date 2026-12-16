import { useId, useState, type KeyboardEvent } from 'react';
import { useAtom } from 'jotai';
import { Button } from '@/components/ui/button';
import { CircleAlert, CircleCheck, Plug, RefreshCw, Unplug, X } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';
import { aiSettingsAtom, PROVIDERS, type ProviderId } from './settings';
import { useModelList } from './useModelList';
import { startOpenRouterAuth, type OpenRouterAuthStatus } from './openRouterAuth';

interface Props {
  /** Progress of the return from OpenRouter's sign-in. */
  auth: OpenRouterAuthStatus | null;
}

/** Provider and connection, edited in place (saved to this browser as you type). */
export default function SetupView({ auth }: Props) {
  const [settings, setSettings] = useAtom(aiSettingsAtom);
  const provider: ProviderId = settings.provider ?? 'openrouter';
  const key = settings.keys[provider] ?? '';
  const [connectError, setConnectError] = useState<string | null>(null);
  const providerLabel = PROVIDERS.find((p) => p.id === provider)?.label;
  const baseId = useId();

  const update = (patch: Partial<typeof settings>) => setSettings((s) => ({ ...s, provider, ...patch }));
  const setKey = (value: string) => update({ keys: { ...settings.keys, [provider]: value } });

  const disconnect = () => {
    const keys = { ...settings.keys };
    delete keys[provider];
    update({ keys });
  };

  const customModels = settings.customModels ?? [];
  // The OpenAI-compatible server is checked on request (Check server, or Enter in its fields). A
  // result only shows while the URL and key are still the ones that were checked.
  const serverFields = { baseUrl: settings.baseUrl.trim(), key: settings.keys.compatible?.trim() ?? '' };
  const [checked, setChecked] = useState<typeof serverFields | null>(null);
  const fresh = checked !== null && checked.baseUrl === serverFields.baseUrl && checked.key === serverFields.key;
  const validUrl = /^https?:\/\/[^/\s]+/i.test(serverFields.baseUrl);
  const server = useModelList(provider === 'compatible' && fresh && validUrl ? 'compatible' : null, {
    ...settings,
    baseUrl: checked?.baseUrl ?? '',
    keys: { ...settings.keys, compatible: checked?.key ?? '' },
  });
  const checkServer = () => {
    // Checking the same fields again asks the server again (it may have new models by now).
    if (fresh) server.refresh();
    else setChecked(serverFields);
  };
  const checkOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') checkServer();
  };
  const [newModel, setNewModel] = useState('');
  const addCustomModel = () => {
    const name = newModel.trim();
    if (!name) return;
    setSettings((s) => {
      const list = s.customModels ?? [];
      // Only adds it to the list: the model in use is chosen in the chat.
      return { ...s, customModels: list.includes(name) ? list : [...list, name] };
    });
    setNewModel('');
  };
  const removeCustomModel = (name: string) =>
    setSettings((s) => {
      const list = (s.customModels ?? []).filter((m) => m !== name);
      const models = { ...s.models };
      // Removing the model in use leaves none chosen (nothing is picked on the user's behalf).
      if (models.compatible === name) delete models.compatible;
      return { ...s, customModels: list, models };
    });

  // Sign-in status only describes OpenRouter, and only until its key is removed again.
  const connecting = provider === 'openrouter' && !key && auth?.state === 'connecting';
  const authFailure = provider === 'openrouter' && !key && auth?.state === 'failed' ? auth.message : null;
  const confirmDisconnect = () => {
    const question =
      'Disconnect OpenRouter? This removes the key from this browser only. To revoke the key itself, delete it at openrouter.ai/settings/keys.';
    if (window.confirm(question)) disconnect();
  };

  const connect = () => {
    setConnectError(null);
    startOpenRouterAuth().catch((e: unknown) => setConnectError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
      <FieldGroup className="gap-5">
        <FieldSet>
          <FieldLegend variant="label">Provider</FieldLegend>
          <RadioGroup
            value={provider}
            onValueChange={(value) => setSettings((s) => ({ ...s, provider: value as ProviderId }))}
            className="gap-1.5"
          >
            {PROVIDERS.map((p) => (
              <FieldLabel key={p.id} htmlFor={`${baseId}-${p.id}`}>
                <Field orientation="horizontal" className="py-2!">
                  <FieldContent>
                    <FieldTitle>{p.label}</FieldTitle>
                  </FieldContent>
                  <RadioGroupItem value={p.id} id={`${baseId}-${p.id}`} />
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
        </FieldSet>

        {/* Connect and Disconnect share one spot. */}
        {provider === 'openrouter' && key && (
          <Field>
            <Button variant="outline" onClick={confirmDisconnect}>
              <Unplug data-icon="inline-start" />
              Disconnect OpenRouter
            </Button>
          </Field>
        )}

        {provider === 'openrouter' && !key && (
          <Field>
            {connecting ? (
              <Button disabled>
                <Spinner data-icon="inline-start" />
                Connecting to OpenRouter…
              </Button>
            ) : (
              <Button onClick={connect}>
                <Plug data-icon="inline-start" />
                Connect OpenRouter
              </Button>
            )}
            {(authFailure || connectError) && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>Couldn’t connect</AlertTitle>
                <AlertDescription className="min-w-0 wrap-anywhere">{connectError ?? authFailure}</AlertDescription>
              </Alert>
            )}
          </Field>
        )}

        {provider === 'compatible' && (
          <Field>
            <FieldLabel htmlFor={`${baseId}-url`}>Base URL</FieldLabel>
            <Input
              id={`${baseId}-url`}
              value={settings.baseUrl}
              placeholder="http://localhost:11434/v1"
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => update({ baseUrl: e.target.value })}
              onKeyDown={checkOnEnter}
            />
          </Field>
        )}

        {/* OpenRouter's key comes from the sign-in; it's managed with Connect/Disconnect, not typed. */}
        {provider !== 'openrouter' && (
          <Field>
            <FieldLabel htmlFor={`${baseId}-key`}>
              {provider === 'compatible' ? 'API key (if the server needs one)' : 'API key'}
            </FieldLabel>
            <Input
              id={`${baseId}-key`}
              type="password"
              value={key}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setKey(e.target.value)}
              {...(provider === 'compatible' ? { onKeyDown: checkOnEnter } : {})}
            />
          </Field>
        )}

        {provider === 'compatible' && serverFields.baseUrl && (
          <Field>
            <Button
              // Its own width (Field stretches children with *:w-full, which made it look like
              // another input under the fields), with an icon so it reads as a button.
              variant="outline"
              className="w-fit!"
              disabled={fresh && validUrl && server.status === 'loading'}
              onClick={checkServer}
            >
              {fresh && validUrl && server.status === 'loading' ? (
                <>
                  <Spinner data-icon="inline-start" />
                  Checking…
                </>
              ) : (
                <>
                  <RefreshCw data-icon="inline-start" />
                  Check server
                </>
              )}
            </Button>
            {fresh && !validUrl && (
              <p className="flex items-center gap-1.5 text-xs text-destructive">
                <CircleAlert className="size-3.5 shrink-0" aria-hidden />
                Enter a full URL starting with http:// or https://
              </p>
            )}
            {fresh && validUrl && server.status === 'ready' && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <CircleCheck className="size-3.5 shrink-0 text-primary" aria-hidden />
                {server.models.length === 1 ? '1 model found' : `${server.models.length} models found`}
              </p>
            )}
            {fresh && validUrl && server.status === 'failed' && (
              <p className="flex items-start gap-1.5 text-xs text-destructive">
                <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 wrap-anywhere">{server.error}</span>
              </p>
            )}
          </Field>
        )}

        {/* Names the server accepts but doesn't list (or for servers without /models). */}
        {provider === 'compatible' && (
          <Field>
            <FieldLabel htmlFor={`${baseId}-add-model`}>Custom models</FieldLabel>
            {customModels.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {customModels.map((m) => (
                  <li key={m} className="max-w-full">
                    <Badge variant="secondary" className="max-w-full pr-0.5 font-normal">
                      <span className="truncate">{m}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${m}`}
                        className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                        onClick={() => removeCustomModel(m)}
                      >
                        <X />
                      </button>
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                addCustomModel();
              }}
            >
              <Input
                id={`${baseId}-add-model`}
                value={newModel}
                placeholder="e.g. llama3.3"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setNewModel(e.target.value)}
              />
              <Button type="submit" variant="outline" disabled={!newModel.trim()}>
                Add
              </Button>
            </form>
          </Field>
        )}

        <FieldDescription className="text-xs">
          Your key is stored only in this browser. The notes the assistant reads are sent to {providerLabel}
          {provider === 'compatible' ? ' at the base URL' : ''}, nowhere else.
        </FieldDescription>
      </FieldGroup>
    </div>
  );
}
