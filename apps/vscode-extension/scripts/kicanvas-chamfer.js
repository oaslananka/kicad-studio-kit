// Local correction for the committed KiCanvas pad painter (#1082).
// Source coordinates are already transformed by the existing painter.
function studioChamferContour(pad) {
  const { x: width, y: height } = pad.size;
  const ratio = pad.chamfer_ratio;
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(ratio) ||
    ratio <= 0 ||
    ratio > 0.5 ||
    !pad.chamfer
  ) {
    return null;
  }
  const corners = [
    ['top_left', -1, -1, Math.PI],
    ['top_right', 1, -1, 1.5 * Math.PI],
    ['bottom_right', 1, 1, 0],
    ['bottom_left', -1, 1, 0.5 * Math.PI]
  ];
  if (!corners.some(([key]) => pad.chamfer[key] === true)) return null;

  const minor = Math.min(width, height);
  const cut = minor * ratio;
  const radius = Math.max(0, Math.min(0.5, pad.roundrect_rratio ?? 0)) * minor;
  if (!Number.isFinite(radius)) return null;

  const points = [];
  const epsilon = Math.max(width, height) * Number.EPSILON * 8;
  const samePoint = (left, right) =>
    Math.abs(left[0] - right[0]) <= epsilon &&
    Math.abs(left[1] - right[1]) <= epsilon;
  const append = (x, y) => {
    const point = [x, y];
    if (!points.length || !samePoint(points.at(-1), point)) {
      points.push(point);
    }
  };

  function appendCutCorner(x, y, sx, sy) {
    const first = [x, y - sy * cut];
    const second = [x - sx * cut, y];
    const ordered = sx === sy ? [first, second] : [second, first];
    for (const point of ordered) append(...point);
  }

  for (const [key, sx, sy, start] of corners) {
    const x = (sx * width) / 2;
    const y = (sy * height) / 2;
    if (pad.chamfer[key] === true) {
      appendCutCorner(x, y, sx, sy);
    } else if (radius > 0) {
      const cx = x - sx * radius;
      const cy = y - sy * radius;
      // Bound tessellation even for hostile sizes. Target a 0.5 um
      // sagitta where the 64-segment cap permits it.
      const segments = Math.max(
        4,
        Math.min(
          64,
          Math.ceil(
            Math.PI / (4 * Math.acos(Math.max(-1, 1 - 1 / 2000 / radius)))
          )
        )
      );
      for (let i = 0; i <= segments; i++) {
        const angle = start + (Math.PI / 2) * (i / segments);
        append(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));
      }
    } else {
      append(x, y);
    }
  }
  if (points.length > 1 && samePoint(points[0], points.at(-1))) {
    points.pop();
  }
  return points.length >= 3 ? points : null;
}

module.exports = studioChamferContour;
