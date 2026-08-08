import { describe, it, expect, expectTypeOf } from "vitest";
import {
  tokens,
  toCss,
  DEFAULT_STOPS,
  type OklchColor,
  type TokenSet,
  type TokensOptions,
} from "./index.js";

describe("input handling", () => {
  it("accepts a single hex string", () => {
    const css = tokens("#3b82f6");
    expect(css).toContain(":root {");
    expect(css).toContain("--color-500:");
  });

  it("normalizes black, white, and shorthand hex exactly", () => {
    const black = tokens("#000", { raw: true, precision: 6 });
    const white = tokens("#ffffff", { raw: true, precision: 6 });
    const short = tokens("#abc", { raw: true, precision: 6 });
    const long = tokens("#aabbcc", { raw: true, precision: 6 });

    expect(black.colors.color.base).toEqual({ l: 0, c: 0, h: 0 });
    expect(white.colors.color.base).toEqual({ l: 1, c: 0, h: 0 });
    expect(short.colors.color.base).toEqual(long.colors.color.base);
  });

  it("accepts a single OKLCH object", () => {
    const css = tokens({ l: 0.6, c: 0.19, h: 260 });
    expect(css).toContain("--color-500:");
  });

  it("accepts an object of named colors", () => {
    const css = tokens({ brand: "#3b82f6", danger: "#ef4444" });
    expect(css).toContain("--brand-500:");
    expect(css).toContain("--danger-500:");
  });

  it("accepts named OKLCH objects", () => {
    const css = tokens({ brand: { l: 0.6, c: 0.19, h: 260 } });
    expect(css).toContain("--brand-500:");
  });

  it("throws on invalid hex", () => {
    expect(() => tokens("not-a-color")).toThrow();
  });

  it("throws on an empty object", () => {
    expect(() => tokens({})).toThrow();
  });

  it("rejects arrays instead of treating them as named colors", () => {
    expect(() => tokens(["#ffffff"] as unknown as Record<string, string>)).toThrow(
      /invalid input/
    );
  });

  it("rejects invalid OKLCH components", () => {
    const invalid = [
      { l: NaN, c: 0.1, h: 20 },
      { l: -0.1, c: 0.1, h: 20 },
      { l: 1.1, c: 0.1, h: 20 },
      { l: 0.5, c: NaN, h: 20 },
      { l: 0.5, c: -0.1, h: 20 },
      { l: 0.5, c: Infinity, h: 20 },
      { l: 0.5, c: 0.1, h: NaN },
      { l: 0.5, c: 0.1, h: Infinity },
      { l: 0.5, c: 0.1 },
    ];

    invalid.forEach((color) =>
      expect(() => tokens(color as OklchColor)).toThrow()
    );
  });
});

describe("raw token model", () => {
  it("returns a TokenSet with { raw: true }", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    expect(set).toHaveProperty("colors");
    expect(set.colors).toHaveProperty("brand");
  });

  it("includes all 11 default stops", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    expect(Object.keys(set.colors.brand.stops)).toHaveLength(11);
  });

  it("each stop carries value, oklch, foreground, contrast and gamut state", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    const s = set.colors.brand.stops["500"];
    expect(s.stop).toBe("500");
    expect(s.value).toMatch(/^oklch\(/);
    expect(s.oklch).toHaveProperty("l");
    expect(["#000000", "#ffffff"]).toContain(s.foreground);
    expect(s.contrast).toBeGreaterThan(1);
    expect(s.inGamut).toBe(true);
  });

  it("normalizes the base color to OKLCH", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    expect(set.colors.brand.base.h).toBeCloseTo(259.81, 1);
  });

  it("keeps hue constant while fitting chroma to sRGB per stop", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true, precision: 3 });
    const stops = Object.values(set.colors.brand.stops);
    const h = stops[0].oklch.h;
    const expectedChroma = [
      0.013, 0.03, 0.056, 0.096, 0.155, 0.188,
      0.188, 0.18, 0.153, 0.128, 0.103,
    ];

    stops.forEach((s) => expect(s.oklch.h).toBe(h));
    expect(stops.map((s) => s.oklch.c)).toEqual(expectedChroma);
    stops.forEach((s) => {
      expect(s.inGamut).toBe(true);
      expect(isInSrgbGamut(s.oklch)).toBe(true);
    });
    stops
      .filter((s) => s.oklch.c < set.colors.brand.base.c)
      .forEach((s) =>
        expect(isInSrgbGamut({ ...s.oklch, c: s.oklch.c + 0.001 })).toBe(false)
      );
  });

  it("lightness decreases from 50 to 950", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    const st = set.colors.brand.stops;
    expect(st["50"].oklch.l).toBeGreaterThan(st["950"].oklch.l);
  });
});

describe("foregrounds", () => {
  it("light stops get black text, dark stops get white", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    expect(set.colors.brand.stops["50"].foreground).toBe("#000000");
    expect(set.colors.brand.stops["950"].foreground).toBe("#ffffff");
  });

  it("emits -fg variables by default", () => {
    const css = tokens({ brand: "#3b82f6" });
    expect(css).toContain("--brand-500-fg:");
  });

  it("omits -fg variables when foregrounds is false", () => {
    const css = tokens({ brand: "#3b82f6" }, { foregrounds: false });
    expect(css).not.toContain("-fg:");
  });

  it("reports the contrast ratio of the chosen foreground", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    expect(set.colors.brand.stops["950"].contrast).toBeGreaterThan(7);
  });

  it("uses continuous linear-sRGB contrast math", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true, precision: 3 });
    expect(set.colors.brand.stops["500"].contrast).toBe(5.24);
    expect(set.colors.brand.stops["600"].contrast).toBe(5.71);
  });
});

describe("options", () => {
  it("respects precision", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true, precision: 2 });
    expect(set.colors.brand.stops["500"].value).toMatch(
      /^oklch\(\d\.\d{1,2} \d\.\d{1,2} \d+(\.\d{1,2})?\)$/
    );
  });

  it("accepts custom stops", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true, stops: { soft: 0.9, deep: 0.2 } });
    expect(Object.keys(set.colors.brand.stops)).toEqual(["soft", "deep"]);
  });

  it("preserves tiny in-gamut chroma instead of rounding it to grey", () => {
    const set = tokens(
      { l: 0.5, c: 0.00009, h: 120 },
      { raw: true, precision: 5, stops: { mid: 0.5 } }
    );
    expect(set.colors.color.stops.mid.oklch.c).toBe(0.00009);
  });

  it("can keep the input chroma for wider-gamut output", () => {
    const set = tokens(
      { brand: "#3b82f6" },
      { raw: true, precision: 3, chromaFit: "keep" }
    );
    const stops = Object.values(set.colors.brand.stops);

    stops.forEach((stop) => expect(stop.oklch.c).toBe(0.188));
    expect(set.colors.brand.stops["50"].inGamut).toBe(false);
    expect(set.colors.brand.stops["500"].inGamut).toBe(true);
  });

  it("applies a prefix to CSS variables", () => {
    const css = tokens({ brand: "#3b82f6" }, { prefix: "hk-" });
    expect(css).toContain("--hk-brand-500:");
  });

  it("clamps out-of-range lightness in custom stops", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true, stops: { over: 1.5, under: -0.3 } });
    expect(set.colors.brand.stops.over.oklch.l).toBe(1);
    expect(set.colors.brand.stops.under.oklch.l).toBe(0);
    expect(set.colors.brand.stops.over.oklch.c).toBe(0);
    expect(set.colors.brand.stops.under.oklch.c).toBe(0);
    expect(set.colors.brand.stops.over.foreground).toBe("#000000");
    expect(set.colors.brand.stops.under.foreground).toBe("#ffffff");
    expect(set.colors.brand.stops.over.contrast).toBe(21);
    expect(set.colors.brand.stops.under.contrast).toBe(21);
  });

  it("rejects invalid precision values", () => {
    [-1, 1.5, 13, NaN, Infinity].forEach((precision) =>
      expect(() => tokens("#3b82f6", { precision })).toThrow(/precision/)
    );
  });

  it("rejects invalid custom stops", () => {
    expect(() => tokens("#3b82f6", { stops: {} })).toThrow(/at least one/);
    expect(() => tokens("#3b82f6", { stops: { broken: NaN } })).toThrow(
      /must be finite/
    );
    expect(() => tokens("#3b82f6", { stops: { broken: Infinity } })).toThrow(
      /must be finite/
    );
    expect(() =>
      tokens("#3b82f6", {
        stops: [0.5] as unknown as Record<string, number>,
      })
    ).toThrow(/stops must be an object/);
  });

  it("rejects malformed runtime options", () => {
    expect(() => tokens("#3b82f6", null as unknown as TokensOptions)).toThrow(
      /options must be an object/
    );
    expect(() =>
      tokens("#3b82f6", [] as unknown as TokensOptions)
    ).toThrow(/options must be an object/);
    expect(() =>
      tokens("#3b82f6", { raw: "yes" } as unknown as TokensOptions)
    ).toThrow(/raw must be a boolean/);
    expect(() =>
      tokens("#3b82f6", { foregrounds: 1 } as unknown as TokensOptions)
    ).toThrow(/foregrounds must be a boolean/);
    expect(() =>
      tokens("#3b82f6", { prefix: 1 } as unknown as TokensOptions)
    ).toThrow(/prefix must be a string/);
    expect(() =>
      tokens("#3b82f6", { chromaFit: "clip" } as unknown as TokensOptions)
    ).toThrow(/chromaFit must be 'fit' or 'keep'/);
  });

  it("snapshots custom stop getters exactly once", () => {
    let reads = 0;
    const stops: Record<string, number> = {};
    Object.defineProperty(stops, "mid", {
      enumerable: true,
      get() {
        reads += 1;
        return reads === 1 ? 0.5 : NaN;
      },
    });

    const set = tokens("#3b82f6", { raw: true, stops });
    expect(reads).toBe(1);
    expect(set.colors.color.stops.mid.oklch.l).toBe(0.5);
  });
});

describe("achromatic handling", () => {
  it("pins hue to 0 for grey input", () => {
    const set = tokens({ grey: "#808080" }, { raw: true });
    expect(set.colors.grey.stops["500"].oklch.h).toBe(0);
  });
});

describe("toCss", () => {
  it("formats an existing TokenSet", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    const css = toCss(set);
    expect(css).toContain(":root {");
    expect(css).toContain("--brand-500:");
    expect(css.trim().endsWith("}")).toBe(true);
  });

  it("round-trips: tokens() css equals toCss(raw)", () => {
    const css1 = tokens({ brand: "#3b82f6" });
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    expect(toCss(set)).toBe(css1);
  });

  it("supports building a TokenSet by hand", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true }) as TokenSet;
    delete set.colors.brand.stops["950"];
    const css = toCss(set);
    expect(css).not.toContain("--brand-950:");
    expect(css).toContain("--brand-900:");
  });

  it("rejects unsafe CSS identifier fragments", () => {
    expect(() => tokens({ "bad name": "#ffffff" })).toThrow(/invalid color name/);
    expect(() => tokens({ brand: "#ffffff" }, { prefix: "bad;" })).toThrow(
      /invalid prefix/
    );
    expect(() =>
      tokens({ brand: "#ffffff" }, { stops: { "bad stop": 0.5 } })
    ).toThrow(/invalid stop name/);
  });

  it("detects duplicate generated custom properties", () => {
    expect(() =>
      tokens(
        { brand: "#3b82f6" },
        { stops: { "500": 0.6, "500-fg": 0.5 } }
      )
    ).toThrow(/duplicate CSS custom property "--brand-500-fg"/);
  });

  it("permits a -fg stop when foreground variables are disabled", () => {
    const css = tokens(
      { brand: "#3b82f6" },
      {
        stops: { "500": 0.6, "500-fg": 0.5 },
        foregrounds: false,
      }
    );
    expect(css).toContain("--brand-500:");
    expect(css).toContain("--brand-500-fg:");
  });

  it("detects collisions across color and stop name boundaries", () => {
    expect(() =>
      tokens(
        { "a-b": "#ffffff", a: "#000000" },
        { stops: { c: 0.6, "b-c": 0.5 }, foregrounds: false }
      )
    ).toThrow(/duplicate CSS custom property "--a-b-c"/);
  });

  it("detects duplicate stop labels in a manually edited model", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    set.colors.brand.stops.alias = {
      ...set.colors.brand.stops["500"],
      stop: "500",
    };
    expect(() => toCss(set)).toThrow(/duplicate CSS custom property "--brand-500"/);
  });

  it("rejects malformed runtime formatter options", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    expect(() => toCss(set, null as unknown as {})).toThrow(
      /options must be an object/
    );
    expect(() => toCss(set, [] as unknown as {})).toThrow(
      /options must be an object/
    );
  });

  it("allows arbitrary raw names until CSS formatting is requested", () => {
    const set = tokens({ "design/brand": "#3b82f6" }, { raw: true });
    expect(set.colors).toHaveProperty("design/brand");
    expect(() => toCss(set)).toThrow(/invalid color name/);
  });
});

describe("runtime and type safety", () => {
  it("preserves __proto__ color and stop keys as own properties", () => {
    const input = JSON.parse('{"__proto__":"#ffffff"}') as Record<string, string>;
    const stops = JSON.parse('{"__proto__":0.5}') as Record<string, number>;
    const set = tokens(input, { raw: true, stops });

    expect(Object.prototype.hasOwnProperty.call(set.colors, "__proto__")).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(set.colors.__proto__.stops, "__proto__")
    ).toBe(true);
  });

  it("keeps generated dictionaries safe for later __proto__ assignments", () => {
    const set = tokens({ brand: "#3b82f6" }, { raw: true });
    set.colors.__proto__ = set.colors.brand;
    set.colors.brand.stops.__proto__ = set.colors.brand.stops["500"];

    expect(Object.prototype.hasOwnProperty.call(set.colors, "__proto__")).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(set.colors.brand.stops, "__proto__")
    ).toBe(true);
    expect(Object.getPrototypeOf(set.colors)).toBe(null);
    expect(Object.getPrototypeOf(set.colors.brand.stops)).toBe(null);
  });

  it("normalizes circular and negative-zero hues", () => {
    const wrapped = tokens({ l: 0.5, c: 0.1, h: 720 }, { raw: true });
    const negativeZero = tokens({ l: 0.5, c: 0.1, h: -0 }, { raw: true });
    expect(wrapped.colors.color.base.h).toBe(0);
    expect(Object.is(negativeZero.colors.color.base.h, -0)).toBe(false);
  });

  it("types raw literals precisely and dynamic options honestly", () => {
    const raw = tokens("#3b82f6", { raw: true });
    const css = tokens("#3b82f6", { raw: false });
    const dynamicOptions: TokensOptions = { raw: Math.random() > 0.5 };
    const dynamic = tokens("#3b82f6", dynamicOptions);
    const maybeOptions: TokensOptions | undefined = Math.random() > 0.5
      ? { raw: true }
      : undefined;
    const maybe = tokens("#3b82f6", maybeOptions);

    expectTypeOf(raw).toEqualTypeOf<TokenSet>();
    expectTypeOf(css).toEqualTypeOf<string>();
    expectTypeOf(dynamic).toEqualTypeOf<string | TokenSet>();
    expectTypeOf(maybe).toEqualTypeOf<string | TokenSet>();
  });
});

describe("DEFAULT_STOPS", () => {
  it("exports an 11-stop ramp", () => {
    expect(Object.keys(DEFAULT_STOPS)).toHaveLength(11);
    expect(DEFAULT_STOPS["500"]).toBeCloseTo(0.602, 3);
  });

  it("is frozen so one caller cannot change later scales", () => {
    expect(Object.isFrozen(DEFAULT_STOPS)).toBe(true);
    expect(() => {
      (DEFAULT_STOPS as unknown as Record<string, number>)["500"] = 0;
    }).toThrow();
    expect(DEFAULT_STOPS["500"]).toBeCloseTo(0.602, 3);
  });
});

function isInSrgbGamut({ l: L, c: C, h: H }: OklchColor): boolean {
  const hr = (H * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const b = C * Math.sin(hr);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const lc = l_ ** 3;
  const mc = m_ ** 3;
  const sc = s_ ** 3;
  const channels = [
    4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc,
    -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc,
    -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc,
  ];

  return channels.every((channel) => channel >= -1e-7 && channel <= 1 + 1e-7);
}
