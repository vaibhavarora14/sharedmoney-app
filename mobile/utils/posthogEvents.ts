/**
 * SharedMoney Production PostHog project (`563625`) — product event names.
 *
 * Use these for activation / retention funnels. Do not confuse with SEO landing
 * events in `web/src/analytics.ts` (`seo page viewed`, etc.).
 *
 * Activation sequence (signed-in users only; distinct_id = Supabase auth user id):
 * 1. `auth_succeeded` — after `$identify` on a new auth identity
 * 2. `group_created` OR `group_joined` — creator vs invitee path
 *    (optional `source: 'first_run'` when created from first-run onboarding)
 * 3. `expense_created` — expense create (NOT `expense_added`).
 *    A quick-settle debt is an expense, so it fires this event with
 *    `group_kind=direct` and `source=quick_settle`. A quick-settle payment does not.
 *    First-run onboarding passes `source: 'first_run'`. Expense saves include
 *    `split_type` (equal, unequal, shares or unknown), `payer_count` when known,
 *    and native `update_id`, `channel`, and `runtime_version` when available.
 *    Every failed expense mutation (create/edit/delete, network or server
 *    error, or Save blocked by form validation) and settlement mutation
 *    (settle_create/settle_edit/settle_delete) emits exactly one
 *    `expense_save_failed`
 *    with non-PII props only: `step` (`validate` | `request` | `edge_fn` |
 *    `db` | `response_parse`), `operation` (`create` | `edit` | `delete` |
 *    `settle_create` | `settle_edit` | `settle_delete`), `error_code`,
 *    `http_status`, `app_version`, `platform`, and optional expo-updates
 *    `update_id` / `is_embedded_launch` / `runtime_version`. Mutation hooks
 *    report from `onError` so callers (including undo and alert paths) do not
 *    add duplicate events. Never raw messages, details, names, amounts, or ids.
 *    Step mapping lives in `utils/expenseFailureAnalytics.ts`.
 * 4. `settlement_recorded` — settlement create
 *
 * First-run onboarding funnel (SP-22; signed-in zero-group users; enums/booleans only, no PII):
 * - `onboarding_step_viewed` / `onboarding_step_completed` — only `step` ('group' | 'expense').
 * - `first_run_onboarding_shown` — props: `platform`, `is_guest`
 * - `first_run_onboarding_skipped` — props: `step` (`'group'` | `'expense'`), `platform`
 * - `first_run_onboarding_completed` — fired when the first expense from this flow saves;
 *   props: `platform`, `is_guest`
 *
 * Do not invent `signup_completed`; auth_succeeded is the identity signal.
 * `auth_succeeded` props: `auth_provider`, `platform`, `is_new_user` (true when
 * Supabase `created_at` is within 10 minutes of `last_sign_in_at`, else now).
 *
 * Pre-auth sign-in funnel (anonymous until auth_succeeded; enums and booleans
 * only — never email, phone, name, token, or raw error text):
 * - `auth_screen_viewed` — once per AuthScreen mount, and again when `step` or
 *   sign-in/sign-up mode changes. Re-renders with the same step and mode do
 *   not refire. On iOS the first event waits until Apple availability is
 *   known. Props: `step` (`methods` | `email` | `phone` | `otp`), `mode`
 *   (`sign_in` | `sign_up`), `platform`, `whatsapp_enabled`, `apple_available`.
 * - `auth_method_selected` — tap Apple, Google, "Continue with email", or
 *   WhatsApp "Send code" (after the phone number validates). Props: `method`
 *   (`apple` | `google` | `email` | `whatsapp`), `mode`, `platform`.
 * - `auth_failed` — a provider or API failure already shown on AuthScreen
 *   (Google, Apple, email sign-in/sign-up, WhatsApp send/verify), and the
 *   non-cancel social failure path in AuthContext. Props: `method`,
 *   `reason_code`, `platform`. User cancels are classified as `cancelled` and
 *   are not captured. Apple profile-name update failures are not captured
 *   either, because sign-in still succeeds.
 *
 * `group_joined` props: `group_id`, `join_method` (`invite_link` | `email_invite`).
 * Fires on invite-link redeem status `joined`, and once for email invitations
 * accepted server-side at signup (client detects recently accepted rows).
 *
 * Invite growth loop (inviter side; never include raw invitee emails):
 * - `invite_link_created` — shareable link token minted
 * - `invite_link_shared` — system share sheet / clipboard copy of the link
 * - `member_invited` — email invite sent via participants invite API
 * - `invite_prompt_shown` — first-expense solo-group invite prompt displayed
 * - `invite_prompt_shared` — user shared from that prompt
 * - `invite_prompt_dismissed` — user dismissed that prompt
 *   Props: `group_id`, `platform`. Never token, email, name, or phone.
 *
 * Logged-out web invite landing (`/app/join/:token` shell). Never include the
 * token, group name, member names, balances, emails, or phone numbers:
 * - `invite_landing_viewed` — props: `source=invite_join`
 * - `invite_landing_cta_clicked` — props: `source=invite_join`,
 *   `cta` (`play` | `app_store` | `open_app` | `web_app`)
 *
 * Supporting: `mobile_app_opened`, `mobile_screen_viewed`, `group_archived`,
 * `group_unarchived`, `group_hidden_from_lists`, `group_updated`,
 * `group_list_scroll` (sampled FlatList perf), `group_list_page_loaded`,
 * `group_details_ready` (open latency; props: group_id, duration_ms,
 *   from_cache, cache_status hit|miss|partial),
 * `group_ledger_ready` (expense list first paint; props: group_id, duration_ms),
 * `groups_home_loaded` (home list rendered; props: duration_ms, group_count,
 *   from_cache; duration_ms is visit start → list commit),
 * `balance_breakdown_opened` (person row on group balances; no names or amounts),
 * `upi_pay_tapped` (settle Pay via UPI; never include VPA),
 * `upi_id_saved` (profile UPI ID saved; never include VPA),
 * `review_prompt_requested` (native in-app review API invoked; props:
 *   `platform`, `trigger` (`expense` | `settlement`), and
 *   `qualifying_expense_count` on the expense path),
 * `app_update_prompt_shown` (in-app update prompt displayed),
 * `app_update_started` (user chose Update and the store URL opened).
 */
export const ANALYTICS_EVENTS = {
  /** Invite handoff: source/reason enums and already_member boolean only. */
  INVITE_LINK_OPENED: "invite_link_opened",
  INVITE_AUTO_JOINED: "invite_auto_joined",
  INVITE_JOIN_FAILED: "invite_join_failed",
  /**
   * Invite claims a name. No names, amounts or contacts:
   * `group_id` on claimed only. A named link sent reuses invite_link_created /
   * invite_link_shared with invite_type `named_link`.
   */
  INVITE_CLAIM_SHOWN: "invite_claim_shown",
  INVITE_CLAIMED: "invite_claimed",
  INVITE_CLAIM_NOT_ME: "invite_claim_not_me",
  INVITE_CLAIM_LATER: "invite_claim_later",
  AUTH_SUCCEEDED: "auth_succeeded",
  /** Auth screen mount, and again when step or sign-in/sign-up mode changes. */
  AUTH_SCREEN_VIEWED: "auth_screen_viewed",
  /** Apple, Google, Continue with email, or WhatsApp send code. */
  AUTH_METHOD_SELECTED: "auth_method_selected",
  /** Provider/API auth failure. No PII. User cancels are not captured. */
  AUTH_FAILED: "auth_failed",
  /** Android Google browser dismissed. Session outcome is still unknown. */
  AUTH_BROWSER_DISMISSED: "auth_browser_dismissed",
  GROUP_CREATED: "group_created",
  GROUP_JOINED: "group_joined",
  EXPENSE_CREATED: "expense_created",
  /** One per failed expense or settlement mutation. Non-PII diagnostics only. */
  EXPENSE_SAVE_FAILED: "expense_save_failed",
  SETTLEMENT_RECORDED: "settlement_recorded",
  INVITE_LINK_CREATED: "invite_link_created",
  INVITE_LINK_SHARED: "invite_link_shared",
  MEMBER_INVITED: "member_invited",
  INVITE_LANDING_VIEWED: "invite_landing_viewed",
  INVITE_LANDING_CTA_CLICKED: "invite_landing_cta_clicked",
  /** First-expense prompt in a single-member group. Props: group_id, platform. */
  INVITE_PROMPT_SHOWN: "invite_prompt_shown",
  /** User shared the invite link from the first-expense prompt. */
  INVITE_PROMPT_SHARED: "invite_prompt_shared",
  /** User dismissed the first-expense invite prompt. */
  INVITE_PROMPT_DISMISSED: "invite_prompt_dismissed",
  MOBILE_APP_OPENED: "mobile_app_opened",
  MOBILE_SCREEN_VIEWED: "mobile_screen_viewed",
  GROUP_ARCHIVED: "group_archived",
  GROUP_UNARCHIVED: "group_unarchived",
  GROUP_HIDDEN_FROM_LISTS: "group_hidden_from_lists",
  GROUP_UPDATED: "group_updated",
  /** Sampled GroupDetails FlatList scroll perf (PII-safe counts only). */
  GROUP_LIST_SCROLL: "group_list_scroll",
  /** GroupDetails infinite-query page append timing. */
  GROUP_LIST_PAGE_LOADED: "group_list_page_loaded",
  /** Group details critical path ready (details + balances/stats). */
  GROUP_DETAILS_READY: "group_details_ready",
  /** Expense list first rendered after opening a group. */
  GROUP_LEDGER_READY: "group_ledger_ready",
  /** Groups home list ready (after cold/warm paint). */
  GROUPS_HOME_LOADED: "groups_home_loaded",
  /** Settle modal Pay via UPI tapped (deep link or desktop copy). No VPA. */
  UPI_PAY_TAPPED: "upi_pay_tapped",
  /** Profile UPI ID saved successfully. No VPA in properties. */
  UPI_ID_SAVED: "upi_id_saved",
  /** Native StoreReview.requestReview invoked (OS may still throttle UI). Props: platform, trigger. */
  REVIEW_PROMPT_REQUESTED: "review_prompt_requested",
  /** Update prompt shown after a store lookup found a newer listing. */
  APP_UPDATE_PROMPT_SHOWN: "app_update_prompt_shown",
  /** User accepted the update prompt and the store URL was opened. */
  APP_UPDATE_STARTED: "app_update_started",
  /** Home settle sheet opened. source: home_header | home_empty */
  QUICK_SETTLE_OPENED: "quick_settle_opened",
  /** Person balance row opened to show expenses/payments. No names or amounts. */
  BALANCE_BREAKDOWN_OPENED: "balance_breakdown_opened",
  /** A direct payment or debt was saved. Amounts are never included. */
  QUICK_SETTLE_RECORDED: "quick_settle_recorded",
  /** Existing group balances were offered before a direct record. */
  QUICK_SETTLE_GROUP_DEBTS_OFFERED: "quick_settle_group_debts_offered",
  QUICK_SETTLE_UNDONE: "quick_settle_undone",
  /** Plain-text share in v1. kind becomes link when #325 ships. */
  QUICK_SETTLE_LINK_SHARED: "quick_settle_link_shared",
  /** Anonymous session created. Props: platform. */
  GUEST_STARTED: "guest_started",
  /** "Try it without an account" was visible on a sign-in screen. Props: platform. */
  GUEST_ENTRY_SHOWN: "guest_entry_shown",
  /** It was tapped. Props: platform. */
  GUEST_START_TAPPED: "guest_start_tapped",
  /** The start failed. Props: platform, reason_code (guestStart error code). No messages or ids. */
  GUEST_START_FAILED: "guest_start_failed",
  /** Sign-in sheet opened. Props: trigger, action. No names. */
  GUEST_SIGNIN_PROMPT_SHOWN: "guest_signin_prompt_shown",
  /** Guest chose a sign-in method. Props: method. */
  GUEST_SIGNIN_STARTED: "guest_signin_started",
  /** Guest became a permanent account. Props: method, path (link | merge). */
  GUEST_CONVERTED: "guest_converted",
  /** Conflict merge failed. Props: reason_code. No messages or ids. */
  GUEST_MERGE_FAILED: "guest_merge_failed",
  /** Server purge deleted an inactive guest. Not emitted while cleanup is off. */
  GUEST_EXPIRED: "guest_expired",
  /** First-run empty-user onboarding step 1 displayed. Props: platform, is_guest. */
  FIRST_RUN_ONBOARDING_SHOWN: "first_run_onboarding_shown",
  ONBOARDING_STEP_VIEWED: "onboarding_step_viewed",
  ONBOARDING_STEP_COMPLETED: "onboarding_step_completed",
  /** First-run onboarding skipped. Props: step ('group' | 'expense'), platform. */
  FIRST_RUN_ONBOARDING_SKIPPED: "first_run_onboarding_skipped",
  /** First-run onboarding completed when the first expense saves. Props: platform, is_guest. */
  FIRST_RUN_ONBOARDING_COMPLETED: "first_run_onboarding_completed",
} as const;

export type AnalyticsEventName =
  (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS];
