import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where somebody signed out is sent from a page that needs an account.
 *
 * The installed app opens on `/dashboard` for a guest as for anybody, so a
 * browser holding a guest seat goes to its groups. Everything else under this
 * layout is reached from a mail or a link meant for an account.
 */

const state = vi.hoisted(() => ({
  path: "/dashboard" as string | null,
  seats: 0,
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(to);
  }
}

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers(state.path ? { "x-balancia-path": state.path } : {}),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => null,
  getDeviceGuestSessions: async () => Array.from({ length: state.seats }),
}));
vi.mock("@/components/layout/app-shell", () => ({ AppShell: () => null }));
vi.mock("@/components/layout/known-groups", () => ({
  KnownGroupsOwner: () => null,
}));
vi.mock("@/components/layout/shell-actor", () => ({ userShellActor: vi.fn() }));
vi.mock("@/components/layout/narrow-window-cookie", () => ({
  readNarrowWindow: vi.fn(),
}));
vi.mock("@/components/layout/sidebar-cookie", () => ({
  readSidebarCollapsed: vi.fn(),
}));
vi.mock("@/components/offline/device-handover", () => ({
  DeviceHandover: () => null,
}));

const { default: AppLayout } = await import("./layout");

async function sentTo(): Promise<string> {
  try {
    await AppLayout({ children: null } as never);
  } catch (error) {
    if (error instanceof Redirected) return error.to;
    throw error;
  }
  return "nowhere";
}

beforeEach(() => {
  state.path = "/dashboard";
  state.seats = 0;
});

describe("somebody signed out", () => {
  it.each([1, 3])("goes to their groups with %i guest seat(s)", async (n) => {
    state.seats = n;
    expect(await sentTo()).toBe("/groups");
  });

  it("goes to sign in with none", async () => {
    expect(await sentTo()).toBe("/sign-in");
  });

  it.each(["/notifications", "/groups/new", "/share", null])(
    "goes to sign in from %s, guest seat or not",
    async (path) => {
      state.path = path;
      state.seats = 1;
      expect(await sentTo()).toBe("/sign-in");
    },
  );
});
