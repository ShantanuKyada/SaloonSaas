import { zodResolver } from '@hookform/resolvers/zod';
import {
  BRAND,
  BRAND_IMAGE_MAX_BYTES,
  BRAND_IMAGE_TYPES,
  brandPalettes,
  businessBrandingSchema,
  contrastRatio,
  DEFAULT_PRIMARY,
  INDUSTRY_PRESETS,
  isHexColor,
  isIndustry,
  isUsableBrandColor,
  MIN_TEXT_CONTRAST,
  WORDING_KEYS,
  WORDING_MAX_LENGTH,
  type BrandImageKind,
  type BusinessBrandingInput,
  type ThemeMode,
  type WordingKey,
} from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageIcon, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, ErrorState, InlineNotice, Skeleton } from '@/components/ui/display';
import { Field, FormError, Input, Segmented } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { friendlyError } from '@/lib/errors';

// Settings → Branding: the business's logo and browser tab icon, its colour and light/dark default, and its own words.

interface Branding {
  industry: string;
  industryLabel: string;
  presetVersion: number;
  wording: Partial<Record<WordingKey, string>>;
  themePrimary: string | null;
  themeMode: ThemeMode;
  logoUrl: string | null;
  faviconUrl: string | null;
}

type FormIn = BusinessBrandingInput;
type FormOut = z.output<typeof businessBrandingSchema>;

/** What each word is for, in plain words. */
const WORD_LABELS: Record<WordingKey, string> = {
  business: 'Your kind of business',
  client: 'A person who books',
  clients: 'People who book',
  provider: 'A person who serves them',
  providers: 'People who serve them',
  team: 'Your people, as a group',
  service: 'One thing you offer',
  services: 'The things you offer',
  resource: 'A room, chair or piece of equipment',
  resources: 'Rooms, chairs or equipment',
  skill: 'A skill a person has',
  skills: 'Skills, as a list',
  location: 'One place of business',
  locations: 'Places of business',
  buffer: 'Time kept free after an appointment',
};

const MODES: Array<{ value: ThemeMode; label: string }> = [
  { value: 'system', label: 'As the device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const toForm = (b: Branding): FormIn => ({
  wording: Object.fromEntries(WORDING_KEYS.map((k) => [k, b.wording[k] ?? ''])),
  themePrimary: b.themePrimary ?? '',
  themeMode: b.themeMode,
});

function Section({ title, description, children, footer }: { title: string; description?: string; children: ReactNode; footer?: ReactNode }) {
  return <Card><CardHeader title={title} description={description} /><div className="space-y-4">{children}</div>{footer && <div className="mt-5 flex justify-end">{footer}</div>}</Card>;
}

export function BrandingPanel() {
  const client = useQueryClient();
  const { reloadUser } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['branding'], queryFn: () => api.get<Branding>('/organization/branding') });
  const form = useForm<FormIn, unknown, FormOut>({ resolver: zodResolver(businessBrandingSchema) });
  useEffect(() => { if (q.data) form.reset(toForm(q.data)); }, [q.data, form]);
  const save = useMutation({
    mutationFn: (body: FormOut) => api.put<Branding>('/organization/branding', body),
    onSuccess: async (data) => {
      client.setQueryData(['branding'], data);
      form.reset(toForm(data));
      await reloadUser();
      toast.success('Branding saved');
    },
    onError: (e) => {
      if (e instanceof ApiError) for (const [path, message] of Object.entries(e.fieldErrors)) form.setError(path as 'themePrimary', { message });
      setError(friendlyError(e).message);
    },
  });

  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const branding = q.data;
  const preset = INDUSTRY_PRESETS[isIndustry(branding.industry) ? branding.industry : 'salon'];
  const errors = form.formState.errors;
  const saveButton = <Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>Save changes</Button>;

  return (
    <div className="space-y-5">
      <Section title="Logo and browser tab icon" description="Your logo shows in the menu for everyone on your team. The icon shows on the browser tab. PNG, JPEG or WebP, up to 512 KB.">
        <ImageField kind="logo" label="Logo" hint="A square logo works best." url={branding.logoUrl} />
        <ImageField kind="favicon" label="Browser tab icon" hint="A small square image, such as 64 × 64 pixels." url={branding.faviconUrl} />
      </Section>

      <form className="space-y-5" onSubmit={form.handleSubmit((b) => { setError(null); save.mutate(b); })} noValidate>
        <FormError message={error} />
        <Section title="Colours" description="Your colour is used for buttons, links and highlights. The app works out the light and dark shades." footer={saveButton}>
          <ColourField value={form.watch('themePrimary') ?? ''} error={errors.themePrimary?.message} onChange={(v) => form.setValue('themePrimary', v, { shouldDirty: true, shouldValidate: true })} />
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-fg">Light or dark, for anyone who has not picked one in the app</p>
            <Segmented label="Light or dark" value={form.watch('themeMode')} onChange={(v) => form.setValue('themeMode', v, { shouldDirty: true })} options={MODES} />
            <p className="text-xs text-muted">Each person can still switch in their account menu.</p>
          </div>
        </Section>

        <Section title="Words" description={`The words your screens use. Leave a box empty to use the ${preset.label} word shown in it.`} footer={saveButton}>
          <InlineNotice tone="info" title={`Your industry: ${branding.industryLabel}`}>
            The words start from the {branding.industryLabel} set. To move to another industry, contact {BRAND.support}.
          </InlineNotice>
          <div className="grid gap-4 sm:grid-cols-2">
            {WORDING_KEYS.map((key) => (
              <Field key={key} label={WORD_LABELS[key]} optional error={errors.wording?.[key]?.message}>
                <Input maxLength={WORDING_MAX_LENGTH} placeholder={preset.wording[key]} {...form.register(`wording.${key}`)} />
              </Field>
            ))}
          </div>
        </Section>
      </form>
    </div>
  );
}

function ColourField({ value, error, onChange }: { value: string; error?: string; onChange: (v: string) => void }) {
  const hex = value.trim().toLowerCase();
  const shown = isHexColor(hex) ? hex : DEFAULT_PRIMARY;
  const usable = isHexColor(hex) && isUsableBrandColor(hex);
  const palette = brandPalettes(usable ? hex : DEFAULT_PRIMARY).light;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Brand colour" optional error={error} hint={hex ? undefined : `Empty: the ${BRAND.name} colour.`}>
          <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={DEFAULT_PRIMARY} maxLength={7} className="w-32 font-mono" />
        </Field>
        <label className="mb-0.5 inline-flex cursor-pointer items-center gap-2 text-sm text-muted">
          <input type="color" value={shown} onChange={(e) => onChange(e.target.value)} className="size-10 cursor-pointer rounded-lg border border-line bg-surface p-1" aria-label="Pick a colour" />
          Pick
        </label>
        {hex && <Button size="sm" variant="ghost" onClick={() => onChange('')}>Use the {BRAND.name} colour</Button>}
      </div>
      {isHexColor(hex) && (
        <p className={usable ? 'text-sm text-muted' : 'text-sm text-danger'}>
          White text on it: {contrastRatio(hex, '#ffffff').toFixed(1)}:1 {usable ? '— easy to read.' : `— too faint (needs ${MIN_TEXT_CONTRAST}:1). Pick a darker shade.`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2 p-3" aria-label="Preview">
        <span className="rounded-lg px-3 py-2 text-sm font-medium" style={{ background: palette.primary, color: palette.primaryFg }}>New appointment</span>
        <span className="rounded-full px-2.5 py-1 text-xs font-medium" style={{ background: palette.primarySoft, color: palette.primarySoftFg }}>Confirmed</span>
        <span className="text-sm font-medium underline" style={{ color: palette.primary }}>A link</span>
      </div>
    </div>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });
}

function ImageField({ kind, label, hint, url }: { kind: BrandImageKind; label: string; hint: string; url: string | null }) {
  const client = useQueryClient();
  const { reloadUser } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const done = async (data: Branding, message: string) => {
    client.setQueryData(['branding'], data);
    await reloadUser();
    toast.success(message);
  };
  const upload = useMutation({
    mutationFn: (body: { contentType: string; data: string }) => api.put<Branding>(`/organization/branding/${kind}`, body),
    onSuccess: (data) => done(data, `${label} uploaded`),
    onError: (e) => setError(friendlyError(e).message),
  });
  const remove = useMutation({
    mutationFn: () => api.delete<Branding>(`/organization/branding/${kind}`),
    onSuccess: (data) => done(data, `${label} removed`),
    onError: (e) => setError(friendlyError(e).message),
  });

  async function pick(file: File) {
    setError(null);
    if (!(BRAND_IMAGE_TYPES as readonly string[]).includes(file.type)) return setError('Choose a PNG, JPEG or WebP image.');
    if (file.size > BRAND_IMAGE_MAX_BYTES) return setError('Choose an image of 512 KB or less.');
    try {
      upload.mutate({ contentType: file.type, data: await readBase64(file) });
    } catch {
      setError('The file could not be read. Try another image.');
    }
  }

  return (
    <div className="flex items-start gap-4">
      <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-xl border border-line bg-white">
        {url ? <img src={url} alt={`Current ${label.toLowerCase()}`} className="max-h-14 max-w-14 object-contain" /> : <ImageIcon className="size-6 text-faint" aria-hidden />}
      </div>
      <div className="min-w-0">
        <p className="text-sm font-medium text-fg">{label}</p>
        <p className="text-xs text-muted">{hint}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" variant="outline" icon={<Upload className="size-4" />} loading={upload.isPending} onClick={() => input.current?.click()}>
            {url ? 'Replace' : 'Upload'}
          </Button>
          {url && (
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} loading={remove.isPending} onClick={() => { setError(null); remove.mutate(); }}>
              Remove
            </Button>
          )}
        </div>
        <input
          ref={input}
          type="file"
          accept={BRAND_IMAGE_TYPES.join(',')}
          className="sr-only"
          tabIndex={-1}
          aria-label={`Choose a ${label.toLowerCase()} image`}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void pick(file);
          }}
        />
        {error && <p role="alert" className="mt-1.5 text-sm text-danger">{error}</p>}
      </div>
    </div>
  );
}
