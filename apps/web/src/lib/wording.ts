import { wordingFor, type Wording } from '@salon/shared';
import { useMemo } from 'react';
import { useAuth } from './auth';

/** A breadcrumb label: fixed, or worked out from the business's words. */
export type Crumb = string | ((w: Wording) => string);

/** The words this business uses for clients, providers, services, resources and locations (see INDUSTRY_PRESETS). */
export function useWording(): Wording {
  const industry = useAuth().user?.organization?.industry;
  return useMemo(() => wordingFor(industry), [industry]);
}
