/* What an analytics event may carry, for the browser and the server alike
   (RC-557): counts, flags, ids and short labels under known names. Anything
   else is dropped, so a new property is added here on purpose or not sent. */

const ALLOWED = new Set(
  `build agent agent_client agent_client_version agents aspect attachments attempts billed_to by_rule canvas_id canvases
  category cleared client command component_count count created deleted destination drafts effort enabled
  error_component events example failed_count feedback_id first_tool flow frame_count frames_not_run frames_ok
  frames_on_page framework images imported_count interval into kind length method model ms nested omitted on outcome
  page_complete page_count pages pending plan_required platform policy provider published queued_count quality
  rejected_count removed requested_count reviewer role route rows ruleset runner scope screen_count seats skipped source
  status steps surface sync target targets theme_count tool top truncated updated vectors via workspace workspaceId`.split(
    /\s+/,
  ),
)

/* free text by another name: an email or a URL never passes, whatever it is called */
const isLabel = (value: unknown) =>
  value === null ||
  typeof value === 'number' ||
  typeof value === 'boolean' ||
  (typeof value === 'string' && value.length <= 100 && !value.includes('@') && !value.includes('://'))

const isAllowedValue = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.every(isLabel)
  if (value && typeof value === 'object') return Object.values(value).every((v) => typeof v === 'number')
  return isLabel(value)
}

export function allowedProperties(
  properties: Record<string, unknown>,
  alsoAllowed: (name: string) => boolean = () => false,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties).filter(
      ([name, value]) => alsoAllowed(name) || (ALLOWED.has(name) && isAllowedValue(value)),
    ),
  )
}
