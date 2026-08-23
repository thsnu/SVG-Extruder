/* extruder.js — real extrusion geometry from contours
 *
 * Principle (no shadow copy, but swept geometry):
 *   The extruded body is the Minkowski sum of the area with the
 *   extrusion vector d. It is made up of
 *     a) the base area (original shifted by d)
 *     b) one side wall per edge segment: the segment, then the copy
 *        shifted by d back. For a straight line this is the
 *        parallelogram p1 -> p2 -> p2+d -> p1+d; for a cubic it's a
 *        curved band with the same four corners.
 *   The top face is layered on later, separately (original SVG).
 *
 * Curved edges stay curved: a cubic shifted by d is again the same
 * cubic with shifted control points, so the band is exact. The
 * flattened polygon is now only needed for analysis (area sign,
 * nesting), not for output.
 *
 * Important details:
 *   - All walls are normalized to the same winding, so overlapping
 *     walls don't cancel each other out under fill-rule:nonzero.
 *   - Cubics are pre-split wherever the tangent runs parallel to d:
 *     that's exactly where winding and the sign of n·d flip; an
 *     unsplit band would be twisted on itself.
 *   - Holes work automatically: the edges of inner contours also
 *     produce walls that sweep into the hole.
 *   - For shaded rendering, walls are sorted by depth (painter's
 *     algorithm): for an image point on two walls, the one whose
 *     source edge lies further in the direction of d is in front.
 *   - Curved walls get their own linearGradient instead of a flat
 *     color in shaded mode: the normal rotates along the curve, so a
 *     single brightness bucket would create a visible band jump.
 *     Straight walls have a constant normal and stay flat-filled
 *     (and are still merged into runs as before).
 */
(function (global) {
  'use strict';

  function r2(v) { return Math.round(v * 100) / 100; }

  function signedArea(pts) {
    var a = 0;
    for (var i = 0, n = pts.length; i < n; i += 2) {
      var j = (i + 2) % n;
      a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1];
    }
    return a / 2;
  }

  function bboxOf(pts) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (var i = 0; i < pts.length; i += 2) {
      if (pts[i] < x0) x0 = pts[i];
      if (pts[i] > x1) x1 = pts[i];
      if (pts[i + 1] < y0) y0 = pts[i + 1];
      if (pts[i + 1] > y1) y1 = pts[i + 1];
    }
    return [x0, y0, x1, y1];
  }

  function pointInContour(px, py, pts) {
    var inside = false;
    for (var i = 0, n = pts.length, j = n - 2; i < n; j = i, i += 2) {
      var xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
      if ((yi > py) !== (yj > py) &&
        px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  /* Nesting depth per contour: even = outer material contour,
   * odd = hole. More robust than raw winding, because files with
   * fill-rule:evenodd are allowed arbitrary windings. */
  function nestingDepths(contours) {
    var n = contours.length;
    var boxes = contours.map(bboxOf);
    var depths = new Array(n);
    for (var i = 0; i < n; i++) {
      var px = contours[i][0], py = contours[i][1];
      var d = 0;
      for (var j = 0; j < n; j++) {
        if (i === j) continue;
        var b = boxes[j];
        if (px < b[0] || px > b[2] || py < b[1] || py > b[3]) continue;
        if (pointInContour(px, py, contours[j])) d++;
      }
      depths[i] = d;
    }
    return depths;
  }

  /* --------------------------------------------------- Cubic helpers */
  /* Cubics live here as a flat 8-element array [x0,y0, ax,ay, bx,by, x1,y1]. */

  function deCasteljau(p, t) {
    var mt = 1 - t;
    var x01 = p[0] * mt + p[2] * t, y01 = p[1] * mt + p[3] * t;
    var x12 = p[2] * mt + p[4] * t, y12 = p[3] * mt + p[5] * t;
    var x23 = p[4] * mt + p[6] * t, y23 = p[5] * mt + p[7] * t;
    var xa = x01 * mt + x12 * t, ya = y01 * mt + y12 * t;
    var xb = x12 * mt + x23 * t, yb = y12 * mt + y23 * t;
    var xm = xa * mt + xb * t, ym = ya * mt + yb * t;
    return [
      [p[0], p[1], x01, y01, xa, ya, xm, ym],
      [xm, ym, xb, yb, x23, y23, p[6], p[7]]
    ];
  }

  function cubicSlice(p, t0, t1) {
    if (t1 < 1) p = deCasteljau(p, t1)[0];
    if (t0 > 0) p = deCasteljau(p, t0 / t1)[1];
    return p;
  }

  function cubicPoint(p, t) {
    var mt = 1 - t, a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
    return [
      a * p[0] + b * p[2] + c * p[4] + d * p[6],
      a * p[1] + b * p[3] + c * p[5] + d * p[7]
    ];
  }

  function cubicTangent(p, t) {
    var mt = 1 - t;
    var a = 3 * mt * mt, b = 6 * mt * t, c = 3 * t * t;
    var ex = a * (p[2] - p[0]) + b * (p[4] - p[2]) + c * (p[6] - p[4]);
    var ey = a * (p[3] - p[1]) + b * (p[5] - p[3]) + c * (p[7] - p[5]);
    // If control points coincide the derivative degenerates -> fall back to the chord
    if (ex * ex + ey * ey < 1e-18) { ex = p[6] - p[0]; ey = p[7] - p[1]; }
    return [ex, ey];
  }

  /* Parameters where the tangent runs parallel to d. C'(t) x d is a
   * degree-2 polynomial, so at most two roots. That's exactly where
   * winding and the wall's frontness flip — the cubic must be split
   * there, otherwise the band is twisted on itself (self-cancels under
   * nonzero) and the cull test would no longer be well-defined. */
  function tangentParallelParams(p, dx, dy) {
    var k0 = (p[2] - p[0]) * dy - (p[3] - p[1]) * dx;
    var k1 = (p[4] - p[2]) * dy - (p[5] - p[3]) * dx;
    var k2 = (p[6] - p[4]) * dy - (p[7] - p[5]) * dx;
    var A = k0 - 2 * k1 + k2, B = 2 * (k1 - k0), C = k0;
    var ts = [];
    if (Math.abs(A) < 1e-12) {
      if (Math.abs(B) > 1e-12) ts.push(-C / B);
    } else {
      var disc = B * B - 4 * A * C;
      if (disc > 0) {
        var sq = Math.sqrt(disc);
        ts.push((-B - sq) / (2 * A), (-B + sq) / (2 * A));
      }
    }
    var res = [];
    for (var i = 0; i < ts.length; i++) {
      if (ts[i] > 1e-4 && ts[i] < 1 - 1e-4) res.push(ts[i]);
    }
    return res.sort(function (a, b) { return a - b; });
  }

  /* ------------------------------------------------------------- Colors */

  function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : Math.round(v); }

  function parseColor(str) {
    if (!str) return null;
    str = String(str).trim();
    if (str === 'none' || str === 'transparent') return null;
    var m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.%]+))?\s*\)$/i.exec(str);
    if (m) {
      var a = 1;
      if (m[4] !== undefined) {
        a = m[4].indexOf('%') >= 0 ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      }
      return { r: +m[1], g: +m[2], b: +m[3], a: isNaN(a) ? 1 : a };
    }
    if (str[0] === '#') {
      var h = str.slice(1);
      if (h.length === 3 || h.length === 4) {
        h = h.split('').map(function (c) { return c + c; }).join('');
      }
      if (h.length === 6 || h.length === 8) {
        return {
          r: parseInt(h.slice(0, 2), 16),
          g: parseInt(h.slice(2, 4), 16),
          b: parseInt(h.slice(4, 6), 16),
          a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
        };
      }
    }
    return null;
  }

  function toHex(c) {
    return '#' + [c.r, c.g, c.b].map(function (v) {
      return ('0' + clamp255(v).toString(16)).slice(-2);
    }).join('');
  }

  function scaleColor(c, f) {
    return { r: clamp255(c.r * f), g: clamp255(c.g * f), b: clamp255(c.b * f), a: c.a };
  }

  /* -------------------------------------------------- Build extrusion */

  /**
   * shapes: [{ contours: [[x,y,...], ...],
   *            curves:   [[seg,...], ...],   // optional, same index as
   *                                          // contours; see SvgPath
   *            color: {r,g,b,a} }]
   *   If curves is missing, falls back to the polygon — output is then
   *   faceted as before.
   * opts: { dx, dy, mode:'flat'|'shaded', darkness:0..1, lightAngle:deg,
   *         contrast:0..1, overrideColor: {r,g,b,a}|null }
   * Returns: { pieces: [{ d, fill, opacity }] (back -> front),
   *            defs: [String] }  — defs are <linearGradient> elements
   *              that belong in the document before the pieces (fill="url(#…)").
   */
  function buildExtrusion(shapes, opts) {
    var dx = opts.dx, dy = opts.dy;
    var pieces = [];
    var defs = [];
    var gradSeq = 0;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) return { pieces: pieces, defs: defs };

    var ux = dx / len, uy = dy / len;

    var la = (opts.lightAngle * Math.PI) / 180;
    var lx = Math.cos(la), ly = Math.sin(la);

    var shaded = opts.mode === 'shaded';
    var contrast = opts.contrast != null ? opts.contrast : 0.45;
    var BUCKETS = 14;

    // Target of the wall collection and the outer-normal sign of the
    // contour currently being processed (see addLineWall / addCurveWall).
    var curWalls = null, curSign = 1;

    for (var si = 0; si < shapes.length; si++) {
      var shape = shapes[si];
      var base = opts.overrideColor || shape.color;
      if (!base) continue;
      var body = scaleColor(base, 1 - opts.darkness);

      /* --- Base area: original shifted by d, winding preserved --- */
      var capD = [];
      for (var ci = 0; ci < shape.contours.length; ci++) {
        var cs = contourSegs(shape, ci);
        if (!cs.length) continue;
        capD.push('M', r2(cs[0].x0 + dx), ' ', r2(cs[0].y0 + dy));
        for (var q = 0; q < cs.length; q++) {
          var sg = cs[q];
          if (sg.c) {
            capD.push('C', r2(sg.ax + dx), ' ', r2(sg.ay + dy), ' ',
              r2(sg.bx + dx), ' ', r2(sg.by + dy), ' ',
              r2(sg.x1 + dx), ' ', r2(sg.y1 + dy));
          } else {
            capD.push('L', r2(sg.x1 + dx), ' ', r2(sg.y1 + dy));
          }
        }
        capD.push('Z');
      }

      var capFill = shaded ? shadeColor(body, -1) : body;
      if (capD.length) {
        pieces.push({ d: capD.join(''), fill: toHex(capFill), opacity: base.a });
      }

      /* --- Side walls --- */
      var depths = shape.depths || (shape.depths = nestingDepths(shape.contours));
      var walls = [];
      curWalls = walls;
      for (var c2 = 0; c2 < shape.contours.length; c2++) {
        // curSign = sign that turns (ey,-ex) into the outer normal
        curSign = (signedArea(shape.contours[c2]) < 0 ? -1 : 1) *
          (depths[c2] % 2 ? -1 : 1);

        var segsOf = contourSegs(shape, c2);
        for (var i = 0; i < segsOf.length; i++) {
          var seg = segsOf[i];
          if (!seg.c) { addLineWall(seg.x0, seg.y0, seg.x1, seg.y1); continue; }

          var p = [seg.x0, seg.y0, seg.ax, seg.ay, seg.bx, seg.by, seg.x1, seg.y1];
          var cuts = tangentParallelParams(p, dx, dy);
          var t0 = 0;
          for (var ci2 = 0; ci2 <= cuts.length; ci2++) {
            var t1 = ci2 < cuts.length ? cuts[ci2] : 1;
            addCurveWall(cubicSlice(p, t0, t1));
            t0 = t1;
          }
        }
      }
      curWalls = null;

      if (!walls.length) continue;

      if (!shaded) {
        var wd = [];
        for (var w = 0; w < walls.length; w++) emitWall(wd, walls[w], dx, dy);
        pieces.push({ d: wd.join(''), fill: toHex(body), opacity: base.a });
        continue;
      }

      // Painter's order: small t = further back -> draw first
      walls.sort(function (a, b) { return a.t - b.t; });

      var runD = null, runBucket = -1;
      function flushRun() {
        if (runD && runD.length) pieces.push({
          d: runD.join(''),
          fill: toHex(shadeColor(body, (runBucket / (BUCKETS - 1)) * 2 - 1)),
          opacity: base.a
        });
        runD = null; runBucket = -1;
      }

      for (var k = 0; k < walls.length; k++) {
        var wl = walls[k];

        if (wl.p) {
          // Curved piece: its own gradient instead of a bucket flat color,
          // otherwise a step within the band would harden the roundness again.
          flushRun();
          var gid = 'eg' + (gradSeq++);
          defs.push(buildGradient(gid, wl.p, wl.sign, body));
          var gd = [];
          emitWall(gd, wl, dx, dy);
          pieces.push({ d: gd.join(''), fill: 'url(#' + gid + ')', opacity: base.a });
          continue;
        }

        var bucket = bucketOf(wl.nx, wl.ny);
        if (bucket !== runBucket) { flushRun(); runD = []; runBucket = bucket; }
        emitWall(runD, wl, dx, dy);
      }
      flushRun();
    }

    function shadeColor(col, dot) {
      // dot: -1 (facing away from the light) .. 1 (facing the light)
      var f = 1 + contrast * dot;
      return scaleColor(col, f);
    }

    function bucketOf(nx, ny) {
      var nl = Math.sqrt(nx * nx + ny * ny) || 1;
      var dot = (nx / nl) * lx + (ny / nl) * ly; // -1..1
      return Math.round(((dot + 1) / 2) * (BUCKETS - 1));
    }

    /* Fallback for shapes without curve data: polygon edges as line
     * segments, including the closing edge. */
    function contourSegs(shape, ci) {
      if (shape.curves && shape.curves[ci]) return shape.curves[ci];
      var ct = shape.contours[ci], n = ct.length, out = [];
      for (var i = 0; i < n; i += 2) {
        var j = (i + 2) % n;
        out.push({ c: false, x0: ct[i], y0: ct[i + 1], x1: ct[j], y1: ct[j + 1] });
      }
      return out;
    }

    function addWall(w, ex, ey, mx, my) {
      var cross = ex * dy - ey * dx;
      if (Math.abs(cross) < 1e-9) return;    // parallel to the extrusion -> degenerate
      var nx = curSign * ey, ny = -curSign * ex;
      // Only front walls are visible; base area + front walls fully
      // cover the swept region.
      if (opts.cull && nx * dx + ny * dy <= 0) return;
      w.ccw = cross > 0;
      w.nx = nx; w.ny = ny;
      w.sign = curSign; // for gradients: the normal at any t needs the winding
      // Depth: projection of the segment midpoint onto the extrusion axis
      w.t = mx * ux + my * uy;
      curWalls.push(w);
    }

    function addLineWall(x1, y1, x2, y2) {
      addWall({ x1: x1, y1: y1, x2: x2, y2: y2 },
        x2 - x1, y2 - y1, (x1 + x2) / 2, (y1 + y2) / 2);
    }

    /* After the tangent split, winding and n·d are constant across the
     * piece, so the midpoint tangent stands in for the whole band. */
    function addCurveWall(p) {
      var tg = cubicTangent(p, 0.5);
      var mid = cubicPoint(p, 0.5);
      addWall({ p: p }, tg[0], tg[1], mid[0], mid[1]);
    }

    /* Gradient fill for a curved wall piece: the normal rotates
     * continuously along the cubic, hence four sample points instead of
     * a single bucket color. Gradient axis = chord from the curve's
     * start to end point (gradientUnits="userSpaceOnUse"); for the
     * usual gentle arcs (circle and rounding approximations) the
     * position on the curve is close enough to the projection onto the
     * chord that the eye can't tell the difference from the actual arc
     * length. */
    function buildGradient(id, p, sign, body) {
      // Opacity is already baked into the path's fill-opacity (piece.opacity) —
      // stop-opacity here would apply it a second time.
      var stops = [0, 1 / 3, 2 / 3, 1].map(function (t) {
        var col = shadeColor(body, shadeDot(p, sign, t));
        return '<stop offset="' + r2(t * 100) + '%" stop-color="' + toHex(col) + '"/>';
      }).join('');
      return '<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" ' +
        'x1="' + r2(p[0]) + '" y1="' + r2(p[1]) + '" x2="' + r2(p[6]) + '" y2="' + r2(p[7]) + '">' +
        stops + '</linearGradient>';
    }

    function shadeDot(p, sign, t) {
      var tg = cubicTangent(p, t);
      var nx = sign * tg[1], ny = -sign * tg[0];
      var nl = Math.sqrt(nx * nx + ny * ny) || 1;
      return (nx / nl) * lx + (ny / nl) * ly;
    }

    return { pieces: pieces, defs: defs };
  }

  function emitWall(out, w, dx, dy) {
    if (w.p) { emitCurveWall(out, w.p, w.ccw, dx, dy); return; }
    var ax = r2(w.x1), ay = r2(w.y1);
    var bx = r2(w.x2), by = r2(w.y2);
    var cx = r2(w.x2 + dx), cy = r2(w.y2 + dy);
    var ex = r2(w.x1 + dx), ey = r2(w.y1 + dy);
    if (w.ccw) {
      out.push('M', ax, ' ', ay, 'L', bx, ' ', by, 'L', cx, ' ', cy, 'L', ex, ' ', ey, 'Z');
    } else {
      out.push('M', ax, ' ', ay, 'L', ex, ' ', ey, 'L', cx, ' ', cy, 'L', bx, ' ', by, 'Z');
    }
  }

  /* Curved band: curve forward, copy shifted by d back. The shifted
   * cubic is the same cubic with shifted control points, so the band
   * is exact and not approximated. Both winding directions describe
   * the same area — see winding normalization. */
  function emitCurveWall(out, p, ccw, dx, dy) {
    var x0 = p[0], y0 = p[1], ax = p[2], ay = p[3];
    var bx = p[4], by = p[5], x1 = p[6], y1 = p[7];
    if (ccw) {
      out.push('M', r2(x0), ' ', r2(y0),
        'C', r2(ax), ' ', r2(ay), ' ', r2(bx), ' ', r2(by), ' ', r2(x1), ' ', r2(y1),
        'L', r2(x1 + dx), ' ', r2(y1 + dy),
        'C', r2(bx + dx), ' ', r2(by + dy), ' ', r2(ax + dx), ' ', r2(ay + dy), ' ',
        r2(x0 + dx), ' ', r2(y0 + dy), 'Z');
    } else {
      out.push('M', r2(x0), ' ', r2(y0),
        'L', r2(x0 + dx), ' ', r2(y0 + dy),
        'C', r2(ax + dx), ' ', r2(ay + dy), ' ', r2(bx + dx), ' ', r2(by + dy), ' ',
        r2(x1 + dx), ' ', r2(y1 + dy),
        'L', r2(x1), ' ', r2(y1),
        'C', r2(bx), ' ', r2(by), ' ', r2(ax), ' ', r2(ay), ' ', r2(x0), ' ', r2(y0), 'Z');
    }
  }

  global.Extruder = {
    buildExtrusion: buildExtrusion,
    parseColor: parseColor,
    toHex: toHex,
    signedArea: signedArea
  };
})(window);
