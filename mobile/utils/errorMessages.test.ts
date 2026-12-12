import { assertEquals } from "jsr:@std/assert@1";
import { ApiError } from "../types/api.ts";
import { getUserFriendlyErrorMessage } from "./errorMessages.ts";

Deno.test("former-member settlement errors stay specific", () => {
  assertEquals(
    getUserFriendlyErrorMessage(new Error("Not an active group member")),
    "You are not an active member of that group, so the payment was not recorded.",
  );
});

Deno.test("partial settle-all copy is not rewritten as a generic server error", () => {
  const message = "Recorded 1 of 2 group payments, then one failed: Internal server error";
  assertEquals(getUserFriendlyErrorMessage(new Error(message)), message);
});

Deno.test("partial settle-all keeps earlier payments when a former member fails", () => {
  const message = "Recorded 1 of 2 group payments, then one failed: Not an active group member";
  assertEquals(getUserFriendlyErrorMessage(new Error(message)), message);
});

Deno.test("connect error codes keep specific copy while generic 500s still map cleanly", () => {
  assertEquals(
    getUserFriendlyErrorMessage(
      new ApiError("No SharedMoney account was found for this email yet.", {
        code: "NO_ACCOUNT_FOR_EMAIL",
        status: 404,
      }),
    ),
    "No SharedMoney account was found for this email yet.",
  );
  assertEquals(
    getUserFriendlyErrorMessage(
      new ApiError("Internal server error", {
        code: "INTERNAL_ERROR",
        status: 500,
      }),
    ),
    "A server error occurred. Please try again later.",
  );
});
