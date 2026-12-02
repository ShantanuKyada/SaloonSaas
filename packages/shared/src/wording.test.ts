import { describe, expect, it } from 'vitest';
import { INDUSTRY_PRESETS, lc, WORDING_KEYS, wordingFor } from './wording.js';

describe('wording', () => {
  it('the Salon preset keeps the words the app has always used', () => {
    expect(wordingFor(null)).toEqual({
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
    });
  });

  it('every preset has every word', () => {
    for (const preset of Object.values(INDUSTRY_PRESETS)) expect(Object.keys(preset.wording).sort()).toEqual([...WORDING_KEYS].sort());
  });

  it('an unknown industry falls back to the Salon preset', () => {
    expect(wordingFor('spaceship')).toBe(INDUSTRY_PRESETS.salon.wording);
  });

  it("a business's own words replace the preset's, blanks and unknown keys are ignored", () => {
    const w = wordingFor('salon', { client: 'Guest', clients: 'Guests', location: '  ', colour: 'Blue' });
    expect(w.client).toBe('Guest');
    expect(w.clients).toBe('Guests');
    expect(w.location).toBe('Branch');
    expect(w).not.toHaveProperty('colour');
    expect(INDUSTRY_PRESETS.salon.wording.client).toBe('Customer');
  });

  it('lower-cases a word for the middle of a sentence, but not an acronym', () => {
    expect(lc('Customers')).toBe('customers');
    expect(lc('Chairs & stations')).toBe('chairs & stations');
    expect(lc('OPD rooms')).toBe('OPD rooms');
  });
});
