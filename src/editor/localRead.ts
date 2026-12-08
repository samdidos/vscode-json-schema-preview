// S01-SR-12 — reading a local file a document merely names (a `$schema` or a
// `$ref`), without opening the door to a file that is not one. A path written
// into a workspace file is content, not a choice the user made: a device
// (`/dev/zero`) would be read until memory runs out, and opening a named pipe
// for reading blocks until a writer appears. So the file is opened without
// blocking and read only when that descriptor is a regular file under the cap.
import * as fs from 'fs';

/** The largest schema document read from a path a document names. */
export const MAX_REFERENCED_FILE_BYTES = 16 * 1024 * 1024;

/** Open for reading without waiting on a pipe (O_NONBLOCK does not exist on Windows). */
const OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);

function refusal(file: string, stat: fs.Stats): Error | undefined {
  if (!stat.isFile()) { return new Error(`${file} is not a regular file`); }
  if (stat.size > MAX_REFERENCED_FILE_BYTES) {
    return new Error(`${file} is larger than ${MAX_REFERENCED_FILE_BYTES / (1024 * 1024)} MiB`);
  }
  return undefined;
}

/**
 * The text of the regular file at `file` and its modification time, read
 * through one descriptor (so the file checked is the file read). Throws for
 * anything else, and for a file over the cap.
 */
export function readRegularFileSync(file: string): { text: string; mtimeMs: number } {
  const fd = fs.openSync(file, OPEN_FLAGS);
  try {
    const stat = fs.fstatSync(fd);
    const refused = refusal(file, stat);
    if (refused) { throw refused; }
    return { text: fs.readFileSync(fd, 'utf-8'), mtimeMs: stat.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
}

/** The text of the regular file at `file`; throws for anything else, and over the cap. */
export async function readRegularFile(file: string): Promise<string> {
  const handle = await fs.promises.open(file, OPEN_FLAGS);
  try {
    const refused = refusal(file, await handle.stat());
    if (refused) { throw refused; }
    return await handle.readFile('utf-8');
  } finally {
    await handle.close();
  }
}
