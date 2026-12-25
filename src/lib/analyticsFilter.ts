/* The last step before posthog-js sends an event (RC-557): an event not named
   here is dropped, and so is every property that could carry what someone made,
   typed or visited - URLs, titles, element text, person properties. */
import type { CaptureResult, Properties } from 'posthog-js'
import { allowedProperties } from '../../shared/analyticsAllowlist.ts'

const EVENTS = new Set(
  `$pageview $pageleave $identify $web_vitals $exception api_request_failed
  account_deleted account_email_change_requested account_name_changed account_password_changed account_photo_changed
  account_photo_removed account_signed_in account_signed_up agent_connection_opened agent_default_changed
  agent_effort_changed agent_key_created agent_key_revoked agent_model_changed agent_runner_picked
  automation_created automation_deleted automation_run_now automation_saved canvas_comment_created canvas_created
  canvas_deleted canvas_duplicated canvas_link_shared canvas_moved canvas_moved_to_folder canvas_published canvas_redo canvas_renamed
  canvas_undo canvas_unpublished chatgpt_connect_started chatgpt_connected chatgpt_connection_opened
  claude_connector_opened claude_extension_opened codex_connection_configured codex_desktop_setup_opened
  comment_emails_toggled community_canvas_copied community_viewed connect_ai_agent_chosen custom_agent_created_ui
  custom_font_added_from_computer custom_font_uploaded custom_provider_added custom_provider_edited
  element_comment_created element_comment_replied element_comment_resolved files_dropped files_pasted folder_created
  folder_deleted frame_created
  frame_duplicated frame_pasted frames_exported github_app_install_started github_repo_connected
  github_screens_found github_screens_imported github_star_prompt_closed github_star_prompt_shown group_created
  group_members_added
  home_prompt_submitted image_model_changed integration_connect_started integration_disconnected
  library_upsell_clicked library_upsell_dismissed library_upsell_shown login_no_account_found
  mcp_client_disconnected mistral_sub_connect_started model_account_connected model_account_disconnected model_account_toggled
  native_app_promo_clicked native_app_promo_dismissed page_imported paywall_shown pdf_imported png_copied
  prompt_bar_submitted prototype_interactions_saved prototype_played resident_limit_connect_clicked
  resident_limit_hit site_pages_discovered storybook_components_found storybook_import_started
  storybook_sync_started svg_imported sync_key_created text_formatted upgrade_opened vibe_connection_configured
  vibe_desktop_setup_opened webhook_created
  webhook_deleted webhook_secret_rotated website_imported workspace_checkout_started workspace_created
  workspace_deleted workspace_link_sharing_changed workspace_member_invited workspace_plan_activated
  workspace_portal_opened workspace_seats_changed`.split(/\s+/),
)

/* what posthog-js adds itself and needs to count people, sessions and devices */
const SDK_PROPERTIES = new Set(
  `token distinct_id $anon_distinct_id $device_id $user_id $session_id $window_id $pageview_id $insert_id $time
  $lib $lib_version $browser $browser_version $os $os_version $device_type $screen_height $screen_width
  $viewport_height $viewport_width $is_identified $process_person_profile $prev_pageview_duration
  $exception_level desktop_app desktop_app_version desktop_app_platform`.split(/\s+/),
)
const isSdkProperty = (name: string) => SDK_PROPERTIES.has(name) || /^\$web_vitals_[A-Z]+_value$/.test(name)

interface Frame {
  platform?: string
  filename?: string
  function?: string
  lineno?: number
  colno?: number
  in_app?: boolean
}
interface Exception {
  type?: string
  mechanism?: unknown
  stacktrace?: { type?: string; frames?: Frame[] }
}

const identifier = (value: string | undefined) => (value && /^[\w$.<>]{1,80}$/.test(value) ? value : undefined)

/* Where it broke, never what it said: a message can quote a frame or a field. */
const stackOnly = ({ type, mechanism, stacktrace }: Exception) => ({
  type: identifier(type) ?? 'Error',
  value: '',
  mechanism,
  stacktrace: stacktrace && {
    type: stacktrace.type,
    frames: stacktrace.frames?.map((frame) => ({
      platform: frame.platform,
      /* our own bundle only: any other address can be a page someone visited */
      filename: frame.filename?.startsWith(`${location.origin}/assets/`) ? frame.filename.split('?')[0] : undefined,
      function: identifier(frame.function),
      lineno: frame.lineno,
      colno: frame.colno,
      in_app: frame.in_app,
    })),
  },
})

export function sanitizeEvent(captured: CaptureResult | null): CaptureResult | null {
  if (!captured || !EVENTS.has(captured.event)) return null
  const { uuid, event, timestamp } = captured
  const properties: Properties = allowedProperties(captured.properties, isSdkProperty)
  const exceptions = captured.properties.$exception_list as Exception[] | undefined
  if (exceptions) properties.$exception_list = exceptions.map(stackOnly)
  /* $set and $set_once (email, name, first URL) are left behind */
  return { uuid, event, properties, timestamp }
}
