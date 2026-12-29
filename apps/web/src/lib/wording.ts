import { wordingFor, type Wording } from '@salon/shared';
import { useMemo } from 'react';
import { useAuth } from './auth';

/** A breadcrumb label: fixed, or worked out from the business's words. */
export type Crumb = string | ((w: Wording) => string);

/** The words this business uses for clients, providers, services, resources and locations: its industry's preset
 * (see INDUSTRY_PRESETS) with any words it changed itself. */
export function useWording(): Wording {
  const org = useAuth().user?.organization;
  const industry = org?.industry;
  const overrides = org?.wording;
  return useMemo(() => wordingFor(industry, overrides), [industry, overrides]);
}
