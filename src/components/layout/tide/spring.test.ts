import { describe, expect, it } from "vitest";
import { advanceSprings, createSpring, isAtRest, settleSpring } from "./spring";

const FRAME = 1 / 60;

describe("springs", () => {
  it("arrives at its target and comes to rest", () => {
    const spring = createSpring(0, 210, 24);
    spring.to = 100;
    expect(isAtRest(spring)).toBe(false);

    for (let frame = 0; frame < 120; frame += 1)
      advanceSprings([spring], FRAME);

    expect(isAtRest(spring)).toBe(true);
    expect(spring.x).toBeCloseTo(100, 1);
  });

  it("turns round mid-move without a jump", () => {
    const spring = createSpring(0, 210, 24);
    spring.to = 100;
    for (let frame = 0; frame < 6; frame += 1) advanceSprings([spring], FRAME);
    const before = spring.x;

    spring.to = 0;
    advanceSprings([spring], FRAME);

    expect(Math.abs(spring.x - before)).toBeLessThan(20);
    for (let frame = 0; frame < 120; frame += 1)
      advanceSprings([spring], FRAME);
    expect(spring.x).toBeCloseTo(0, 1);
  });

  it("stays stable when a frame arrives very late, even for the stiffest spring in use", () => {
    const spring = createSpring(100, 4200, 130);
    spring.to = 0;
    advanceSprings([spring], 30);
    expect(Math.abs(spring.x)).toBeLessThan(100);
  });

  it("settles at once when asked to", () => {
    const spring = createSpring(0, 210, 24);
    spring.to = 72;
    advanceSprings([spring], FRAME);
    settleSpring(spring);
    expect(spring).toMatchObject({ x: 72, v: 0 });
  });
});
