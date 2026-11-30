import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type ExportFileSystem, moveToNamedFile, shareNamedFile } from "./groupExportFile.ts";

const TEMP = "file:///cache/Print/ed1bd6d1.pdf";
const NAMED = "file:///cache/Summer-Vacation-2024.pdf";
const FILENAME = "Summer-Vacation-2024.pdf";

function fakeFiles(
  log: string[],
  overrides: Partial<ExportFileSystem> = {},
): ExportFileSystem {
  return {
    cacheDirectory: "file:///cache/",
    deleteAsync: (uri, options) => {
      log.push(`delete ${uri} idempotent=${options?.idempotent === true}`);
      return Promise.resolve();
    },
    moveAsync: ({ from, to }) => {
      log.push(`move ${from} ${to}`);
      return Promise.resolve();
    },
    ...overrides,
  };
}

function shareDeps(
  log: string[],
  files: ExportFileSystem | null,
  shareFile: () => Promise<boolean> = () => Promise.resolve(true),
) {
  return {
    loadFiles: () => Promise.resolve(files),
    shareFile: (uri: string) => {
      log.push(`share ${uri}`);
      return shareFile();
    },
    shareFallback: (uri: string) => {
      log.push(`fallback ${uri}`);
      return Promise.resolve();
    },
  };
}

Deno.test("pdf replaces an older export, moves to the group name, then shares it", async () => {
  const log: string[] = [];
  await shareNamedFile(TEMP, FILENAME, shareDeps(log, fakeFiles(log)));
  assertEquals(log, [
    `delete ${NAMED} idempotent=true`,
    `move ${TEMP} ${NAMED}`,
    `share ${NAMED}`,
  ]);
});

Deno.test("pdf share fallback gets the named file too", async () => {
  const log: string[] = [];
  await shareNamedFile(
    TEMP,
    FILENAME,
    shareDeps(log, fakeFiles(log), () => Promise.resolve(false)),
  );
  assertEquals(log.slice(-2), [`share ${NAMED}`, `fallback ${NAMED}`]);
});

Deno.test("pdf shares the temp file when the file system is missing", async () => {
  const log: string[] = [];
  await shareNamedFile(TEMP, FILENAME, shareDeps(log, null));
  assertEquals(log, [`share ${TEMP}`]);
});

Deno.test("pdf keeps the temp file when there is no cache directory", async () => {
  const log: string[] = [];
  const files = fakeFiles(log, { cacheDirectory: null });
  assertEquals(await moveToNamedFile(files, TEMP, FILENAME), TEMP);
  assertEquals(log, []);
});

Deno.test("pdf shares the temp file when the move or delete fails", async () => {
  // File errors quote the path, so this one must not be taken for a user cancel.
  const fail = () => Promise.reject(new Error("Cancelled-trip.pdf could not be moved"));
  for (const overrides of [{ moveAsync: fail }, { deleteAsync: fail }]) {
    const log: string[] = [];
    await shareNamedFile(TEMP, FILENAME, shareDeps(log, fakeFiles(log, overrides)));
    assertEquals(log.at(-1), `share ${TEMP}`);
  }
});

Deno.test("pdf cancel from the share sheet is not retried through the fallback", async () => {
  const log: string[] = [];
  const cancel = () => Promise.reject(new Error("User cancelled"));
  await assertRejects(
    () => shareNamedFile(TEMP, FILENAME, shareDeps(log, fakeFiles(log), cancel)),
    Error,
    "User cancelled",
  );
  assertEquals(log.at(-1), `share ${NAMED}`);
});
