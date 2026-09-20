/**
 * Regenerates the Material Design 3 theme tokens recorded in
 * src/app/index.css from a single warm seed via the material-shadcn
 * devDependency (build-time only — nothing here ships in the Worker bundle).
 *
 * Usage:
 *   node --loader ./scripts/m3-extensionless-loader.mjs scripts/gen-theme.mjs
 *
 * Output: the shadcn token set for light and dark (variant TONAL_SPOT) plus
 * the M3 container roles needed by the album-portal status surfaces. The
 * "muted" error pair is the M3 errorContainer role with OKLCH chroma halved.
 */
import { Variant, generateTheme, argbToOklch } from "material-shadcn";
import { argbFromHex, DynamicScheme, Hct } from "@material/material-color-utilities";

const SEED = "#FBBC04"; // warm Google-Photos yellow (see index.css header)
const VARIANT = Variant.TONAL_SPOT;

const theme = generateTheme({ seed: SEED, variant: VARIANT });

const schemeFor = (isDark) =>
  new DynamicScheme({
    sourceColorHct: Hct.fromInt(argbFromHex(SEED)),
    variant: VARIANT,
    contrastLevel: 0,
    isDark,
  });

const containerRoles = (s) => ({
  "tertiary-container": argbToOklch(s.tertiaryContainer),
  "on-tertiary-container": argbToOklch(s.onTertiaryContainer),
  "secondary-container": argbToOklch(s.secondaryContainer),
  "on-secondary-container": argbToOklch(s.onSecondaryContainer),
  "error-container": argbToOklch(s.errorContainer),
  "on-error-container": argbToOklch(s.onErrorContainer),
});

/** Halves the chroma of an "oklch(L C H)" value — the muted error tone. */
const halveChroma = (oklch) => {
  const m = oklch.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/);
  if (!m) throw new Error(`unexpected oklch value: ${oklch}`);
  return `oklch(${m[1]} ${(Number(m[2]) / 2).toFixed(3)} ${m[3]})`;
};

for (const [mode, isDark] of [
  ["light", false],
  ["dark", true],
]) {
  const roles = containerRoles(schemeFor(isDark));
  console.log(`\n== ${mode} ==`);
  for (const [k, v] of Object.entries(theme[mode])) console.log(`--${k}: ${v};`);
  for (const [k, v] of Object.entries(roles)) {
    const muted =
      k === "error-container" || k === "on-error-container" ? "  (halved → " + halveChroma(v) + ")" : "";
    console.log(`--${k}: ${v};${muted}`);
  }
}
