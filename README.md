# Extruder

A tool that extrudes an SVG file. It creates curved side surfaces from the edges, rather than an offset shadow copy. The elements of the original SVG file always remain on the topmost layer.

**Website:** https://thsnu.github.io/SVG-Extruder/

<img width="2116" height="1344" alt="screenshot" src="https://github.com/user-attachments/assets/335191a9-8a93-4628-a5bf-0f26b4cb6b89" />


## Start

```bash
python3 -m http.server 8931
```

Then open <http://localhost:8931>. `index.html` also works by
double-clicking (`file://`); the only thing that won't work then is
auto-loading `test.svg`, since the browser blocks `fetch` there — just
drag the file into the window instead.

## Controls

| Control | Effect |
| --- | --- |
| **Angle** | Extrusion direction, 0° = right, 90° = down. Default **45° (bottom right)** |
| **Depth** | Length of the extrusion vector, as % of the shorter viewBox side |
| **Mode** | *Shaded* = each side face lit according to its normal, *Flat* = single color |
| **Darkening** | how much the body is darkened relative to the original color |
| **Light angle / Contrast** | lighting in shaded mode |
| **Custom body color** | overrides the color automatically derived from the fill color |
| **Curve resolution** | flattening tolerance for Béziers/arcs |
| **Remove hidden back walls** | halves the data size (see below) |

Export as SVG or PNG.

## Method

The body is the **Minkowski sum** of the filled area with the
extrusion vector `d`. It is made up of

1. the **base area** — the original shifted by `d`, winding preserved
   (so holes stay holes), and
2. one **side wall** per contour edge: the parallelogram
   `p1 → p2 → p2+d → p1+d`.

The unaltered original content is then laid on top as the top face.

Details that keep the result clean:

* **Winding normalization** — all wall parallelograms are brought to
  the same winding direction. Without this, overlapping walls under
  `fill-rule:nonzero` would cancel each other out and tear holes into
  the body.
* **Holes** — the edges of inner contours also produce walls that
  sweep into the hole. This makes the hole travel along correctly
  instead of showing through.
* **Back-wall removal** — the base area plus all *front* walls
  (`n·d > 0`) already fully cover the swept region. The outer normal
  `n` is not derived from the raw winding direction but from the
  contours' nesting depth (point-in-polygon), so files with
  `fill-rule:evenodd` and arbitrary windings are handled correctly too.
* **Painter's order** — for shading, walls are sorted by the
  projection of their source edge onto the extrusion axis. If an
  image point lies on two walls, it belongs to the one whose source
  edge lies further in the direction of `d`. Adjacent walls of the
  same brightness level are merged into a single path.

## Files

```
index.html         UI
css/style.css
js/svgpath.js      Path parser (incl. A→Bézier), adaptive flattening,
                   basic shapes (rect/circle/ellipse/line/poly*) → contours
js/extruder.js     Extrusion geometry, lighting, color logic
js/app.js          Import, analysis (CTM, fill colors), rendering, export
test.svg           Example file
```

## Limits

* `<text>` is not extruded — convert it to paths beforehand.
* Outlines (`stroke`) are not part of the silhouette; only fills are
  extruded.
* `clip-path` / `mask` have no effect on the body.
* Gradient fills: the body gets the averaged gradient color.
* Loaded SVGs are sanitized before mounting (`<script>`, `on*`
  attributes, `javascript:` URLs removed); contained `<style>` rules
  are rewritten to target `.extr-scope`.

Created by {ths} Thomas Schostok, www.ths.works, www.ths.nu
