import { BRAND, BRAND_IMAGE_MAX_BYTES, BRAND_IMAGE_TYPES, brandPalettes, contrastRatio, DEFAULT_PRIMARY, isHexColor, isUsableBrandColor, MIN_TEXT_CONTRAST, type ThemeMode, type WordingKey } from '@salon/shared';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';

// Pieces shared by Settings → Branding and the platform's "Add a business" wizard, so both check colours and images
// the same way.

/** What each word is for, in plain words. */
export const WORD_LABELS: Record<WordingKey, string> = {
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

export const THEME_MODE_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: 'system', label: 'As the device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** The colour the screens will use: the one typed if it is readable, else the product colour. */
export function usableColour(value: string): string {
  const hex = value.trim().toLowerCase();
  return isHexColor(hex) && isUsableBrandColor(hex) ? hex : DEFAULT_PRIMARY;
}

/** A brand colour box with a picker, the white-text contrast check and (unless the caller shows its own) a preview. */
export function ColourField({ value, error, onChange, preview = true }: { value: string; error?: string; onChange: (v: string) => void; preview?: boolean }) {
  const hex = value.trim().toLowerCase();
  const shown = isHexColor(hex) ? hex : DEFAULT_PRIMARY;
  const usable = isHexColor(hex) && isUsableBrandColor(hex);
  const palette = brandPalettes(usableColour(hex)).light;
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
      {preview && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2 p-3" aria-label="Preview">
          <span className="rounded-lg px-3 py-2 text-sm font-medium" style={{ background: palette.primary, color: palette.primaryFg }}>New appointment</span>
          <span className="rounded-full px-2.5 py-1 text-xs font-medium" style={{ background: palette.primarySoft, color: palette.primarySoftFg }}>Confirmed</span>
          <span className="text-sm font-medium underline" style={{ color: palette.primary }}>A link</span>
        </div>
      )}
    </div>
  );
}

/** Why a chosen file cannot be a logo or icon, or null if it can. */
export function brandImageProblem(file: File): string | null {
  if (!(BRAND_IMAGE_TYPES as readonly string[]).includes(file.type)) return 'Choose a PNG, JPEG or WebP image.';
  if (file.size > BRAND_IMAGE_MAX_BYTES) return 'Choose an image of 512 KB or less.';
  return null;
}

/** A file's bytes as base64, for the JSON upload. */
export function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });
}
