import { AGE_HEADER } from "./age";
import { BackupError } from "./errors";

/**
 * Lets an age file through and nothing else.
 *
 * What a restore reads comes from a server the destination's owner chose, and
 * what that server answers with need not be the file that was asked for:
 * rclone follows a redirect to wherever it points. Every backup Balancia writes
 * is an age file in its binary form, so anything that does not open with the
 * age header is not a backup, and none of it is passed on.
 *
 * Resolves once the header has been seen, so a caller can still refuse with an
 * ordinary error before anything is sent. From there on it is the source's own
 * pieces, pulled as the reader asks: nothing more is held than the pieces the
 * header arrived in. On a refusal the source is cancelled, which is what stops
 * the child process behind it.
 */
export async function onlyAgeFiles(
  source: ReadableStream<Uint8Array>,
): Promise<ReadableStream<Uint8Array>> {
  const header = new TextEncoder().encode(AGE_HEADER);
  const reader = source.getReader();
  const held: Uint8Array[] = [];
  const stop = () => reader.cancel().catch(() => {});
  const refusal = () =>
    new BackupError("unknown", "That file is not a backup.");

  let seen = 0;
  try {
    while (seen < header.length) {
      const { done, value } = await reader.read();
      if (done) throw refusal();
      const upTo = Math.min(value.length, header.length - seen);
      for (let i = 0; i < upTo; i += 1) {
        if (value[i] !== header[seen + i]) throw refusal();
      }
      seen += upTo;
      held.push(value);
    }
  } catch (error) {
    await stop();
    throw error;
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const first = held.shift();
      if (first) {
        controller.enqueue(first);
        return;
      }
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: stop,
  });
}
