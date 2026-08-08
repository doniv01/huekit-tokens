/**
 * @huekit/tokens — turn brand colors into a complete, framework-neutral token set
 *
 * The data spine of huekit. Produces a structured token model that any
 * formatter (CSS variables, Tailwind, Panda, Figma...) can consume.
 *
 * Zero dependencies. Pure math.
 */

export interface OklchColor {
  l: number;
  c: number;
  h: number;
}

export type ColorInput = string | OklchColor;

/** How generated chroma is handled at each lightness stop. */
export type ChromaFit = "fit" | "keep";

/** A single generated stop within a color scale. */
export interface TokenStop {
  /** The stop key, e.g. '500' */
  stop: string;
  /** oklch() CSS string for this stop */
  value: string;
  /** Emitted, sRGB-gamut-fitted OKLCH components */
  oklch: OklchColor;
  /** Readable foreground for this stop: '#000000' or '#ffffff' */
  foreground: "#000000" | "#ffffff";
  /** WCAG contrast ratio between value and foreground */
  contrast: number;
  /** Whether the emitted OKLCH value is inside the sRGB gamut (added in v1.1). */
  inGamut?: boolean;
}

/** The full token model for one named color. */
export interface TokenScale {
  /** The color name, e.g. 'brand' */
  name: string;
  /** The input color, normalized to OKLCH before per-stop gamut fitting */
  base: OklchColor;
  /** Generated stops, keyed by stop name */
  stops: Record<string, TokenStop>;
}

/** The complete token model returned by tokens(..., { raw: true }). */
export interface TokenSet {
  colors: Record<string, TokenScale>;
}

export interface TokensOptions {
  /** Return the structured TokenSet instead of a CSS string. */
  raw?: boolean;
  /** Decimal places in oklch() output, from 0 to 12 (default: 4) */
  precision?: number;
  /** Custom stop → finite lightness map. Values are clamped to 0..1. */
  stops?: Readonly<Record<string, number>>;
  /** Prefix for CSS custom properties (default: '' → --brand-500) */
  prefix?: string;
  /** Emit a foreground variable per stop (default: true) */
  foregrounds?: boolean;
  /** Fit chroma to sRGB per stop (default) or keep the input chroma. */
  chromaFit?: ChromaFit;
}

export type ToCssOptions = Pick<TokensOptions, "prefix" | "foregrounds">;

/** Default 11-stop lightness ramp, tuned for perceptual evenness. */
export const DEFAULT_STOPS: Readonly<Record<string, number>> = Object.freeze({
  "50": 0.971,
  "100": 0.936,
  "200": 0.885,
  "300": 0.808,
  "400": 0.704,
  "500": 0.602,
  "600": 0.519,
  "700": 0.446,
  "800": 0.379,
  "900": 0.317,
  "950": 0.257,
});

const ACHROMATIC_THRESHOLD = 1e-4;
const MAX_PRECISION = 12;
// The maximum chroma anywhere in sRGB is below 0.5; this safely brackets
// boundary searches even when callers provide much larger finite OKLCH C.
const MAX_SRGB_SEARCH_CHROMA = 0.5;
const GAMUT_EPSILON = 1e-7;
const COLOR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const STOP_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Generate a complete design token set from one or more named brand colors.
 *
 * @param input - A single color, or an object of named colors
 * @param options - see TokensOptions
 *
 * @example
 * tokens('#3b82f6')
 * // → ':root {\n  --color-50: oklch(...);\n  --color-50-fg: #000000;\n  ...'
 *
 * tokens({ brand: '#3b82f6', danger: '#ef4444' })
 * // → CSS with --brand-50..950 and --danger-50..950
 *
 * tokens({ brand: '#3b82f6' }, { raw: true })
 * // → { colors: { brand: { name, base, stops: { '50': {...} } } } }
 */
export function tokens(
  input: ColorInput | Record<string, ColorInput>,
  options: TokensOptions & { raw: true }
): TokenSet;
export function tokens(
  input: ColorInput | Record<string, ColorInput>,
  options?: TokensOptions & { raw?: false }
): string;
export function tokens(
  input: ColorInput | Record<string, ColorInput>,
  options: TokensOptions | undefined
): string | TokenSet;
export function tokens(
  input: ColorInput | Record<string, ColorInput>,
  options: TokensOptions = {}
): string | TokenSet {
  validateOptions(options);
  const named = normalizeInput(input);
  const stops = snapshotStops(options.stops);
  const precision = options.precision ?? 4;

  const colors = recordFromEntries(
    Object.entries(named).map(([name, color]) => [
      name,
      buildScale(name, color, stops, precision, options.chromaFit ?? "fit"),
    ] as const)
  );

  const set: TokenSet = { colors };
  if (options.raw) return set;
  return toCss(set, options);
}

/**
 * Format an existing TokenSet as CSS custom properties.
 * Useful when you've built or modified a TokenSet by hand.
 */
export function toCss(set: TokenSet, options: ToCssOptions = {}): string {
  validateCssOptions(options);
  const prefix = options.prefix ?? "";
  const withFg = options.foregrounds ?? true;
  const names = Object.keys(set.colors);
  const single = names.length === 1 && names[0] === "color";
  const emitted = new Set<string>();

  const lines: string[] = [":root {"];
  for (const [name, scale] of Object.entries(set.colors)) {
    const label = single ? "color" : name;
    assertCssName(label, "color name", COLOR_NAME_RE);
    for (const stop of Object.values(scale.stops)) {
      assertCssName(stop.stop, "stop name", STOP_NAME_RE);
      const property = `--${prefix}${label}-${stop.stop}`;
      addCssDeclaration(lines, emitted, property, stop.value);
      if (withFg) {
        addCssDeclaration(lines, emitted, `${property}-fg`, stop.foreground);
      }
    }
  }
  lines.push("}");
  return lines.join("\n");
}

// ─── scale construction ─────────────────────────────────────────────────────

function buildScale(
  name: string,
  input: ColorInput,
  stops: Readonly<Record<string, number>>,
  precision: number,
  chromaFit: ChromaFit
): TokenScale {
  const base = toOklch(input);
  const requestedC = round(base.c, precision);
  const h = requestedC < ACHROMATIC_THRESHOLD
    ? 0
    : normalizeHue(round(base.h, precision));

  const entries: Array<[string, TokenStop]> = [];
  for (const [stop, lightness] of Object.entries(stops)) {
    const l = round(clamp(lightness, 0, 1), precision);
    const c = chromaFit === "fit"
      ? fitChromaToSrgb(l, requestedC, h, precision)
      : requestedC;
    const oklch: OklchColor = { l, c, h };
    const inGamut = isInSrgbGamut(oklch);
    const value = `oklch(${l} ${c} ${h})`;
    const rgb = oklchToLinearSrgb(oklch).map((channel) =>
      clamp(channel, 0, 1)
    ) as LinearRGB;
    const luminance = relativeLuminance(rgb);
    const onBlack = (luminance + 0.05) / 0.05;
    const onWhite = 1.05 / (luminance + 0.05);
    const useBlack = onBlack >= onWhite;
    entries.push([
      stop,
      {
        stop,
        value,
        oklch,
        foreground: useBlack ? "#000000" : "#ffffff",
        contrast: round(useBlack ? onBlack : onWhite, 2),
        inGamut,
      },
    ]);
  }

  return {
    name,
    base: { l: round(base.l, precision), c: requestedC, h },
    stops: recordFromEntries(entries),
  };
}

// ─── input normalization ────────────────────────────────────────────────────

function normalizeInput(
  input: ColorInput | Record<string, ColorInput>
): Record<string, ColorInput> {
  if (typeof input === "string") return { color: input };
  if (looksLikeOklch(input)) return { color: input as ColorInput };
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const entries = Object.entries(input as Record<string, ColorInput>);
    if (entries.length === 0) {
      throw new Error("tokens(): received an empty object of colors.");
    }
    return input as Record<string, ColorInput>;
  }
  throw new Error(
    `tokens(): invalid input. Expected a hex string, { l, c, h }, or an object of named colors.`
  );
}

function looksLikeOklch(v: unknown): boolean {
  return (
    !!v &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    typeof (v as OklchColor).l === "number" &&
    typeof (v as OklchColor).c === "number"
  );
}

function toOklch(input: ColorInput): OklchColor {
  if (typeof input === "string") return hexToOklch(input);
  if (looksLikeOklch(input)) {
    const { l, c, h } = input as OklchColor;
    if (!Number.isFinite(l) || l < 0 || l > 1) {
      throw new Error("tokens(): OKLCH lightness must be a finite number from 0 to 1.");
    }
    if (!Number.isFinite(c) || c < 0) {
      throw new Error("tokens(): OKLCH chroma must be a finite, non-negative number.");
    }
    if (!Number.isFinite(h)) {
      throw new Error("tokens(): OKLCH hue must be a finite number.");
    }
    return { l, c, h: normalizeHue(h) };
  }
  throw new Error(
    `tokens(): invalid color. Expected hex string or { l, c, h }, got ${JSON.stringify(input)}`
  );
}

// ─── color math (inlined, zero deps) ────────────────────────────────────────

function hexToOklch(hex: string): OklchColor {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 3 && clean.length !== 6)
    throw new Error(`Invalid hex color: "${hex}". Expected 3 or 6 digits.`);
  if (!/^[0-9a-fA-F]+$/.test(clean))
    throw new Error(`Invalid hex color: "${hex}". Contains non-hex characters.`);
  const full = clean.length === 3 ? clean.split("").map((x) => x + x).join("") : clean;
  const n = parseInt(full, 16);
  const r = lin(((n >> 16) & 255) / 255);
  const g = lin(((n >> 8) & 255) / 255);
  const b = lin((n & 255) / 255);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bv = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const c = Math.sqrt(a * a + bv * bv);
  let h = 0;
  if (c >= ACHROMATIC_THRESHOLD) {
    h = (Math.atan2(bv, a) * 180) / Math.PI;
    if (h < 0) h += 360;
  }
  return { l: L, c, h };
}

type LinearRGB = [number, number, number];

function oklchToLinearSrgb({ l: L, c: C, h: H }: OklchColor): LinearRGB {
  const hr = (H * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const b = C * Math.sin(hr);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const lc = l_ ** 3, mc = m_ ** 3, sc = s_ ** 3;
  const r = 4.0767416621 * lc - 3.3077115913 * mc + 0.2309699292 * sc;
  const g = -1.2684380046 * lc + 2.6097574011 * mc - 0.3413193965 * sc;
  const bb = -0.0041960863 * lc - 0.7034186147 * mc + 1.707614701 * sc;
  return [r, g, bb];
}

function fitChromaToSrgb(
  l: number,
  requestedC: number,
  h: number,
  precision: number
): number {
  if (requestedC === 0 || l <= 0 || l >= 1) return 0;

  const requested = { l, c: requestedC, h };
  if (isInSrgbGamut(requested)) return requestedC;

  let low = 0;
  let high = Math.min(requestedC, MAX_SRGB_SEARCH_CHROMA);
  for (let i = 0; i < 64; i += 1) {
    const mid = (low + high) / 2;
    if (isInSrgbGamut({ l, c: mid, h })) low = mid;
    else high = mid;
  }

  const factor = Math.pow(10, precision);
  const rounded = round(low, precision);
  if (
    rounded <= requestedC &&
    isInSrgbGamut({ l, c: rounded, h })
  ) {
    return rounded;
  }

  const floored = Math.floor((low + Number.EPSILON) * factor) / factor;
  return round(floored, precision);
}

function isInSrgbGamut(color: OklchColor): boolean {
  return oklchToLinearSrgb(color).every(
    (channel) =>
      channel >= -GAMUT_EPSILON && channel <= 1 + GAMUT_EPSILON
  );
}

function relativeLuminance([r, g, b]: LinearRGB): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function lin(x: number): number {
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

function normalizeHue(h: number): number {
  const normalized = h % 360;
  if (normalized === 0) return 0;
  return normalized < 0 ? normalized + 360 : normalized;
}

function round(n: number, p: number): number {
  const f = Math.pow(10, p);
  if (Math.abs(n) > Number.MAX_SAFE_INTEGER / f) return n;
  return Math.round(n * f) / f;
}

// ─── validation and CSS safety ──────────────────────────────────────────────

function validateOptions(options: TokensOptions): void {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("tokens(): options must be an object.");
  }
  if (options.raw !== undefined && typeof options.raw !== "boolean") {
    throw new Error("tokens(): raw must be a boolean.");
  }
  if (
    options.foregrounds !== undefined &&
    typeof options.foregrounds !== "boolean"
  ) {
    throw new Error("tokens(): foregrounds must be a boolean.");
  }
  if (options.prefix !== undefined && typeof options.prefix !== "string") {
    throw new Error("tokens(): prefix must be a string.");
  }
  if (
    options.chromaFit !== undefined &&
    options.chromaFit !== "fit" &&
    options.chromaFit !== "keep"
  ) {
    throw new Error("tokens(): chromaFit must be 'fit' or 'keep'.");
  }

  const precision = options.precision ?? 4;
  if (
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > MAX_PRECISION
  ) {
    throw new Error(
      `tokens(): precision must be an integer from 0 to ${MAX_PRECISION}.`
    );
  }

}

function snapshotStops(
  stops: Readonly<Record<string, number>> | undefined
): Readonly<Record<string, number>> {
  if (stops === undefined) return DEFAULT_STOPS;
  if (!stops || typeof stops !== "object" || Array.isArray(stops)) {
    throw new Error("tokens(): stops must be an object of names to lightness values.");
  }

  const entries = Object.entries(stops);
  if (entries.length === 0) {
    throw new Error("tokens(): stops must contain at least one stop.");
  }
  for (const [name, lightness] of entries) {
    if (!Number.isFinite(lightness)) {
      throw new Error(`tokens(): lightness for stop "${name}" must be finite.`);
    }
  }

  return Object.freeze(recordFromEntries(entries));
}

function validateCssOptions(options: ToCssOptions): void {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("toCss(): options must be an object.");
  }
  if (
    options.foregrounds !== undefined &&
    typeof options.foregrounds !== "boolean"
  ) {
    throw new Error("toCss(): foregrounds must be a boolean.");
  }
  if (options.prefix !== undefined) {
    if (typeof options.prefix !== "string") {
      throw new Error("toCss(): prefix must be a string.");
    }
    if (options.prefix.length > 0) {
      assertCssName(options.prefix, "prefix", PREFIX_RE);
    }
  }
}

function assertCssName(value: string, label: string, pattern: RegExp): void {
  if (!pattern.test(value)) {
    throw new Error(
      `toCss(): invalid ${label} "${value}". Use ASCII letters, numbers, underscores, and hyphens.`
    );
  }
}

function addCssDeclaration(
  lines: string[],
  emitted: Set<string>,
  property: string,
  value: string
): void {
  if (emitted.has(property)) {
    throw new Error(`toCss(): duplicate CSS custom property "${property}".`);
  }
  emitted.add(property);
  lines.push(`  ${property}: ${value};`);
}

function recordFromEntries<T>(
  entries: Iterable<readonly [string, T]>
): Record<string, T> {
  const record: Record<string, T> = Object.create(null);
  for (const [key, value] of entries) record[key] = value;
  return record;
}
