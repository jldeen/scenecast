// Which capture of a screen to show at a window width (flow layout responsive bands: the same screen captured at
// 110%, 125%, … browser zoom, each laid out for a narrower window). Each choice is { variant, width }: the capture
// and the width it was laid out at (variant null: the screen's own capture). The widest one laid out at no more than
// the window is shown, flexed up to it, as the app's own layout grows from its last breakpoint; a capture laid out
// wider than the window would be cut. In a window narrower than every capture, the narrowest. A choice whose width
// isn't known goes by its band's threshold (`below`) the old way.
export function pickBand(choices, vw) {
  const known = choices.filter(c => c.width > 0);
  if (known.length === choices.length && known.length) {
    const fit = known.filter(c => c.width <= vw + 1).sort((a, b) => b.width - a.width)[0];
    return fit || known.sort((a, b) => a.width - b.width)[0];
  }
  return choices.filter(c => c.below && vw < c.below).sort((a, b) => a.below - b.below)[0] || choices.find(c => !c.variant) || null;
}

// What a layout pass does with a part's band, every pass (load, step, resize), from the band the width wants now:
// 'none' (no band, none on), 'keep' (that band is on, for this screen), 'morph' (swap it in, or the screen's own
// back), 'wait' (its capture isn't loaded yet: swap it in when it is; nothing stale is left meanwhile).
export function bandAction({ want, have, haveGen, gen, ready }) {
  if (!want && !have) return 'none';
  if (want && have === want && haveGen === gen) return 'keep';
  if (want && !ready) return 'wait';
  return 'morph';
}
