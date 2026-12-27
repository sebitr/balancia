import { createHash } from "node:crypto";

/**
 * The key Next names server actions with, the same for every build.
 *
 * Each action goes to the browser as a hash, and Next salts that hash with an
 * encryption key it makes up when it has no earlier build to take one from,
 * which is how every published image is built. So every release renamed every
 * action, and with them every script that mentions one: two small pull requests
 * had each phone fetch 59 files again, 606 kB, where with a steady key it is 8
 * files and 59 kB. The service worker keeps all of them on the device, so that
 * is what a release cost everybody who uses the app.
 *
 * It being written here gives nothing away. What Next encrypts with it is the
 * variables an action closes over, and only an action written inside a
 * component closes over any. There are none, and `action-ids.test.ts` fails
 * on the first. Who may run an action was never the name's to decide: each
 * one checks for itself.
 *
 * An operator's own `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is left alone. Next
 * reads it from the environment and has no setting for it, which is why this
 * is assigned rather than configured.
 */
export function keepActionIds(): void {
  process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY ||= createHash("sha256")
    .update("balancia server action ids")
    .digest("base64");
}
