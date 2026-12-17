import { createErrorResponse, handleError } from "../_shared/error-handler.ts";
import { createSuccessResponse } from "../_shared/response.ts";
import {
  type LoadMyActivityResult,
  loadMyActivityFeed,
  type MyActivityQuery,
  parseMyActivityQuery,
} from "./load-my-activity.ts";

export type MyActivityLoader = (query: MyActivityQuery) => Promise<LoadMyActivityResult>;

/** GET /activity without group_id: ?limit=&before=<cursor>&kind=all|bills|payments */
export async function handleMyActivityRequest(
  params: URLSearchParams,
  load: MyActivityLoader,
  req?: Request,
): Promise<Response> {
  const parsed = parseMyActivityQuery(params);
  if (!parsed.ok) {
    return createErrorResponse(400, parsed.message, "VALIDATION_ERROR", undefined, req);
  }
  const loaded = await load(parsed.query);
  switch (loaded.kind) {
    case "ok":
      return createSuccessResponse(loaded.body, 200, 0, req);
    case "unavailable":
      return createErrorResponse(
        503,
        "Activity across groups is not available yet",
        "NOT_AVAILABLE",
        undefined,
        req,
      );
    case "error":
      return handleError(loaded.error, loaded.context, req);
    default: {
      const _never: never = loaded;
      return handleError(new Error(String(_never)), "my activity handler", req);
    }
  }
}

export function myActivityLoader(
  supabase: Parameters<typeof loadMyActivityFeed>[0],
  user: { id: string; email: string | null },
): MyActivityLoader {
  return (query) => loadMyActivityFeed(supabase, user, query);
}
