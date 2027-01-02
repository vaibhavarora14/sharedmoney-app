// Unit tests for the loopback-only guard used by the guest start real-stack tests (#817).
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  assertLoopbackUrls,
  isLoopbackUrl,
} from "./guest_start_local_guard.ts";

Deno.test("loopback URLs are accepted", () => {
  for (
    const url of [
      "postgres://postgres:pw@127.0.0.1:54322/postgres",
      "postgresql://user@localhost/db",
      "postgres://u:p%40x@127.0.0.1:5432/db",
      "http://127.0.0.1:55400",
      "http://LOCALHOST:9999/auth/v1",
    ]
  ) assert(isLoopbackUrl(url), url);
});

Deno.test("non-loopback, malformed and host-override URLs are refused", () => {
  for (
    const url of [
      "postgres://u:p@db.example.supabase.co:5432/postgres",
      "postgres://u:p@10.0.0.5/db",
      "postgres://u:p@127.0.0.1.example.com/db",
      "postgres://u:p@localhost/db?host=/var/run/postgresql",
      "postgres://u:p@localhost/db?hostaddr=10.0.0.5",
      "postgres://u:a@b,evil.test@localhost/db",
      "postgres://u:a@evil.test@localhost/db",
      "postgres://u:p@localhost:1,10.0.0.5:2/db",
      "postgres://u:p@[::1]:5432/db",
      "https://example.com",
      "not a url",
    ]
  ) assertEquals(isLoopbackUrl(url), false, url);
});

Deno.test("assertLoopbackUrls skips empty values and names only the variable", () => {
  assertLoopbackUrls({ A: "", B: "http://127.0.0.1:1" });
  const secret = "postgres://u:s3cret@db.example.com/x";
  const err = assertThrows(() =>
    assertLoopbackUrls({ GUEST_START_RACE_DB_URL: secret })
  );
  assert(err instanceof Error);
  assert(err.message.includes("GUEST_START_RACE_DB_URL"));
  assert(
    !err.message.includes("s3cret") && !err.message.includes("example.com"),
  );
});
