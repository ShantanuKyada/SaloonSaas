import { DEFAULT_TEMPLATES } from '@salon/shared';
import type { Tx } from '../../db/tenant.js';

/**
 * Makes sure a salon has every default message template. Salons created before a message existed get it here, with its
 * default wording and on/off state; nothing already there is touched, so edits and switches are never overwritten.
 */
export async function ensureDefaultTemplates(tx: Tx, orgId: string): Promise<void> {
  await tx
    .insertInto('notificationTemplates')
    .values(
      DEFAULT_TEMPLATES.map((t) => ({
        organizationId: orgId,
        eventType: t.eventType,
        channel: t.channel,
        name: t.name,
        subject: t.subject,
        body: t.body,
        isActive: t.isActive,
      })),
    )
    .onConflict((oc) => oc.columns(['organizationId', 'eventType', 'channel']).doNothing())
    .execute();
}
