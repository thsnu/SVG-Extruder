/* svgpath.js — path parsing, arc->bezier, flattening, element->contours
 * No build step, classic script with a global namespace (file:// compatible).
 */
(function (global) {
  'use strict';

  var NUM_RE = /[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][+-]?\d+)?/y;
  var WS_RE = /[\s,]*/y;
  var CMD_RE = /[MmZzLlHhVvCcSsQqTtAa]/;

  /* ---------------------------------------------------------------- Parser */

  // Returns absolute segments: ['M',x,y] ['L',x,y] ['C',x1,y1,x2,y2,x,y] ['Z']
  function parsePathData(d) {
    var segs = [];
    if (!d) return segs;
    var i = 0;
    var n = d.length;

    function skipWs() {
      WS_RE.lastIndex = i;
      var m = WS_RE.exec(d);
      if (m) i = WS_RE.lastIndex;
    }
    function atEnd() { skipWs(); return i >= n; }
    function readNum() {
      skipWs();
      NUM_RE.lastIndex = i;
      var m = NUM_RE.exec(d);
      if (!m) throw new Error('Path: number expected at position ' + i);
      i = NUM_RE.lastIndex;
      return parseFloat(m[0]);
    }
    function readFlag() {
      skipWs();
      var c = d[i];
      if (c === '0' || c === '1') { i++; return c === '1'; }
      return readNum() !== 0;
    }
    function nextIsNum() {
      skipWs();
      if (i >= n) return false;
      var c = d[i];
      return (c >= '0' && c <= '9') || c === '+' || c === '-' || c === '.';
    }

    var cmd = null;
    var x = 0, y = 0, sx = 0, sy = 0;
    var lastC = null;   // last cubic control point (for S)
    var lastQ = null;   // last quadratic control point (for T)

    function pushC(x1, y1, x2, y2, ex, ey) {
      segs.push(['C', x1, y1, x2, y2, ex, ey]);
      lastC = [x2, y2];
      lastQ = null;
      x = ex; y = ey;
    }

    while (!atEnd()) {
      var ch = d[i];
      var isCmdChar = CMD_RE.test(ch);
      if (isCmdChar) { cmd = ch; i++; }
      else if (cmd === null) { break; }
      else if (cmd === 'M') { cmd = 'L'; }
      else if (cmd === 'm') { cmd = 'l'; }
      else if (cmd === 'Z' || cmd === 'z') { break; } // invalid data after Z

      var rel = cmd >= 'a' && cmd <= 'z';
      var C = cmd.toUpperCase();
      var ox = rel ? x : 0, oy = rel ? y : 0;

      switch (C) {
        case 'M': {
          var mx = readNum() + ox, my = readNum() + oy;
          segs.push(['M', mx, my]);
          x = sx = mx; y = sy = my;
          lastC = lastQ = null;
          break;
        }
        case 'L': {
          var lx = readNum() + ox, ly = readNum() + oy;
          segs.push(['L', lx, ly]); x = lx; y = ly;
          lastC = lastQ = null;
          break;
        }
        case 'H': {
          var hx = readNum() + ox;
          segs.push(['L', hx, y]); x = hx;
          lastC = lastQ = null;
          break;
        }
        case 'V': {
          var vy = readNum() + oy;
          segs.push(['L', x, vy]); y = vy;
          lastC = lastQ = null;
          break;
        }
        case 'C': {
          var c1x = readNum() + ox, c1y = readNum() + oy;
          var c2x = readNum() + ox, c2y = readNum() + oy;
          var cex = readNum() + ox, cey = readNum() + oy;
          pushC(c1x, c1y, c2x, c2y, cex, cey);
          break;
        }
        case 'S': {
          var s2x = readNum() + ox, s2y = readNum() + oy;
          var sex = readNum() + ox, sey = readNum() + oy;
          var r1x = lastC ? 2 * x - lastC[0] : x;
          var r1y = lastC ? 2 * y - lastC[1] : y;
          pushC(r1x, r1y, s2x, s2y, sex, sey);
          break;
        }
        case 'Q': {
          var qx = readNum() + ox, qy = readNum() + oy;
          var qex = readNum() + ox, qey = readNum() + oy;
          quadToCubic(qx, qy, qex, qey);
          break;
        }
        case 'T': {
          var tex = readNum() + ox, tey = readNum() + oy;
          var tqx = lastQ ? 2 * x - lastQ[0] : x;
          var tqy = lastQ ? 2 * y - lastQ[1] : y;
          quadToCubic(tqx, tqy, tex, tey);
          break;
        }
        case 'A': {
          var rx = Math.abs(readNum()), ry = Math.abs(readNum());
          var rot = readNum();
          var laf = readFlag(), sf = readFlag();
          var aex = readNum() + ox, aey = readNum() + oy;
          arcToCubics(segs, x, y, rx, ry, rot, laf, sf, aex, aey);
          x = aex; y = aey;
          lastC = lastQ = null;
          break;
        }
        case 'Z': {
          segs.push(['Z']);
          x = sx; y = sy;
          lastC = lastQ = null;
          break;
        }
        default:
          return segs;
      }

      // Repeated parameters of the same command
      if (C !== 'Z' && nextIsNum()) continue;
    }

    function quadToCubic(qx, qy, ex, ey) {
      var c1x = x + (2 / 3) * (qx - x);
      var c1y = y + (2 / 3) * (qy - y);
      var c2x = ex + (2 / 3) * (qx - ex);
      var c2y = ey + (2 / 3) * (qy - ey);
      segs.push(['C', c1x, c1y, c2x, c2y, ex, ey]);
      lastC = [c2x, c2y];
      lastQ = [qx, qy];
      x = ex; y = ey;
    }

    return segs;
  }

  /* ------------------------------------------------------- Arc -> Beziers */

  function arcToCubics(out, x0, y0, rx, ry, angleDeg, largeArc, sweep, x1, y1) {
    if (rx === 0 || ry === 0) { out.push(['L', x1, y1]); return; }
    if (x0 === x1 && y0 === y1) return;

    var phi = (angleDeg * Math.PI) / 180;
    var cosP = Math.cos(phi), sinP = Math.sin(phi);

    var dx2 = (x0 - x1) / 2, dy2 = (y0 - y1) / 2;
    var x1p = cosP * dx2 + sinP * dy2;
    var y1p = -sinP * dx2 + cosP * dy2;

    var rxs = rx * rx, rys = ry * ry;
    var x1ps = x1p * x1p, y1ps = y1p * y1p;
    var lambda = x1ps / rxs + y1ps / rys;
    if (lambda > 1) {
      var s = Math.sqrt(lambda);
      rx *= s; ry *= s; rxs = rx * rx; rys = ry * ry;
    }

    var sign = largeArc === sweep ? -1 : 1;
    var num = rxs * rys - rxs * y1ps - rys * x1ps;
    var den = rxs * y1ps + rys * x1ps;
    var co = sign * Math.sqrt(Math.max(0, num / den));
    var cxp = co * ((rx * y1p) / ry);
    var cyp = co * (-(ry * x1p) / rx);

    var cx = cosP * cxp - sinP * cyp + (x0 + x1) / 2;
    var cy = sinP * cxp + cosP * cyp + (y0 + y1) / 2;

    function angle(ux, uy, vx, vy) {
      var dot = ux * vx + uy * vy;
      var len = Math.sqrt(ux * ux + uy * uy) * Math.sqrt(vx * vx + vy * vy);
      var a = Math.acos(Math.min(1, Math.max(-1, dot / len)));
      return ux * vy - uy * vx < 0 ? -a : a;
    }

    var t1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    var dTheta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
    else if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

    var segCount = Math.ceil(Math.abs(dTheta / (Math.PI / 2)));
    var delta = dTheta / segCount;
    var t = ((4 / 3) * Math.tan(delta / 4));

    var theta = t1;
    var px = x0, py = y0;
    for (var i = 0; i < segCount; i++) {
      var cosT = Math.cos(theta), sinT = Math.sin(theta);
      var theta2 = theta + delta;
      var cosT2 = Math.cos(theta2), sinT2 = Math.sin(theta2);

      var ex = cosP * rx * cosT2 - sinP * ry * sinT2 + cx;
      var ey = sinP * rx * cosT2 + cosP * ry * sinT2 + cy;

      var dx1 = t * (-cosP * rx * sinT - sinP * ry * cosT);
      var dy1 = t * (-sinP * rx * sinT + cosP * ry * cosT);
      var dxe = t * (cosP * rx * sinT2 + sinP * ry * cosT2);
      var dye = t * (sinP * rx * sinT2 - cosP * ry * cosT2);

      out.push(['C', px + dx1, py + dy1, ex + dxe, ey + dye, ex, ey]);
      px = ex; py = ey;
      theta = theta2;
    }
  }

  /* --------------------------------------------------------- Flattening */

  function flattenCubic(out, x0, y0, x1, y1, x2, y2, x3, y3, tolSq, depth) {
    if (depth > 18) { out.push(x3, y3); return; }
    var dx = x3 - x0, dy = y3 - y0;
    var d1 = Math.abs((x1 - x3) * dy - (y1 - y3) * dx);
    var d2 = Math.abs((x2 - x3) * dy - (y2 - y3) * dx);
    var dd = d1 + d2;
    var chordSq = dx * dx + dy * dy;

    if (chordSq > 1e-12) {
      if (dd * dd <= tolSq * chordSq) { out.push(x3, y3); return; }
    } else {
      var e1 = (x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0);
      var e2 = (x2 - x0) * (x2 - x0) + (y2 - y0) * (y2 - y0);
      if (Math.max(e1, e2) <= tolSq) { out.push(x3, y3); return; }
    }

    var x01 = (x0 + x1) / 2, y01 = (y0 + y1) / 2;
    var x12 = (x1 + x2) / 2, y12 = (y1 + y2) / 2;
    var x23 = (x2 + x3) / 2, y23 = (y2 + y3) / 2;
    var xa = (x01 + x12) / 2, ya = (y01 + y12) / 2;
    var xb = (x12 + x23) / 2, yb = (y12 + y23) / 2;
    var xm = (xa + xb) / 2, ym = (ya + yb) / 2;

    flattenCubic(out, x0, y0, x01, y01, xa, ya, xm, ym, tolSq, depth + 1);
    flattenCubic(out, xm, ym, xb, yb, x23, y23, x3, y3, tolSq, depth + 1);
  }

  /* ------------------------------------------------ Segments -> Contours */

  /* Returns two representations of the same edge curve per subpath:
   *   pts  — flattened polygon, for analysis (area, point-in-polygon,
   *          nesting depth, bounds)
   *   segs — the exact edge segments, for the output geometry:
   *            {c:false, x0,y0, x1,y1}                 line
   *            {c:true,  x0,y0, ax,ay, bx,by, x1,y1}   cubic
   *          The list is closed: the last segment ends on the contour's
   *          start point.
   * Both are produced in the same pass, so they share the same index.
   *
   * Also `closed` — whether the subpath was closed via Z. Irrelevant for
   * fills (those are always implicitly closed), but decisive for the
   * stroke outline: open gets caps, closed gets a ring.
   *
   * Subpaths with only two points are kept (a <line> has no area, but
   * very much has a stroke); the fill view filters them out.
   *
   * matrix: {a,b,c,d,e,f} or null
   */
  function segmentsToPaths(segs, m, tol) {
    var out = [];
    var cur = null;
    var tolSq = tol * tol;
    var minDistSq = (tol * 0.25) * (tol * 0.25);

    var ma = m ? m.a : 1, mb = m ? m.b : 0, mc = m ? m.c : 0,
      md = m ? m.d : 1, me = m ? m.e : 0, mf = m ? m.f : 0;

    function tx(x, y) { return ma * x + mc * y + me; }
    function ty(x, y) { return mb * x + md * y + mf; }

    function push(px, py) {
      var len = cur.pts.length;
      if (len >= 2) {
        var ddx = px - cur.pts[len - 2], ddy = py - cur.pts[len - 1];
        if (ddx * ddx + ddy * ddy < minDistSq) return;
      }
      cur.pts.push(px, py);
    }

    // Degenerate segments are dropped; otherwise they'd produce zero-area walls.
    function addLine(x0, y0, x1, y1) {
      var ddx = x1 - x0, ddy = y1 - y0;
      if (ddx * ddx + ddy * ddy < 1e-18) return;
      cur.segs.push({ c: false, x0: x0, y0: y0, x1: x1, y1: y1 });
    }
    function addCubic(x0, y0, ax, ay, bx, by, x1, y1) {
      var sx = Math.max(Math.abs(ax - x0), Math.abs(bx - x0), Math.abs(x1 - x0));
      var sy = Math.max(Math.abs(ay - y0), Math.abs(by - y0), Math.abs(y1 - y0));
      if (sx * sx + sy * sy < 1e-18) return;
      cur.segs.push({ c: true, x0: x0, y0: y0, ax: ax, ay: ay, bx: bx, by: by, x1: x1, y1: y1 });
    }

    function open(px, py) {
      cur = { pts: [px, py], segs: [], sx: px, sy: py, closed: false };
    }
    function close() {
      if (cur && cur.pts.length >= 4) out.push(cur);
      cur = null;
    }

    var cx = 0, cy = 0; // current point in transformed coordinates

    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      switch (s[0]) {
        case 'M': {
          close();
          cx = tx(s[1], s[2]); cy = ty(s[1], s[2]);
          open(cx, cy);
          break;
        }
        case 'L': {
          if (!cur) open(cx, cy);
          var lx = tx(s[1], s[2]), ly = ty(s[1], s[2]);
          addLine(cx, cy, lx, ly);
          cx = lx; cy = ly;
          push(cx, cy);
          break;
        }
        case 'C': {
          if (!cur) open(cx, cy);
          var p1x = tx(s[1], s[2]), p1y = ty(s[1], s[2]);
          var p2x = tx(s[3], s[4]), p2y = ty(s[3], s[4]);
          var p3x = tx(s[5], s[6]), p3y = ty(s[5], s[6]);
          addCubic(cx, cy, p1x, p1y, p2x, p2y, p3x, p3y);
          var tmp = [];
          flattenCubic(tmp, cx, cy, p1x, p1y, p2x, p2y, p3x, p3y, tolSq, 0);
          for (var k = 0; k < tmp.length; k += 2) push(tmp[k], tmp[k + 1]);
          cx = p3x; cy = p3y;
          break;
        }
        case 'Z': {
          if (cur) { cx = cur.sx; cy = cur.sy; cur.closed = true; }
          close();
          break;
        }
      }
    }
    close();

    var res = [];
    for (var c = 0; c < out.length; c++) {
      var ct = out[c];
      // Remove end point == start point (contours are implicitly closed)
      while (ct.pts.length >= 6) {
        var ex = ct.pts[ct.pts.length - 2] - ct.pts[0];
        var ey = ct.pts[ct.pts.length - 1] - ct.pts[1];
        if (ex * ex + ey * ey < minDistSq) ct.pts.length -= 2; else break;
      }
      if (ct.pts.length < 4) continue;
      // Close the edge curve — otherwise a gap opens between the walls at
      // the seam. Tolerance here is deliberately exact, not minDist.
      var last = ct.segs[ct.segs.length - 1];
      if (last) addLineTo(ct, last.x1, last.y1, ct.sx, ct.sy);
      res.push(ct);
    }
    return res;

    function addLineTo(contour, x0, y0, x1, y1) {
      var ddx = x1 - x0, ddy = y1 - y0;
      if (ddx * ddx + ddy * ddy < 1e-18) return;
      contour.segs.push({ c: false, x0: x0, y0: y0, x1: x1, y1: y1 });
    }
  }

  /* ------------------------------------------------- Stroke -> Outline */

  /* The outline of a stroke line is produced by offsetting the contour by
   * half the stroke width to both sides.
   *
   * The self-intersections that appear at concave corners are **not**
   * trimmed. The loops there keep the winding of the rest of the outline
   * (winding number 2 instead of 0) and stay filled under
   * fill-rule:nonzero — the result is the correct area without a single
   * boolean operation. This fits the extrusion, which already works with
   * nonzero and overpainting.
   *
   * The result is polygons, not curves: the parallel curve of a Bézier is
   * itself not a Bézier. Stroke outlines are therefore the only geometry
   * in the output that still depends on curve resolution.
   */

  function areaOf(pts) {
    var a = 0;
    for (var i = 0, n = pts.length; i < n; i += 2) {
      var j = (i + 2) % n;
      a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1];
    }
    return a / 2;
  }

  function reversePoints(pts) {
    var out = [];
    for (var i = pts.length - 2; i >= 0; i -= 2) out.push(pts[i], pts[i + 1]);
    return out;
  }

  function pushPt(out, x, y) {
    var n = out.length;
    if (n >= 2) {
      var dx = x - out[n - 2], dy = y - out[n - 1];
      if (dx * dx + dy * dy < 1e-18) return;
    }
    out.push(x, y);
  }

  // Largest angular step that keeps the chord deviation under tol
  function maxArcStep(r, tol) {
    if (!(r > 0)) return Math.PI / 2;
    var c = 1 - (tol > 0 ? tol : r / 100) / r;
    if (c < -1) c = -1; else if (c > 1) c = 1;
    var step = 2 * Math.acos(c);
    if (!(step > 0.02)) return 0.02;
    return step > Math.PI / 2 ? Math.PI / 2 : step;
  }

  // Intermediate points of an arc around (vx,vy) from A to B, shortest way
  function arcBetween(out, vx, vy, ax, ay, bx, by, r, tol) {
    var a0 = Math.atan2(ay - vy, ax - vx);
    var a1 = Math.atan2(by - vy, bx - vx);
    var d = a1 - a0;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    var k = Math.ceil(Math.abs(d) / maxArcStep(r, tol));
    for (var i = 1; i < k; i++) {
      var a = a0 + (d * i) / k;
      pushPt(out, vx + Math.cos(a) * r, vy + Math.sin(a) * r);
    }
  }

  function circleContour(cx, cy, r, tol) {
    var k = Math.max(8, Math.ceil((2 * Math.PI) / maxArcStep(r, tol)));
    var out = [];
    for (var i = 0; i < k; i++) {
      var a = (2 * Math.PI * i) / k;
      out.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    return out;
  }

  // Segments with precomputed left normal of length h
  function offsetSegs(pts, closed, h) {
    var n = pts.length / 2;
    var count = closed ? n : n - 1;
    var segs = [];
    for (var i = 0; i < count; i++) {
      var j = (i + 1) % n;
      var ax = pts[2 * i], ay = pts[2 * i + 1];
      var bx = pts[2 * j], by = pts[2 * j + 1];
      var dx = bx - ax, dy = by - ay;
      var L = Math.sqrt(dx * dx + dy * dy);
      if (L < 1e-12) continue;
      dx /= L; dy /= L;
      segs.push({
        ax: ax, ay: ay, bx: bx, by: by,
        dx: dx, dy: dy, nx: -dy * h, ny: dx * h
      });
    }
    return segs;
  }

  /* Intersection of the two offset lines: V + (n_prev + n_cur) / (1 + dot).
   * Its distance to V is h / cos(phi/2) = h / sqrt((1 + dot) / 2) — the
   * same quantity SVG caps as the miter length. */
  function offsetCorner(out, prev, cur, vx, vy, s, limit) {
    if (!(s > 1e-9) || 1 / Math.sqrt(s / 2) > limit) return false;
    pushPt(out, vx + (prev.nx + cur.nx) / s, vy + (prev.ny + cur.ny) / s);
    return true;
  }

  /* Transition between two offset edges. Assumes a left normal (h > 0),
   * so: left turn = concave side, right turn = convex side.
   *
   * Convex leaves a gap that linejoin fills. Concave overlaps the offset
   * edges — here trimming to the intersection point *must* happen. Just
   * connecting A and B would cap the corner: the resulting loop runs the
   * opposite way and would, under nonzero, cancel a triangle out of the
   * stroke. (The well-known "nonzero cleans that up" trick applies to
   * expansions; the inside of a closed stroke, however, is an erosion.) */
  function emitJoin(out, prev, cur, h, opt, tol) {
    var vx = cur.ax, vy = cur.ay;
    var ax = vx + prev.nx, ay = vy + prev.ny;   // end of the previous offset edge
    var bx = vx + cur.nx, by = vy + cur.ny;     // start of the next
    var cross = prev.dx * cur.dy - prev.dy * cur.dx;
    var s = 1 + prev.dx * cur.dx + prev.dy * cur.dy;

    // Concave and miter both end up at the same intersection point, which
    // *replaces* A and B: concave out of necessity (otherwise the corner
    // gets capped), miter because that's exactly what a miter is — both
    // edges extended to their intersection.
    if (cross > 0) {
      // The limit here isn't a style choice but an escape hatch for sharp
      // spikes whose inside is degenerate anyway.
      if (offsetCorner(out, prev, cur, vx, vy, s, 20)) return;
    } else if (cross < 0 && opt.join === 'miter') {
      if (offsetCorner(out, prev, cur, vx, vy, s, opt.miterLimit)) return;
    }

    // What's left: straight ahead (A == B), bevel, blown miterLimit,
    // round, and the degenerate U-turn.
    pushPt(out, ax, ay);
    if (cross < 0 && opt.join === 'round') {
      arcBetween(out, vx, vy, ax, ay, bx, by, h, tol);
    }
    pushPt(out, bx, by);
  }

  /* Edge endpoints are each set by the transition, so that a trimmed
   * concave corner really *replaces* A and B instead of leaving
   * zero-area spikes behind — those would be invisible for the fill, but
   * would get stood up as a wall when extruded. */
  function emitSide(out, segs, closed, h, opt, tol) {
    var n = segs.length;
    for (var i = 0; i < n; i++) {
      var s = segs[i];
      var prev = i > 0 ? segs[i - 1] : (closed ? segs[n - 1] : null);
      if (prev) emitJoin(out, prev, s, h, opt, tol);
      else pushPt(out, s.ax + s.nx, s.ay + s.ny);
      if (i === n - 1 && !closed) pushPt(out, s.bx + s.nx, s.by + s.ny);
    }
  }

  /* Cap at the end of seg: from V+n to V-n. The end point V-n is set by
   * the next side itself (its first segment runs backwards, its left
   * normal is exactly -n), so only the intermediate geometry goes here. */
  function emitCap(out, seg, h, opt, tol) {
    var vx = seg.bx, vy = seg.by;
    if (opt.cap === 'round') {
      // Semicircle across the direction of travel: from n to -n turns
      // clockwise, because n x d = -1.
      var a0 = Math.atan2(seg.ny, seg.nx);
      var k = Math.max(2, Math.ceil(Math.PI / maxArcStep(h, tol)));
      for (var i = 1; i < k; i++) {
        var a = a0 - (Math.PI * i) / k;
        pushPt(out, vx + Math.cos(a) * h, vy + Math.sin(a) * h);
      }
    } else if (opt.cap === 'square') {
      pushPt(out, vx + seg.nx + seg.dx * h, vy + seg.ny + seg.dy * h);
      pushPt(out, vx - seg.nx + seg.dx * h, vy - seg.ny + seg.dy * h);
    }
    // butt: nothing
  }

  /* opt: { width, join:'miter'|'round'|'bevel', cap:'butt'|'round'|'square',
   *        miterLimit, tol }
   * Returns: array of polygons (point lists) */
  function strokeOutline(pts, closed, opt) {
    var h = opt.width / 2;
    if (!(h > 0) || pts.length < 4) return [];
    var tol = opt.tol > 0 ? opt.tol : h / 50;

    if (closed) {
      // Two rings: run forward and backward, so oppositely wound —
      // nonzero turns this into the ring-with-hole.
      var res = [];
      var sign = areaOf(pts) < 0 ? -1 : 1;
      [pts, reversePoints(pts)].forEach(function (p, idx) {
        var segs = offsetSegs(p, true, h);
        if (segs.length < 2) return;
        var loop = [];
        emitSide(loop, segs, true, h, opt, tol);
        if (loop.length < 6) return;
        // If the stroke is wider than the shape, the inner side flips
        // inside out. Recognizable by the area's sign flipping relative
        // to expectation; then it's better dropped than turned into an
        // inverted hole.
        var want = idx === 0 ? sign : -sign;
        if ((areaOf(loop) < 0 ? -1 : 1) !== want) return;
        res.push(loop);
      });
      return res;
    }

    var fwd = offsetSegs(pts, false, h);
    if (!fwd.length) {
      return opt.cap === 'round' ? [circleContour(pts[0], pts[1], h, tol)] : [];
    }
    var rev = offsetSegs(reversePoints(pts), false, h);
    var out = [];
    emitSide(out, fwd, false, h, opt, tol);
    emitCap(out, fwd[fwd.length - 1], h, opt, tol);
    emitSide(out, rev, false, h, opt, tol);
    emitCap(out, rev[rev.length - 1], h, opt, tol);
    return out.length >= 6 ? [out] : [];
  }

  // Only the flattened polygons with area (analysis/fill view)
  function segmentsToContours(segs, m, tol) {
    return segmentsToPaths(segs, m, tol)
      .filter(function (c) { return c.pts.length >= 6; })
      .map(function (c) { return c.pts; });
  }

  /* ------------------------------------------ Basic shapes -> path data */

  function num(el, name, def) {
    var v = el.getAttribute(name);
    if (v === null || v === '') return def;
    var f = parseFloat(v);
    return isNaN(f) ? def : f;
  }

  function elementToPathData(el) {
    var tag = el.tagName.toLowerCase();
    switch (tag) {
      case 'path':
        return el.getAttribute('d') || '';
      case 'rect': {
        var x = num(el, 'x', 0), y = num(el, 'y', 0);
        var w = num(el, 'width', 0), h = num(el, 'height', 0);
        if (w <= 0 || h <= 0) return '';
        var rx = el.hasAttribute('rx') ? num(el, 'rx', 0) : null;
        var ry = el.hasAttribute('ry') ? num(el, 'ry', 0) : null;
        if (rx === null && ry === null) {
          return 'M' + x + ' ' + y + 'H' + (x + w) + 'V' + (y + h) + 'H' + x + 'Z';
        }
        if (rx === null) rx = ry;
        if (ry === null) ry = rx;
        rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
        return 'M' + (x + rx) + ' ' + y +
          'H' + (x + w - rx) + 'A' + rx + ' ' + ry + ' 0 0 1 ' + (x + w) + ' ' + (y + ry) +
          'V' + (y + h - ry) + 'A' + rx + ' ' + ry + ' 0 0 1 ' + (x + w - rx) + ' ' + (y + h) +
          'H' + (x + rx) + 'A' + rx + ' ' + ry + ' 0 0 1 ' + x + ' ' + (y + h - ry) +
          'V' + (y + ry) + 'A' + rx + ' ' + ry + ' 0 0 1 ' + (x + rx) + ' ' + y + 'Z';
      }
      case 'circle': {
        var ccx = num(el, 'cx', 0), ccy = num(el, 'cy', 0), r = num(el, 'r', 0);
        if (r <= 0) return '';
        return 'M' + (ccx - r) + ' ' + ccy +
          'A' + r + ' ' + r + ' 0 0 1 ' + (ccx + r) + ' ' + ccy +
          'A' + r + ' ' + r + ' 0 0 1 ' + (ccx - r) + ' ' + ccy + 'Z';
      }
      case 'ellipse': {
        var ex = num(el, 'cx', 0), ey = num(el, 'cy', 0);
        var erx = num(el, 'rx', 0), ery = num(el, 'ry', 0);
        if (erx <= 0 || ery <= 0) return '';
        return 'M' + (ex - erx) + ' ' + ey +
          'A' + erx + ' ' + ery + ' 0 0 1 ' + (ex + erx) + ' ' + ey +
          'A' + erx + ' ' + ery + ' 0 0 1 ' + (ex - erx) + ' ' + ey + 'Z';
      }
      case 'line': {
        return 'M' + num(el, 'x1', 0) + ' ' + num(el, 'y1', 0) +
          'L' + num(el, 'x2', 0) + ' ' + num(el, 'y2', 0);
      }
      case 'polygon':
      case 'polyline': {
        var pts = (el.getAttribute('points') || '').trim();
        if (!pts) return '';
        var vals = pts.split(/[\s,]+/).map(parseFloat).filter(function (v) { return !isNaN(v); });
        if (vals.length < 4) return '';
        var d = 'M' + vals[0] + ' ' + vals[1];
        for (var i = 2; i + 1 < vals.length; i += 2) d += 'L' + vals[i] + ' ' + vals[i + 1];
        if (tag === 'polygon') d += 'Z';
        return d;
      }
      default:
        return '';
    }
  }

  global.SvgPath = {
    parsePathData: parsePathData,
    segmentsToContours: segmentsToContours,
    segmentsToPaths: segmentsToPaths,
    elementToPathData: elementToPathData,
    strokeOutline: strokeOutline,
    contoursFromElement: function (el, matrix, tol) {
      return geometryFromElement(el, matrix, tol).contours;
    },
    geometryFromElement: geometryFromElement,
    strokeContours: strokeContours
  };

  /* { contours, curves } — same index, only subpaths with area (fill)
   * { paths }            — all subpaths incl. pure lines, for the stroke
   */
  function geometryFromElement(el, matrix, tol) {
    var empty = { contours: [], curves: [], paths: [] };
    var d = elementToPathData(el);
    if (!d) return empty;
    var segs;
    try { segs = parsePathData(d); } catch (e) { return empty; }
    var paths = segmentsToPaths(segs, matrix, tol);
    var filled = paths.filter(function (p) { return p.pts.length >= 6; });
    return {
      contours: filled.map(function (p) { return p.pts; }),
      curves: filled.map(function (p) { return p.segs; }),
      paths: paths
    };
  }

  function strokeContours(geo, opt) {
    var out = [];
    for (var i = 0; i < geo.paths.length; i++) {
      var p = geo.paths[i];
      var cs = strokeOutline(p.pts, p.closed, opt);
      for (var j = 0; j < cs.length; j++) out.push(cs[j]);
    }
    return out;
  }
})(window);
