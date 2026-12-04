import { createExceptionBurstLimiter, sanitizePostHogEvent, sanitizePostHogUrl } from "./posthogPrivacy";
import { resolvePostHogEnvConfig, POSTHOG_WEB_REPLAY_OPTIONS } from "./posthogConfig";

type WebPostHog = typeof import("posthog-js").default;

const exceptionLimiter = createExceptionBurstLimiter({
  dedupWindowMs: 10_000,
  maxExceptionsPerWindow: 10,
  rateWindowMs: 60_000,
});

let client: WebPostHog | null = null;
let initialization: Promise<WebPostHog | null> | null = null;
let desiredDistinctId: string | null = null;
let desiredIsIdentified = false;
let desiredReplayActive = false;
let appliedDistinctId: string | null = null;
let appliedIsIdentified = false;
let appliedReplayActive = false;

function applyIdentity(posthog: WebPostHog): void {
  const distinctId = desiredDistinctId;
  if (!distinctId) return;

  const currentDistinctId = posthog.get_distinct_id();
  if (currentDistinctId !== distinctId || (desiredIsIdentified && !appliedIsIdentified)) {
    if (desiredIsIdentified) {
      // No person properties: the auth UUID is the sole identified value.
      posthog.identify(distinctId);
      appliedIsIdentified = true;
    } else {
      posthog.reset({
        bootstrap: { distinctID: distinctId, isIdentifiedID: false },
      });
      appliedIsIdentified = false;
      appliedReplayActive = false;
    }
  }
  appliedDistinctId = distinctId;
}

function reconcileRecording(posthog: WebPostHog): void {
  if (desiredReplayActive === appliedReplayActive) return;

  try {
    if (desiredReplayActive) {
      posthog.startSessionRecording();
    } else {
      posthog.stopSessionRecording();
    }
    appliedReplayActive = desiredReplayActive;
  } catch {
    // A replay API can be unavailable in an older web bundle; leave the app live.
    appliedReplayActive = false;
  }
}

function reconcile(posthog: WebPostHog): void {
  applyIdentity(posthog);
  reconcileRecording(posthog);
}

function getClient(): Promise<WebPostHog | null> {
  if (client) return Promise.resolve(client);
  if (initialization) return initialization;

  const env = resolvePostHogEnvConfig();
  if (!env.enabled || !env.key) return Promise.resolve(null);

  initialization = import("posthog-js")
    .then(({ default: posthog }) => {
      const instance = posthog.init(env.key!, {
        ...POSTHOG_WEB_REPLAY_OPTIONS,
        api_host: env.host,
        bootstrap: desiredDistinctId
          ? {
              distinctID: desiredDistinctId,
              isIdentifiedID: desiredIsIdentified,
            }
          : undefined,
        session_recording: {
          ...POSTHOG_WEB_REPLAY_OPTIONS.session_recording,
          maskCapturedNetworkRequestFn: (request) => {
            if (typeof request.name !== "string") return request;
            return {
              ...request,
              name: sanitizePostHogUrl(request.name),
              requestHeaders: undefined,
              requestBody: undefined,
              responseHeaders: undefined,
              responseBody: undefined,
            };
          },
        },
        before_send: (event) =>
          sanitizePostHogEvent(event, { exceptionLimiter }),
      });
      client = instance;
      appliedDistinctId = desiredDistinctId;
      appliedIsIdentified = desiredIsIdentified;
      reconcile(instance);
      return instance;
    })
    .catch(() => {
      initialization = null;
      return null;
    });

  return initialization;
}

export function syncWebReplayIdentity(
  distinctId: string,
  isIdentified: boolean,
): void {
  if (!distinctId) return;
  desiredDistinctId = distinctId;
  desiredIsIdentified = isIdentified;
  void getClient().then((posthog) => {
    if (posthog) reconcile(posthog);
  });
}

export function setWebReplayActive(active: boolean): void {
  desiredReplayActive = active;
  void getClient().then((posthog) => {
    if (posthog) reconcile(posthog);
  });
}

export function aliasWebReplayUser(previousUserId: string): void {
  if (!previousUserId) return;
  void getClient().then((posthog) => {
    if (!posthog) return;
    try {
      posthog.alias(previousUserId);
    } catch {
      // Alias tracking is supplemental; an unavailable API must not affect app flows.
    }
  });
}
