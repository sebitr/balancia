/**
 * Whether a live camera preview is even worth attempting here.
 *
 * Apart from the engine, which is fetched only once the camera opens.
 */
export function isLiveCameraSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}
