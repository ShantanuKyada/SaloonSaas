import { createHash } from 'node:crypto';
import {
  BRAND_IMAGE_KINDS,
  BRAND_IMAGE_MAX_BYTES,
  brandImageUploadSchema,
  businessBrandingSchema,
  cleanWording,
  INDUSTRY_PRESETS,
  isIndustry,
  type BrandImageKind,
  type BrandImageType,
} from '@salon/shared';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { requireOrgId } from '../../core/auth-context.js';
import { AppError, notFound } from '../../core/errors.js';
import { createRouter, FileResponse } from '../../core/router.js';
import { withSystem, type Tx } from '../../db/tenant.js';

// A business's own look and words: the words it changed from its industry's preset, its brand colour, light/dark
// default, and its logo and favicon. The images are stored in the database (no file storage to run) and served from a
// public address that carries the image's hash, so browsers keep them for good and a new upload gets a new address.

const branding = createRouter('/organization/branding', 'Business branding');

async function loadBranding(t: Tx, orgId: string) {
  const org = await t
    .selectFrom('organizations')
    .select(['industry', 'presetVersion', 'wording', 'themePrimary', 'themeMode', 'logoUrl', 'faviconUrl'])
    .where('id', '=', orgId)
    .executeTakeFirstOrThrow();
  return {
    industry: org.industry,
    industryLabel: isIndustry(org.industry) ? INDUSTRY_PRESETS[org.industry].label : org.industry,
    presetVersion: org.presetVersion,
    wording: cleanWording(org.wording),
    themePrimary: org.themePrimary,
    themeMode: org.themeMode,
    logoUrl: org.logoUrl,
    faviconUrl: org.faviconUrl,
  };
}

branding.get('/', { summary: 'The business’s words, colour, light/dark default, logo and favicon', permissions: ['settings.manage'] }, async ({ tx, auth }) =>
  tx((t) => loadBranding(t, requireOrgId(auth))),
);

branding.put('/', { summary: 'Change the business’s words, colour and light/dark default', permissions: ['settings.manage'], body: businessBrandingSchema, status: 200 }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const before = await loadBranding(t, orgId);
    await t
      .updateTable('organizations')
      .set({ wording: JSON.stringify(body.wording), themePrimary: body.themePrimary, themeMode: body.themeMode, updatedAt: new Date() })
      .where('id', '=', orgId)
      .execute();
    const after = await loadBranding(t, orgId);
    await audit(t, auth, {
      action: 'organization.branding_updated',
      entityType: 'organization',
      entityId: orgId,
      summary: 'Changed the business’s words or colours',
      before: { wording: JSON.stringify(before.wording), themePrimary: before.themePrimary, themeMode: before.themeMode },
      after: { wording: JSON.stringify(after.wording), themePrimary: after.themePrimary, themeMode: after.themeMode },
    });
    return after;
  }),
);

const kindParam = z.enum(BRAND_IMAGE_KINDS);
const KIND_WORDS: Record<BrandImageKind, string> = { logo: 'logo', favicon: 'browser tab icon' };

/** What the first bytes of each allowed image type look like: the upload must really be the type it says it is. */
function looksLike(contentType: BrandImageType, data: Buffer): boolean {
  switch (contentType) {
    case 'image/png':
      return data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg':
      return data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    case 'image/webp':
      return data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP';
  }
}

/** The public address of an uploaded image; the hash makes it a new address for every new image. */
export function brandAssetUrl(orgId: string, kind: BrandImageKind, sha256: string): string {
  return `/api/v1/public/brand-assets/${orgId}/${kind}/${sha256.slice(0, 16)}`;
}

const URL_COLUMN = { logo: 'logoUrl', favicon: 'faviconUrl' } as const;

/** Checks an upload really is a small PNG, JPEG or WebP image, and gives its bytes and hash. */
export function decodeBrandImage(upload: { contentType: BrandImageType; data: string }): { data: Buffer; sha256: string } {
  const data = Buffer.from(upload.data, 'base64');
  if (data.length === 0 || data.length > BRAND_IMAGE_MAX_BYTES) throw new AppError(400, 'VALIDATION_ERROR', 'The image must be 512 KB or smaller.');
  if (!looksLike(upload.contentType, data)) throw new AppError(400, 'VALIDATION_ERROR', 'That file is not a PNG, JPEG or WebP image.');
  return { data, sha256: createHash('sha256').update(data).digest('hex') };
}

/** Stores the business's logo or browser tab icon and points the business at its new address. */
export async function saveBrandImage(t: Tx, orgId: string, kind: BrandImageKind, contentType: BrandImageType, image: { data: Buffer; sha256: string }): Promise<string> {
  await t
    .insertInto('organizationAssets')
    .values({ organizationId: orgId, kind, contentType, data: image.data, sha256: image.sha256 })
    .onConflict((oc) => oc.columns(['organizationId', 'kind']).doUpdateSet({ contentType, data: image.data, sha256: image.sha256, updatedAt: new Date() }))
    .execute();
  const url = brandAssetUrl(orgId, kind, image.sha256);
  await t.updateTable('organizations').set({ [URL_COLUMN[kind]]: url, updatedAt: new Date() }).where('id', '=', orgId).execute();
  return url;
}

branding.put('/:kind', { summary: 'Upload the logo or the browser tab icon (PNG, JPEG or WebP, up to 512 KB)', permissions: ['settings.manage'], body: brandImageUploadSchema, status: 200 }, async ({ tx, auth, params, body }) => {
  const kind = kindParam.safeParse(params.kind);
  if (!kind.success) throw notFound('Image');
  const image = decodeBrandImage(body);
  return tx(async (t) => {
    const orgId = requireOrgId(auth);
    await saveBrandImage(t, orgId, kind.data, body.contentType, image);
    await audit(t, auth, { action: 'organization.branding_updated', entityType: 'organization', entityId: orgId, summary: `Uploaded a new ${KIND_WORDS[kind.data]}` });
    return loadBranding(t, orgId);
  });
});

branding.delete('/:kind', { summary: 'Remove the logo or the browser tab icon', permissions: ['settings.manage'], status: 200 }, async ({ tx, auth, params }) => {
  const kind = kindParam.safeParse(params.kind);
  if (!kind.success) throw notFound('Image');
  return tx(async (t) => {
    const orgId = requireOrgId(auth);
    await t.deleteFrom('organizationAssets').where('organizationId', '=', orgId).where('kind', '=', kind.data).execute();
    await t.updateTable('organizations').set({ [URL_COLUMN[kind.data]]: null, updatedAt: new Date() }).where('id', '=', orgId).execute();
    await audit(t, auth, { action: 'organization.branding_updated', entityType: 'organization', entityId: orgId, summary: `Removed the ${KIND_WORDS[kind.data]}` });
    return loadBranding(t, orgId);
  });
});

// ───────────── Public: the images themselves ─────────────
// Public because the logo shows on the sign-in-free booking pages and the favicon loads before anyone signs in.
const assets = createRouter('/public/brand-assets', 'Business branding');
const uuid = z.uuid();
const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

assets.get('/:orgId/:kind/:version', { summary: 'A business’s logo or browser tab icon', auth: 'public' }, async ({ params }) => {
  const kind = kindParam.safeParse(params.kind);
  if (!kind.success || !uuid.safeParse(params.orgId).success) throw notFound('Image');
  const asset = await withSystem((t) =>
    t.selectFrom('organizationAssets').select(['contentType', 'data', 'sha256']).where('organizationId', '=', params.orgId!).where('kind', '=', kind.data).executeTakeFirst(),
  );
  if (!asset) throw notFound('Image');
  // The address of the current image never changes, so browsers may keep it for good. An older address (a page
  // still open from before a new upload) gets the new image, kept only briefly.
  const current = params.version === asset.sha256.slice(0, 16);
  return new FileResponse(`${kind.data}.${EXTENSIONS[asset.contentType] ?? 'img'}`, asset.contentType, asset.data, {
    inline: true,
    cacheControl: current ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
  });
});

export const brandingRoutes = branding;
export const brandAssetRoutes = assets;
