// Size from option text rather than the intrinsic size of the full-width list/search field.
export function namespacePopupWidth(labels: readonly string[], fontFamily: string | undefined, chrome: number, minimum: number) {
  const ctx = typeof CanvasRenderingContext2D === "undefined" ? null : document.createElement("canvas").getContext("2d");
  const rem = typeof document === "undefined" ? 16 : parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  if (ctx) ctx.font = `${0.875 * rem}px ${fontFamily || "sans-serif"}`;
  let widest = 0;
  for (const label of labels) {
    const textWidth = ctx?.measureText(label).width ?? label.length * rem * 0.5;
    widest = Math.max(widest, textWidth + label.length * 0.15);
  }
  return Math.max(minimum, Math.ceil(widest + chrome));
}
