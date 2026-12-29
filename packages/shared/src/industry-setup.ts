// What a new business starts with, per industry (AMS phase 5). The platform's "Add a business" wizard fills its steps
// from these and the platform admin adjusts them; what is saved is the business's own, so a later change here never
// touches a business that already exists. Every row it creates (groups, skills, fields, hours) can be renamed,
// archived or changed by the owner afterwards.

import type { CustomFieldEntity, CustomFieldType } from './custom-fields.js';
import type { FeatureKey } from './features.js';
import type { Industry } from './wording.js';

export const SLOT_MINUTES = [5, 10, 15, 20, 30, 60] as const;
export type SlotMinutes = (typeof SLOT_MINUTES)[number];

/** One day of the week: 1 is Monday, 7 is Sunday. */
export interface DayHours {
  weekday: number;
  isClosed: boolean;
  openTime: string | null;
  closeTime: string | null;
}

export interface SuggestedField {
  entity: CustomFieldEntity;
  label: string;
  type: CustomFieldType;
  options?: readonly string[];
  required?: boolean;
  /** Ticked in the wizard unless the platform admin unticks it. */
  suggested: boolean;
}

export interface IndustrySetup {
  /** Features switched off at the start (the platform can switch them on at any time). */
  featuresOff: readonly FeatureKey[];
  /** Usual opening hours, used for every location created with the business. */
  hours: readonly DayHours[];
  /** The step between bookable start times, and the time kept free after each appointment. */
  slotMinutes: SlotMinutes;
  bufferMinutes: number;
  /** Starter groups for the services list. */
  categories: ReadonlyArray<{ name: string; color: string }>;
  /** Starter skills to tick against each provider. */
  skills: readonly string[];
  /** Fields offered in the wizard; the ticked ones are created with the business. */
  fields: readonly SuggestedField[];
  /** Who the providers usually are, for the setup checklist ("doctors, therapists and nurses"). */
  providerExamples: string;
}

const week = (open: string, close: string, closed: readonly number[], overrides: Readonly<Record<number, [string, string]>> = {}): DayHours[] =>
  [1, 2, 3, 4, 5, 6, 7].map((weekday) =>
    closed.includes(weekday)
      ? { weekday, isClosed: true, openTime: null, closeTime: null }
      : { weekday, isClosed: false, openTime: overrides[weekday]?.[0] ?? open, closeTime: overrides[weekday]?.[1] ?? close },
  );

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

export const INDUSTRY_SETUP: Readonly<Record<Industry, IndustrySetup>> = {
  // A salon starts exactly as salons always have.
  salon: {
    providerExamples: 'stylists, barbers and therapists',
    featuresOff: [],
    hours: week('10:00', '20:00', [], { 7: ['10:00', '18:00'] }),
    slotMinutes: 15,
    bufferMinutes: 0,
    categories: [
      { name: 'Hair', color: '#8b5cf6' },
      { name: 'Skin', color: '#ec4899' },
      { name: 'Makeup', color: '#f43f5e' },
      { name: 'Massage', color: '#14b8a6' },
      { name: 'Nails', color: '#f59e0b' },
      { name: 'Spa', color: '#06b6d4' },
      { name: 'Grooming', color: '#3b82f6' },
      { name: 'Bridal', color: '#d946ef' },
      { name: 'Packages', color: '#64748b' },
    ],
    skills: ['Hair Artist', 'Senior Hair Artist', 'Hair Stylist', 'Colorist', 'Barber', 'Masseuse', 'Makeup Artist', 'Nail Artist', 'Skin Specialist', 'Facial Specialist'],
    fields: [
      { entity: 'client', label: 'Allergies or skin sensitivities', type: 'long_text', suggested: false },
      { entity: 'client', label: 'Hair type', type: 'choice', options: ['Straight', 'Wavy', 'Curly', 'Coily'], suggested: false },
    ],
  },
  clinic: {
    providerExamples: 'doctors, therapists and nurses',
    featuresOff: ['packages', 'memberships'],
    hours: week('09:00', '18:00', [7]),
    slotMinutes: 15,
    bufferMinutes: 5,
    categories: [
      { name: 'Consultations', color: '#0ea5e9' },
      { name: 'Follow-ups', color: '#14b8a6' },
      { name: 'Procedures', color: '#8b5cf6' },
      { name: 'Diagnostics', color: '#f59e0b' },
      { name: 'Therapy', color: '#ec4899' },
    ],
    skills: ['General medicine', 'Physiotherapy', 'Dentistry', 'Dermatology', 'Paediatrics', 'Nursing'],
    fields: [
      { entity: 'client', label: 'Allergies', type: 'long_text', suggested: true },
      { entity: 'client', label: 'Blood group', type: 'choice', options: BLOOD_GROUPS, suggested: true },
      { entity: 'client', label: 'Ongoing conditions', type: 'long_text', suggested: true },
      { entity: 'client', label: 'Emergency contact', type: 'text', suggested: false },
      { entity: 'appointment', label: 'Reason for visit', type: 'long_text', suggested: true },
      { entity: 'appointment', label: 'Referred by', type: 'text', suggested: false },
    ],
  },
  law_firm: {
    providerExamples: 'partners and associates',
    featuresOff: ['walk_ins', 'packages', 'memberships', 'offers'],
    hours: week('09:30', '18:30', [6, 7]),
    slotMinutes: 30,
    bufferMinutes: 15,
    categories: [
      { name: 'Consultations', color: '#0f766e' },
      { name: 'Litigation', color: '#b91c1c' },
      { name: 'Corporate', color: '#1d4ed8' },
      { name: 'Property', color: '#a16207' },
      { name: 'Family', color: '#7c3aed' },
    ],
    skills: ['Civil law', 'Criminal law', 'Corporate law', 'Property law', 'Family law', 'Tax law'],
    fields: [
      { entity: 'client', label: 'Company', type: 'text', suggested: true },
      { entity: 'client', label: 'Preferred contact', type: 'choice', options: ['Phone', 'Email', 'WhatsApp'], suggested: false },
      { entity: 'appointment', label: 'Matter number', type: 'text', suggested: true },
      { entity: 'appointment', label: 'Matter type', type: 'choice', options: ['Advice', 'Litigation', 'Contract', 'Other'], suggested: true },
      { entity: 'appointment', label: 'Other party', type: 'text', suggested: false },
    ],
  },
  consultancy: {
    providerExamples: 'consultants and coaches',
    featuresOff: ['walk_ins', 'memberships'],
    hours: week('09:00', '18:00', [6, 7]),
    slotMinutes: 30,
    bufferMinutes: 10,
    categories: [
      { name: 'Discovery calls', color: '#0ea5e9' },
      { name: 'Strategy', color: '#6d28d9' },
      { name: 'Workshops', color: '#f59e0b' },
      { name: 'Coaching', color: '#10b981' },
      { name: 'Reviews', color: '#64748b' },
    ],
    skills: ['Strategy', 'Finance', 'Marketing', 'Operations', 'Technology', 'People and HR'],
    fields: [
      { entity: 'client', label: 'Company', type: 'text', suggested: true },
      { entity: 'client', label: 'Role', type: 'text', suggested: false },
      { entity: 'appointment', label: 'Meeting link', type: 'text', suggested: true },
      { entity: 'appointment', label: 'Agenda', type: 'long_text', suggested: false },
    ],
  },
  general: {
    providerExamples: '',
    featuresOff: [],
    hours: week('09:00', '18:00', [7]),
    slotMinutes: 15,
    bufferMinutes: 0,
    categories: [
      { name: 'General', color: '#6d28d9' },
      { name: 'Consultations', color: '#0ea5e9' },
      { name: 'Follow-ups', color: '#14b8a6' },
    ],
    skills: ['General'],
    fields: [],
  },
};

export const WEEKDAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
