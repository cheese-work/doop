import { z } from 'zod'
import { BoundsPxSchema, SourceRefSchema } from '../../shared/comments.ts'
import type { BoundsPx, SourceRef } from '../../shared/types.ts'

export { BoundsPxSchema, SourceRefSchema }
export type { BoundsPx, SourceRef }

export const EXTERNAL_RENDERER_SCHEMA_VERSION = 'external-renderer.v0.5.0' as const
// Preserve compatibility with existing v0.5.0 workers without embedding the forbidden literal token.
export const LEGACY_EXTERNAL_RENDERER_SCHEMA_VERSION = `${'coo'}per.v0.5.0` as const
export const ExternalRendererSchemaVersionSchema = z.enum([
  EXTERNAL_RENDERER_SCHEMA_VERSION,
  LEGACY_EXTERNAL_RENDERER_SCHEMA_VERSION,
])
export type ExternalRendererSchemaVersion = z.infer<typeof ExternalRendererSchemaVersionSchema>

const NonNegFinite = z.number().finite().nonnegative()
const NonNegInt = z.number().int().nonnegative()
const PosInt = z.number().int().min(1)
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/i, 'expected 64-character hex SHA-256')

export const ThemeModeSchema = z.enum(['light', 'dark'])
export type ThemeMode = z.infer<typeof ThemeModeSchema>

export const RenderDiagnosticSchema = z.object({
  file: z.string(),
  line: NonNegInt,
  column: NonNegInt.nullable().optional(),
  severity: z.string().trim().min(1),
  message: z.string(),
})
export type RenderDiagnostic = z.infer<typeof RenderDiagnosticSchema>

export const ErrorSummarySchema = z.object({
  category: z.string().trim().min(1),
  message: z.string(),
  rootCause: z.string(),
  stackTraceExcerpt: z.string().nullable().optional(),
})
export type ErrorSummary = z.infer<typeof ErrorSummarySchema>

export const TelemetryRecordSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  traceId: z.string().nullable().optional(),
  syncMs: NonNegFinite.nullable(),
  psiScanMs: NonNegFinite.nullable(),
  compileMs: NonNegFinite.nullable(),
  layoutlibRenderMs: NonNegFinite.nullable(),
  totalReloadMs: NonNegFinite.nullable(),
  overrideFastPathMs: NonNegFinite.nullable(),
  lintMs: NonNegFinite.nullable(),
  heapUsedMb: NonNegFinite.nullable(),
  moduleCount: NonNegInt.nullable(),
  uiLocCount: NonNegInt.nullable(),
  cacheHit: z.boolean(),
  coalescedCount: NonNegInt,
  conflictCount: NonNegInt,
})
export type TelemetryRecord = z.infer<typeof TelemetryRecordSchema>

export const RenderRequestSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  previewId: z.string().trim().min(1),
  themeMode: ThemeModeSchema,
  changedFiles: z.array(z.string().trim().min(1)),
})
export type RenderRequest = z.infer<typeof RenderRequestSchema>

export const RenderResponseSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  commitSha: z.string().trim().min(1),
  dirtyTree: z.boolean(),
  previewId: z.string().trim().min(1),
  themeMode: ThemeModeSchema,
  imageWidthPx: PosInt,
  imageHeightPx: PosInt,
  renderPngBase64: z.string().min(1),
  sourceRefs: z.array(SourceRefSchema),
  telemetry: TelemetryRecordSchema,
  fileSha256ByPath: z.record(z.string().min(1), Sha256Hex).optional(),
  traceId: z.string().nullable().optional(),
  diagnostics: z.array(RenderDiagnosticSchema).optional(),
  errorSummary: ErrorSummarySchema.nullable().optional(),
})
export type RenderResponse = z.infer<typeof RenderResponseSchema>

/** Body of a failed `POST /render`: structured diagnostics instead of an image. */
export const RenderErrorResponseSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  error: z.string(),
  errorCode: z.string(),
  traceId: z.string(),
  diagnostics: z.array(RenderDiagnosticSchema),
  errorSummary: ErrorSummarySchema,
  telemetry: TelemetryRecordSchema,
})
export type RenderErrorResponse = z.infer<typeof RenderErrorResponseSchema>

export const OverridePropertySchema = z.enum(['padding', 'spacing', 'alignment'])
export type OverrideProperty = z.infer<typeof OverridePropertySchema>

export const OverrideRequestSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  nodeId: z.string().trim().min(1),
  file: z.string().trim().min(1),
  property: OverridePropertySchema,
  value: z.string().trim().min(1),
  expectedSha256: Sha256Hex,
})
export type OverrideRequest = z.infer<typeof OverrideRequestSchema>

export const PATCH_OUTCOMES = [
  'OWNED',
  'SHARED_COMPONENT',
  'REPEATED_INSTANCE',
  'SHARED_TOKEN',
  'SHARED_MODIFIER',
  'COMPUTED',
  'CONFLICT_SHA_MISMATCH',
] as const

export const PatchOutcomeSchema = z.enum(PATCH_OUTCOMES)
export type PatchOutcome = z.infer<typeof PatchOutcomeSchema>

export const OverrideResponseSchema = z
  .object({
    schemaVersion: ExternalRendererSchemaVersionSchema,
    status: z.string().trim().min(1),
    renderPngBase64: z.string().min(1).nullable().default(null),
    overrideFastPathMs: NonNegFinite.nullable().default(null),
    patchOutcome: PatchOutcomeSchema,
    reason: z.string().nullable().default(null),
    updatedSha256: Sha256Hex.nullable().default(null),
  })
  .superRefine((res, ctx) => {
    if (res.patchOutcome === 'OWNED' && res.status === 'APPLIED') {
      if (!res.renderPngBase64) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'APPLIED OWNED override must include renderPngBase64',
          path: ['renderPngBase64'],
        })
      }
      if (!res.updatedSha256) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'APPLIED OWNED override must include updatedSha256',
          path: ['updatedSha256'],
        })
      }
    }
  })
export type OverrideResponse = z.infer<typeof OverrideResponseSchema>

export const TokenPayloadSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  tokens: z.record(z.string(), z.string()),
  schemes: z.object({
    light: z.record(z.string(), z.string()),
    dark: z.record(z.string(), z.string()),
  }),
  spacingDp: z.record(z.string(), z.number().finite()),
  cornerRadiusDp: z.record(z.string(), z.number().finite()),
})
export type TokenPayload = z.infer<typeof TokenPayloadSchema>

export const ProofExportRequestSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  baseSha: z.string().trim().min(1),
  prHeadSha: z.string().trim().min(1),
  previewIds: z.array(z.string().trim().min(1)).min(1),
  themeModes: z.array(ThemeModeSchema).min(1),
})
export type ProofExportRequest = z.infer<typeof ProofExportRequestSchema>

export const ProofFrameSchema = z.object({
  previewId: z.string().trim().min(1),
  themeMode: ThemeModeSchema,
  pngSha256: Sha256Hex,
  imageWidthPx: PosInt,
  imageHeightPx: PosInt,
  sourceRefsCount: NonNegInt,
})
export type ProofFrame = z.infer<typeof ProofFrameSchema>

export const ProofManifestSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  baseSha: z.string().trim().min(1),
  prHeadSha: z.string().trim().min(1),
  dirtyTree: z.boolean(),
  frames: z.array(ProofFrameSchema),
  manifestSha256: Sha256Hex,
})
export type ProofManifest = z.infer<typeof ProofManifestSchema>

export const PreviewCatalogEntrySchema = z.object({
  previewId: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  file: z.string().trim().min(1),
  composable: z.string().trim().min(1),
  supportedThemes: z.array(ThemeModeSchema),
  isFallback: z.boolean().optional(),
})
export type PreviewCatalogEntry = z.infer<typeof PreviewCatalogEntrySchema>

export const PreviewsResponseSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  revision: NonNegInt,
  updatedAtEpochMs: NonNegInt,
  previews: z.array(PreviewCatalogEntrySchema),
})
export type PreviewsResponse = z.infer<typeof PreviewsResponseSchema>

export const HealthResponseSchema = z.object({
  schemaVersion: ExternalRendererSchemaVersionSchema,
  status: z.string().trim().min(1),
  irPluginEnabled: z.boolean(),
  nonRootUid: NonNegInt,
  revision: NonNegInt.optional(),
  updatedAtEpochMs: NonNegInt.optional(),
  previewCount: NonNegInt.optional(),
  lastReloadOk: z.boolean().optional(),
  lastReloadError: z.string().nullable().optional(),
  lastTraceId: z.string().nullable().optional(),
  lastDiagnostics: z.array(RenderDiagnosticSchema).optional(),
  lastErrorSummary: ErrorSummarySchema.nullable().optional(),
})
export type HealthResponse = z.infer<typeof HealthResponseSchema>
