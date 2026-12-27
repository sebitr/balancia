import "server-only";

import { getEnv } from "@/lib/env";
import { resolveAccentColor } from "@/i18n/preferences";
import type { ShellActor } from "./user-menu";

/** Who the shell's account control is for, with what its panel shows. */
export async function userShellActor(user: {
  name: string;
  email: string;
}): Promise<ShellActor> {
  return {
    label: user.name,
    isGuest: false,
    account: {
      email: user.email,
      accent: await resolveAccentColor(),
      demo: getEnv().DEMO_MODE,
    },
  };
}
