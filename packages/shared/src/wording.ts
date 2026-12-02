// The words an industry uses for the same things. Screens ask for a word ("the word for a client") instead of writing
// "Customer" or "Branch" themselves, so a clinic shows "Patient" and "Location" on the very same screens.
// A business uses its industry's preset, plus any words it changed itself (stored as overrides on the business).
// The Salon preset reproduces the app's original wording exactly.

export const WORDING_KEYS = [
  'business',
  'client',
  'clients',
  'provider',
  'providers',
  'team',
  'service',
  'services',
  'resource',
  'resources',
  'skill',
  'skills',
  'location',
  'locations',
  'buffer',
] as const;
export type WordingKey = (typeof WORDING_KEYS)[number];
/** Each word in sentence case, as it starts a label ("Customers"); use `lc()` for the middle of a sentence. */
export type Wording = Readonly<Record<WordingKey, string>>;

export const INDUSTRIES = ['salon', 'clinic', 'law_firm', 'consultancy', 'general'] as const;
export type Industry = (typeof INDUSTRIES)[number];
export const DEFAULT_INDUSTRY: Industry = 'salon';

export interface IndustryPreset {
  industry: Industry;
  label: string;
  /** Raised when a preset's defaults change; a business keeps the version it was set up with. */
  version: number;
  wording: Wording;
}

export const INDUSTRY_PRESETS: Readonly<Record<Industry, IndustryPreset>> = {
  salon: {
    industry: 'salon',
    label: 'Salon',
    version: 1,
    wording: {
      business: 'Salon',
      client: 'Customer',
      clients: 'Customers',
      provider: 'Team member',
      providers: 'Team members',
      team: 'Team',
      service: 'Service',
      services: 'Services',
      resource: 'Chair or station',
      resources: 'Chairs & stations',
      skill: 'Expertise',
      skills: 'Expertise',
      location: 'Branch',
      locations: 'Branches',
      buffer: 'Clean-up time',
    },
  },
  clinic: {
    industry: 'clinic',
    label: 'Clinic',
    version: 1,
    wording: {
      business: 'Clinic',
      client: 'Patient',
      clients: 'Patients',
      provider: 'Practitioner',
      providers: 'Practitioners',
      team: 'Staff',
      service: 'Treatment',
      services: 'Treatments',
      resource: 'Room',
      resources: 'Rooms',
      skill: 'Specialty',
      skills: 'Specialties',
      location: 'Location',
      locations: 'Locations',
      buffer: 'Room preparation time',
    },
  },
  law_firm: {
    industry: 'law_firm',
    label: 'Law firm',
    version: 1,
    wording: {
      business: 'Firm',
      client: 'Client',
      clients: 'Clients',
      provider: 'Lawyer',
      providers: 'Lawyers',
      team: 'Team',
      service: 'Consultation type',
      services: 'Consultation types',
      resource: 'Meeting room',
      resources: 'Meeting rooms',
      skill: 'Practice area',
      skills: 'Practice areas',
      location: 'Office',
      locations: 'Offices',
      buffer: 'Break between meetings',
    },
  },
  consultancy: {
    industry: 'consultancy',
    label: 'Consultancy',
    version: 1,
    wording: {
      business: 'Consultancy',
      client: 'Client',
      clients: 'Clients',
      provider: 'Consultant',
      providers: 'Consultants',
      team: 'Team',
      service: 'Session type',
      services: 'Session types',
      resource: 'Meeting room',
      resources: 'Meeting rooms',
      skill: 'Expertise',
      skills: 'Expertise',
      location: 'Office',
      locations: 'Offices',
      buffer: 'Break between sessions',
    },
  },
  general: {
    industry: 'general',
    label: 'Other business',
    version: 1,
    wording: {
      business: 'Business',
      client: 'Client',
      clients: 'Clients',
      provider: 'Staff member',
      providers: 'Staff members',
      team: 'Team',
      service: 'Service',
      services: 'Services',
      resource: 'Resource',
      resources: 'Resources',
      skill: 'Skill',
      skills: 'Skills',
      location: 'Location',
      locations: 'Locations',
      buffer: 'Buffer time',
    },
  },
};

/** The most a business may write for one word. */
export const WORDING_MAX_LENGTH = 40;

export function isIndustry(value: unknown): value is Industry {
  return typeof value === 'string' && (INDUSTRIES as readonly string[]).includes(value);
}

/** A business's stored overrides, keeping only known words that are filled in. */
export function cleanWording(raw: unknown): Partial<Record<WordingKey, string>> {
  const words: Partial<Record<WordingKey, string>> = {};
  if (!raw || typeof raw !== 'object') return words;
  for (const key of WORDING_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.trim()) words[key] = value.trim();
  }
  return words;
}

/** The words for a business: its industry's preset, with any words the business changed itself. */
export function wordingFor(industry?: string | null, overrides?: Partial<Record<string, string>> | null): Wording {
  const preset = INDUSTRY_PRESETS[isIndustry(industry) ? industry : DEFAULT_INDUSTRY];
  if (!overrides) return preset.wording;
  const words: Record<WordingKey, string> = { ...preset.wording };
  for (const key of WORDING_KEYS) {
    const value = overrides[key]?.trim();
    if (value) words[key] = value;
  }
  return words;
}

/** A word in the middle of a sentence: "Customers" → "customers". A word whose second letter is a capital (an acronym) is kept. */
export function lc(word: string): string {
  if (word.length > 1 && /[A-Z]/.test(word[1]!)) return word;
  return word.charAt(0).toLowerCase() + word.slice(1);
}
