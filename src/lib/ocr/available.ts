import { probeOcrAvailable } from "./config";

/*
 * Whether a receipt can be read on this device, and nothing about how.
 *
 * Apart from the reader because the entry form asks this every time it opens,
 * to decide whether to offer a scan at all, while the reader is fetched only
 * for a receipt. Keep the imports here as short as they are.
 */

/** Whether this browser could run the scanner at all. */
export function isScanningSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof Worker !== "undefined" &&
    typeof WebAssembly !== "undefined" &&
    typeof createImageBitmap === "function"
  );
}

/**
 * Whether the on-device reader could run here: the browser supports it and
 * the operator installed the models.
 */
export async function isLocalReadingAvailable(
  localEnabled: boolean,
): Promise<boolean> {
  if (!localEnabled || !isScanningSupported()) return false;
  return probeOcrAvailable();
}
