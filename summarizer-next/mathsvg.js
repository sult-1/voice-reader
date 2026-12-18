// MathJax SVG → PNG at 4x, with its size in points and how far it sits below the line.
export async function svgToPng(svgText, sizePt, raster) {
  if (/data-mjx-error|merror/.test(svgText)) return null;
  const vb = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(svgText);
  if (!vb) return null;
  const [, , vy, vw, vh] = vb.map(Number);
  const em = sizePt;                                    // 1000 units = 1em
  const w = vw / 1000 * em, h = vh / 1000 * em, depth = (vh + vy) / 1000 * em;
  const scale = 4;
  const pw = Math.max(1, Math.ceil(w * scale)), ph = Math.max(1, Math.ceil(h * scale));
  const s = svgText.replace(/currentColor/g, "#000")
    .replace(/<svg([^>]*?)\swidth="[^"]*"/, "<svg$1").replace(/<svg([^>]*?)\sheight="[^"]*"/, "<svg$1")
    .replace("<svg", `<svg width="${pw}" height="${ph}"`);
  const png = await raster(s, pw, ph);
  return png ? { png, w, h, depth } : null;
}
