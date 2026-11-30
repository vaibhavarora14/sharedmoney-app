export type ExportFileSystem = {
  cacheDirectory: string | null;
  deleteAsync: (uri: string, options?: { idempotent?: boolean }) => Promise<void>;
  moveAsync: (options: { from: string; to: string }) => Promise<void>;
};

/**
 * Gives a temp file its export name and returns the uri to share. Any failure
 * returns the temp uri. Nothing here can be a user cancel, and a file error
 * quotes the path, so a group called "Cancelled trip" would read as one.
 */
export async function moveToNamedFile(
  files: ExportFileSystem | null,
  tempUri: string,
  filename: string,
): Promise<string> {
  if (!files?.cacheDirectory) return tempUri;
  const namedUri = `${files.cacheDirectory}${filename}`;
  try {
    await files.deleteAsync(namedUri, { idempotent: true });
    await files.moveAsync({ from: tempUri, to: namedUri });
    return namedUri;
  } catch {
    return tempUri;
  }
}

export async function shareNamedFile(
  tempUri: string,
  filename: string,
  deps: {
    loadFiles: () => Promise<ExportFileSystem | null>;
    shareFile: (uri: string) => Promise<boolean>;
    shareFallback: (uri: string) => Promise<void>;
  },
): Promise<void> {
  const uri = await moveToNamedFile(await deps.loadFiles(), tempUri, filename);
  if (await deps.shareFile(uri)) return;
  await deps.shareFallback(uri);
}
