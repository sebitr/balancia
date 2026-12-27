import { useEffect } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { listenToGroup } from "@/lib/live/listen";
import type { LiveEntry } from "@/modules/live/entry-shape";
import {
  LiveGroupProvider,
  useJustAdded,
  useLiveEntries,
  useLiveSource,
} from "./live-group";

const { listen, stop } = vi.hoisted(() => ({
  listen: vi.fn<typeof listenToGroup>(),
  stop: vi.fn(),
}));
vi.mock("@/lib/live/listen", () => ({ listenToGroup: listen }));

const entry = (over: Partial<LiveEntry> = {}): LiveEntry => ({
  id: "e1",
  state: "adding",
  who: { id: "p1", name: "Grace" },
  entity: null,
  entityId: null,
  details: null,
  ttl: 60,
  ...over,
});

function Names() {
  const added = useJustAdded();
  return (
    <p data-testid="names">
      {useLiveEntries()
        .map(({ who, state }) => `${who.name} ${state}`)
        .join(", ")}
      {added && ` +${added.who.name}`}
    </p>
  );
}
const source: { publish?: ReturnType<typeof useLiveSource> } = {};
function Source() {
  const publish = useLiveSource();
  useEffect(() => {
    source.publish = publish;
  }, [publish]);
  return null;
}
const inGroup = (children: React.ReactNode, enabled = true) => (
  <LiveGroupProvider groupId="g1" enabled={enabled} sharing>
    {children}
  </LiveGroupProvider>
);
const names = () => screen.getByTestId("names").textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  listen.mockReturnValue(stop);
});
afterEach(() => vi.useRealTimers());

describe("who is adding or editing", () => {
  it("is asked for once, however many screens show it", () => {
    render(
      inGroup(
        <>
          <Names />
          <div>
            <LiveOther />
          </div>
        </>,
      ),
    );
    expect(listen).toHaveBeenCalledTimes(1);
    expect(listen.mock.lastCall![0]).toMatchObject({
      groupId: "g1",
      mark: null,
    });
    act(() => listen.mock.lastCall![0].onEntries!([entry()]));
    expect(names()).toBe("Grace adding");
  });

  it("comes from the page's own stream where there is one", () => {
    const { rerender } = render(
      inGroup([<Source key="s" />, <Names key="n" />]),
    );
    // Nothing is left open beside it.
    expect(listen.mock.calls.length).toBe(stop.mock.calls.length);
    act(() => source.publish!([entry()]));
    expect(names()).toBe("Grace adding");
    rerender(inGroup([<Names key="n" />]));
    expect(listen.mock.calls.length).toBe(stop.mock.calls.length + 1);
  });

  it("is not asked where nobody shows it, nor in a demo", () => {
    render(inGroup(null));
    render(inGroup(<Names />, false));
    expect(listen).not.toHaveBeenCalled();
  });

  it("is nobody outside a group", () => {
    render(<Names />);
    expect(names()).toBe("");
  });

  it("is forgotten when it has not been said again in time", () => {
    render(inGroup(<Names />));
    const tell = listen.mock.lastCall![0].onEntries!;
    act(() =>
      tell([
        entry({ ttl: 10 }),
        entry({ id: "e2", ttl: 40, who: { id: "p2", name: "Blaise" } }),
      ]),
    );
    act(() => void vi.advanceTimersByTime(11_000));
    expect(names()).toBe("Blaise adding");
    act(() => void vi.advanceTimersByTime(30_000));
    expect(names()).toBe("");
  });

  it("says for a moment that what was being added is in", () => {
    render(inGroup(<Names />));
    const tell = listen.mock.lastCall![0].onEntries!;
    act(() => tell([entry()]));
    act(() => tell([entry({ state: "saved", entityId: "x1" })]));
    expect(names()).toBe("Grace saved +Grace");
    act(() => void vi.advanceTimersByTime(3_100));
    expect(names()).toBe("Grace saved");
    // Said again on the next beat, it is no news.
    act(() => tell([entry({ state: "saved", entityId: "x1", ttl: 30 })]));
    expect(names()).toBe("Grace saved");
  });

  it("makes no fuss of a save this page never saw begin", () => {
    render(inGroup(<Names />));
    act(() => listen.mock.lastCall![0].onEntries!([entry({ state: "saved" })]));
    expect(names()).toBe("Grace saved");
  });
});

function LiveOther() {
  return <span>{useLiveEntries().length}</span>;
}
