import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { themeColorFor } from "@/modules/profile/surface";
import { followTheme } from "./browser-bar";

/**
 * jsdom takes no part in choosing which meta a browser listens to, so the rule
 * is applied here: the first in the document whose `media` matches. The two the
 * server writes follow the device, and either could be the one that matches.
 */
function colourOn(device: "light" | "dark"): string | undefined {
  return [
    ...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'),
  ].find((meta) => {
    const media = meta.getAttribute("media");
    return media === null || media.includes(device);
  })?.content;
}

const root = document.documentElement;
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
let stop = () => {};

beforeEach(() => {
  document.head.innerHTML = `
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="${themeColorFor("cream")}">
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="${themeColorFor("plum")}">`;
  root.className = "";
  root.removeAttribute("data-dark");
});

afterEach(() => stop());

describe("the browser's bar", () => {
  it("has the colour of the theme chosen here, whatever the device is on", () => {
    root.className = "light";
    stop = followTheme();
    expect(colourOn("dark")).toBe(themeColorFor("cream"));
  });

  it("changes with the theme", async () => {
    root.className = "light";
    stop = followTheme();
    root.className = "dark";
    await settled();
    expect(colourOn("light")).toBe(themeColorFor("plum"));
  });

  it("changes with the dark surface", async () => {
    root.className = "dark";
    stop = followTheme();
    root.setAttribute("data-dark", "midnight");
    await settled();
    expect(colourOn("light")).toBe(themeColorFor("midnight"));
  });

  it("goes back to the device's once nothing is following", () => {
    root.className = "light";
    followTheme()();
    expect(colourOn("dark")).toBe(themeColorFor("plum"));
    stop = () => {};
  });
});
