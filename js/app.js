/* app.js — UI, SVG import, analysis, rendering, export */
(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var XLINK_NS = 'http://www.w3.org/1999/xlink';

  var GEOM_TAGS = ['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'];
  var NON_RENDER_PARENTS = ['defs', 'clippath', 'mask', 'marker', 'pattern', 'symbol'];

  /* ------------------------------------------------------------ State */

  var state = {
    fileName: 'extrusion',
    sourceRoot: null,   // <svg> in the hidden host (analyzable)
    viewBox: null,      // {x,y,w,h}
    shapes: [],         // [{contours, curves, color}]
    stats: { shapes: 0, contours: 0, edges: 0 },
    outSvg: null,
    bodyGroup: null,
    topGroup: null
  };

  var el = {};
  var rafPending = false;

  function $(id) { return document.getElementById(id); }

  document.addEventListener('DOMContentLoaded', init);

  function init() {
    [
      'host', 'stage', 'preview', 'drop', 'fileInput', 'btnOpen', 'btnExample',
      'angle', 'angleOut', 'depth', 'depthOut', 'depthUnits',
      'mode', 'light', 'lightOut', 'lightRow', 'contrast', 'contrastOut', 'contrastRow',
      'darkness', 'darknessOut', 'useCustom', 'customColor',
      'quality', 'qualityOut', 'cull', 'bg', 'btnSvg', 'btnPng', 'stats', 'warn', 'empty'
    ].forEach(function (id) { el[id] = $(id); });

    // Sliders
    ['angle', 'depth', 'light', 'contrast', 'darkness'].forEach(function (k) {
      el[k].addEventListener('input', function () { syncLabels(); schedule(); });
    });
    el.quality.addEventListener('input', function () {
      syncLabels();
      reanalyze();
    });
    el.mode.addEventListener('change', function () { syncLabels(); schedule(); });
    el.cull.addEventListener('change', schedule);
    el.useCustom.addEventListener('change', function () { syncLabels(); schedule(); });
    el.customColor.addEventListener('input', function () {
      el.useCustom.checked = true; syncLabels(); schedule();
    });
    el.bg.addEventListener('change', function () {
      el.stage.className = 'stage bg-' + el.bg.value;
    });

    // Angle presets
    Array.prototype.forEach.call(document.querySelectorAll('[data-angle]'), function (b) {
      b.addEventListener('click', function () {
        el.angle.value = b.getAttribute('data-angle');
        syncLabels(); schedule();
      });
    });

    // File handling
    el.btnOpen.addEventListener('click', function () { el.fileInput.click(); });
    el.fileInput.addEventListener('change', function (e) {
      if (e.target.files && e.target.files[0]) readFile(e.target.files[0]);
      el.fileInput.value = '';
    });
    el.btnExample.addEventListener('click', loadExample);

    var dragDepth = 0;
    window.addEventListener('dragenter', function (e) {
      e.preventDefault(); dragDepth++; el.drop.classList.add('active');
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('dragleave', function (e) {
      e.preventDefault(); dragDepth--; if (dragDepth <= 0) el.drop.classList.remove('active');
    });
    window.addEventListener('drop', function (e) {
      e.preventDefault(); dragDepth = 0; el.drop.classList.remove('active');
      var dt = e.dataTransfer;
      if (dt.files && dt.files.length) { readFile(dt.files[0]); return; }
      var txt = dt.getData('text/plain');
      if (txt && txt.indexOf('<svg') >= 0) loadSvgText(txt, 'pasted');
    });

    el.btnSvg.addEventListener('click', exportSvg);
    el.btnPng.addEventListener('click', exportPng);

    syncLabels();
    loadExample(true);
  }

  /* ------------------------------------------------------------ Loading */

  function readFile(file) {
    if (!/\.svg$/i.test(file.name) && file.type !== 'image/svg+xml') {
      warn('Please drop an SVG file.');
      return;
    }
    var fr = new FileReader();
    fr.onload = function () {
      loadSvgText(String(fr.result), file.name.replace(/\.svg$/i, ''));
    };
    fr.onerror = function () { warn('The file could not be read.'); };
    fr.readAsText(file);
  }

  function loadExample(silent) {
    fetch('test.svg')
      .then(function (r) {
        if (!r.ok) throw new Error(r.status);
        return r.text();
      })
      .then(function (t) { loadSvgText(t, 'test'); })
      .catch(function () {
        if (!silent) {
          warn('test.svg could not be loaded (the browser blocks access over ' +
            'file:// — please drop the file via drag & drop or use a local ' +
            'server).');
        }
      });
  }

  function loadSvgText(text, name) {
    var doc;
    try {
      doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    } catch (e) {
      warn('The SVG could not be parsed.'); return;
    }
    if (doc.getElementsByTagName('parsererror').length || !doc.documentElement ||
      doc.documentElement.tagName.toLowerCase() !== 'svg') {
      warn('Invalid SVG file.'); return;
    }

    var root = doc.documentElement;
    sanitize(root);
    expandUses(root);

    state.fileName = name || 'extrusion';
    state.sourceRoot = document.importNode(root, true);

    el.host.innerHTML = '';
    el.host.appendChild(state.sourceRoot);
    if (state.sourceRoot.classList) state.sourceRoot.classList.add('extr-scope');

    // Read the viewBox while the original dimensions are still unchanged
    state.viewBox = readViewBox(state.sourceRoot);

    // Then fix the host size for a stable CTM calculation
    state.sourceRoot.style.width = '1000px';
    state.sourceRoot.style.height = '1000px';
    warn('');
    el.empty.style.display = 'none';

    buildOutputSkeleton();
    reanalyze();
  }

  // Remove scripts and event attributes (SVG gets attached into the document)
  function sanitize(root) {
    var bad = root.querySelectorAll('script, foreignObject');
    Array.prototype.forEach.call(bad, function (n) { n.parentNode.removeChild(n); });
    var all = root.querySelectorAll('*');
    Array.prototype.forEach.call([root].concat(Array.prototype.slice.call(all)), function (n) {
      Array.prototype.slice.call(n.attributes || []).forEach(function (a) {
        var nm = a.name.toLowerCase();
        if (nm.indexOf('on') === 0) n.removeAttribute(a.name);
        if ((nm === 'href' || nm === 'xlink:href') && /^\s*javascript:/i.test(a.value)) {
          n.removeAttribute(a.name);
        }
      });
    });
    // Keep <style> scoped so rules don't leak into the document
    Array.prototype.forEach.call(root.querySelectorAll('style'), function (s) {
      s.textContent = scopeCss(s.textContent);
    });
  }

  function scopeCss(css) {
    if (!css) return css;
    return css.replace(/(^|\})([^@{}]+)\{/g, function (m, brace, sel) {
      var scoped = sel.split(',').map(function (s) {
        s = s.trim();
        if (!s) return s;
        return '.extr-scope ' + s;
      }).join(',');
      return brace + scoped + '{';
    });
  }

  // Resolve <use> so the referenced geometry becomes analyzable
  function expandUses(root) {
    for (var pass = 0; pass < 4; pass++) {
      var uses = root.querySelectorAll('use');
      if (!uses.length) return;
      var changed = false;
      Array.prototype.forEach.call(uses, function (u) {
        var href = u.getAttribute('href') || u.getAttributeNS(XLINK_NS, 'href') ||
          u.getAttribute('xlink:href');
        if (!href || href[0] !== '#') return;
        var ref = root.querySelector('[id="' + href.slice(1).replace(/"/g, '\\"') + '"]');
        if (!ref || ref.contains(u)) return;

        var g = root.ownerDocument.createElementNS(SVG_NS, 'g');
        Array.prototype.slice.call(u.attributes).forEach(function (a) {
          var nm = a.name.toLowerCase();
          if (['href', 'xlink:href', 'x', 'y', 'width', 'height', 'id', 'transform'].indexOf(nm) < 0) {
            g.setAttribute(a.name, a.value);
          }
        });
        var tr = u.getAttribute('transform') || '';
        var ux = parseFloat(u.getAttribute('x') || 0) || 0;
        var uy = parseFloat(u.getAttribute('y') || 0) || 0;
        if (ux || uy) tr += ' translate(' + ux + ',' + uy + ')';
        if (tr.trim()) g.setAttribute('transform', tr.trim());

        var clone = ref.cloneNode(true);
        if (clone.tagName.toLowerCase() === 'symbol' || clone.tagName.toLowerCase() === 'svg') {
          var inner = root.ownerDocument.createElementNS(SVG_NS, 'g');
          while (clone.firstChild) inner.appendChild(clone.firstChild);
          clone = inner;
        }
        stripIds(clone);
        g.appendChild(clone);
        u.parentNode.replaceChild(g, u);
        changed = true;
      });
      if (!changed) return;
    }
  }

  function stripIds(node) {
    if (node.removeAttribute) node.removeAttribute('id');
    Array.prototype.forEach.call(node.querySelectorAll ? node.querySelectorAll('[id]') : [],
      function (n) { n.removeAttribute('id'); });
  }

  function readViewBox(root) {
    var vb = root.getAttribute('viewBox');
    if (vb) {
      var p = vb.trim().split(/[\s,]+/).map(parseFloat);
      if (p.length === 4 && p.every(function (v) { return !isNaN(v); }) && p[2] > 0 && p[3] > 0) {
        return { x: p[0], y: p[1], w: p[2], h: p[3] };
      }
    }
    var wa = root.getAttribute('width') || '';
    var ha = root.getAttribute('height') || '';
    if (wa.indexOf('%') < 0 && ha.indexOf('%') < 0) {
      var w = parseFloat(wa);
      var h = parseFloat(ha);
      if (w > 0 && h > 0) return { x: 0, y: 0, w: w, h: h };
    }
    try {
      var b = root.getBBox();
      if (b.width > 0 && b.height > 0) {
        return { x: b.x, y: b.y, w: b.width, h: b.height };
      }
    } catch (e) { /* ignored */ }
    return { x: 0, y: 0, w: 100, h: 100 };
  }

  /* --------------------------------------------------------- Analysis */

  function reanalyze() {
    if (!state.sourceRoot) return;
    var refSize = Math.min(state.viewBox.w, state.viewBox.h);
    var q = parseFloat(el.quality.value);         // 0.25 .. 4
    var tol = (refSize * 0.0025) / q;

    var root = state.sourceRoot;
    var rootCTM = root.getScreenCTM();
    var inv = rootCTM ? rootCTM.inverse() : null;

    var shapes = [];
    var contourCount = 0, edgeCount = 0;
    var hasText = false, hasDash = false, hasClip = false;

    var nodes = root.querySelectorAll(GEOM_TAGS.join(',') + ',text,tspan');
    Array.prototype.forEach.call(nodes, function (node) {
      var tag = node.tagName.toLowerCase();
      if (tag === 'text' || tag === 'tspan') {
        if (tag === 'text' && (node.textContent || '').trim()) hasText = true;
        return;
      }
      if (inNonRenderContext(node)) return;

      var cs = window.getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      if (parseFloat(cs.opacity) === 0) return;
      if (node.closest && node.closest('[clip-path],[mask]')) hasClip = true;

      var fillCol = resolvePaint(node, cs, 'fill');
      var strokeCol = resolvePaint(node, cs, 'stroke');
      var strokeW = parseFloat(cs.strokeWidth);
      if (!(strokeW > 0)) strokeCol = null;
      if (!fillCol && !strokeCol) return;
      if (strokeCol && cs.strokeDasharray && cs.strokeDasharray !== 'none') {
        hasDash = true;
      }

      var m = null;
      if (inv) {
        var scm = node.getScreenCTM();
        if (scm) {
          var t = inv.multiply(scm);
          m = { a: t.a, b: t.b, c: t.c, d: t.d, e: t.e, f: t.f };
        }
      }

      // contours = flattened polygon (analysis), curves = exact edge curve
      // (output geometry); resolution now only drives the former.
      // paths additionally holds pure line subpaths for the stroke.
      var geo = window.SvgPath.geometryFromElement(node, m, tol);
      if (!geo.paths.length) return;

      if (fillCol && geo.contours.length) {
        account(geo.contours);
        shapes.push({ contours: geo.contours, curves: geo.curves, color: fillCol });
      }

      // Stroke after the fill — same order as SVG painting.
      if (strokeCol) {
        // Strictly speaking, non-uniform transforms produce a stroke of
        // uneven width; sqrt(|det|) is the usual approximation.
        var sc = m ? Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) : 1;
        if (!(sc > 0)) sc = 1;
        var outline = window.SvgPath.strokeContours(geo, {
          width: strokeW * sc,
          join: cs.strokeLinejoin || 'miter',
          cap: cs.strokeLinecap || 'butt',
          miterLimit: parseFloat(cs.strokeMiterlimit) || 4,
          tol: tol
        });
        if (outline.length) {
          account(outline);
          // curves: null → the extruder falls back to polygon edges.
          // Parallel curves are not Bézier curves, so exact isn't possible here.
          shapes.push({ contours: outline, curves: null, color: strokeCol });
        }
      }
    });

    function account(contours) {
      contourCount += contours.length;
      for (var i = 0; i < contours.length; i++) edgeCount += contours[i].length / 2;
    }

    state.shapes = shapes;
    state.stats = { shapes: shapes.length, contours: contourCount, edges: edgeCount };

    var msgs = [];
    if (hasText) msgs.push('Contains <text> elements — these are not extruded. ' +
      'Please convert them to paths in your drawing program.');
    if (hasDash) msgs.push('stroke-dasharray is not evaluated — the outline ' +
      'is extruded as a continuous stroke.');
    if (hasClip) msgs.push('clip-path / mask is not applied to the body.');
    if (!shapes.length) msgs.push('No filled shapes found.');
    warn(msgs.join(' '));

    updateDepthUnits();
    render();
  }

  function inNonRenderContext(node) {
    var p = node.parentNode;
    while (p && p.nodeType === 1) {
      if (NON_RENDER_PARENTS.indexOf(p.tagName.toLowerCase()) >= 0) return true;
      p = p.parentNode;
    }
    return false;
  }

  // which: 'fill' | 'stroke'
  function resolvePaint(node, cs, which) {
    var paint = which === 'stroke' ? cs.stroke : cs.fill;
    var col = null;

    if (paint && paint.indexOf('url(') === 0) {
      col = averageGradient(paint);
    } else {
      col = window.Extruder.parseColor(paint);
    }
    if (!col) return null;

    var po = parseFloat(which === 'stroke' ? cs.strokeOpacity : cs.fillOpacity);
    if (!isNaN(po)) col.a *= po;

    // Factor in ancestor opacity
    var p = node;
    while (p && p.nodeType === 1 && p !== state.sourceRoot.parentNode) {
      var o = parseFloat(window.getComputedStyle(p).opacity);
      if (!isNaN(o)) col.a *= o;
      p = p.parentNode;
    }
    if (col.a <= 0.01) return null;
    return col;
  }

  function averageGradient(urlStr) {
    var m = /url\(["']?#([^)"']+)["']?\)/.exec(urlStr);
    if (!m) return { r: 128, g: 128, b: 128, a: 1 };
    var g = state.sourceRoot.querySelector('[id="' + m[1].replace(/"/g, '\\"') + '"]');
    if (!g) return { r: 128, g: 128, b: 128, a: 1 };
    var stops = g.querySelectorAll('stop');
    if (!stops.length) return { r: 128, g: 128, b: 128, a: 1 };
    var r = 0, gg = 0, b = 0, a = 0, n = 0;
    Array.prototype.forEach.call(stops, function (s) {
      var scs = window.getComputedStyle(s);
      var c = window.Extruder.parseColor(scs.stopColor || s.getAttribute('stop-color'));
      if (!c) return;
      var so = parseFloat(scs.stopOpacity);
      r += c.r; gg += c.g; b += c.b; a += c.a * (isNaN(so) ? 1 : so); n++;
    });
    if (!n) return { r: 128, g: 128, b: 128, a: 1 };
    return { r: r / n, g: gg / n, b: b / n, a: a / n };
  }

  /* --------------------------------------------------------- Output */

  function buildOutputSkeleton() {
    el.preview.innerHTML = '';
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('xmlns', SVG_NS);
    svg.setAttribute('xmlns:xlink', XLINK_NS);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('class', 'extr-scope');

    var body = document.createElementNS(SVG_NS, 'g');
    body.setAttribute('id', 'extrusion-body');
    var top = document.createElementNS(SVG_NS, 'g');
    top.setAttribute('id', 'original');

    // Carry over the original content (incl. defs/gradients)
    var src = state.sourceRoot;
    for (var i = 0; i < src.childNodes.length; i++) {
      top.appendChild(src.childNodes[i].cloneNode(true));
    }

    svg.appendChild(body);
    svg.appendChild(top);
    el.preview.appendChild(svg);

    state.outSvg = svg;
    state.bodyGroup = body;
    state.topGroup = top;
  }

  function currentVector() {
    var angle = parseFloat(el.angle.value);
    var refSize = state.viewBox ? Math.min(state.viewBox.w, state.viewBox.h) : 100;
    var depth = (parseFloat(el.depth.value) / 100) * refSize;
    var a = (angle * Math.PI) / 180;
    return { dx: Math.cos(a) * depth, dy: Math.sin(a) * depth, depth: depth, angle: angle };
  }

  function schedule() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () { rafPending = false; render(); });
  }

  function render() {
    if (!state.outSvg || !state.viewBox) return;
    var v = currentVector();
    var vb = state.viewBox;

    // Expand the viewBox so the body doesn't get clipped
    var minX = vb.x + Math.min(0, v.dx);
    var minY = vb.y + Math.min(0, v.dy);
    var w = vb.w + Math.abs(v.dx);
    var h = vb.h + Math.abs(v.dy);
    state.outSvg.setAttribute('viewBox',
      round(minX) + ' ' + round(minY) + ' ' + round(w) + ' ' + round(h));

    var custom = el.useCustom.checked ? window.Extruder.parseColor(el.customColor.value) : null;

    var built = window.Extruder.buildExtrusion(state.shapes, {
      dx: v.dx,
      dy: v.dy,
      mode: el.mode.value,
      darkness: parseFloat(el.darkness.value) / 100,
      lightAngle: parseFloat(el.light.value),
      contrast: parseFloat(el.contrast.value) / 100,
      overrideColor: custom,
      cull: el.cull.checked
    });
    var pieces = built.pieces;

    var out = [];
    if (built.defs.length) out.push('<defs>', built.defs.join(''), '</defs>');
    for (var i = 0; i < pieces.length; i++) {
      var p = pieces[i];
      out.push('<path d="', p.d, '" fill="', p.fill, '"');
      if (p.opacity < 0.999) out.push(' fill-opacity="', round(p.opacity), '"');
      out.push(' shape-rendering="geometricPrecision"/>');
    }
    state.bodyGroup.innerHTML = out.join('');

    var bytes = 0;
    for (var k = 0; k < pieces.length; k++) bytes += pieces[k].d.length;
    el.stats.textContent = state.stats.shapes + ' shapes · ' +
      state.stats.contours + ' contours · ' + state.stats.edges + ' edges · ' +
      pieces.length + ' faces · ' + Math.round(bytes / 1024) + ' KB path data';
  }

  function round(v) { return Math.round(v * 100) / 100; }

  /* ---------------------------------------------------------- Export */

  function serializeOutput() {
    // class="extr-scope" is kept: the original's <style> rules are rewritten
    // to target it, so they still apply in the exported file.
    var clone = state.outSvg.cloneNode(true);
    var vb = clone.getAttribute('viewBox').split(' ').map(parseFloat);
    clone.setAttribute('width', round(vb[2]));
    clone.setAttribute('height', round(vb[3]));
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      new XMLSerializer().serializeToString(clone);
  }

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function exportSvg() {
    if (!state.outSvg) return;
    download(new Blob([serializeOutput()], { type: 'image/svg+xml' }),
      state.fileName + '-extruded.svg');
  }

  function exportPng() {
    if (!state.outSvg) return;
    var svgText = serializeOutput();
    var vb = state.outSvg.getAttribute('viewBox').split(' ').map(parseFloat);
    var scale = Math.min(4, Math.max(1, 2000 / vb[2]));
    var cw = Math.max(1, Math.round(vb[2] * scale));
    var ch = Math.max(1, Math.round(vb[3] * scale));

    var img = new Image();
    var url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
    img.onload = function () {
      var cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      var ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0, cw, ch);
      URL.revokeObjectURL(url);
      try {
        cv.toBlob(function (b) {
          if (b) download(b, state.fileName + '-extruded.png');
          else warn('PNG export failed.');
        }, 'image/png');
      } catch (e) { warn('PNG export failed: ' + e.message); }
    };
    img.onerror = function () {
      URL.revokeObjectURL(url);
      warn('PNG export failed (possibly external references in the SVG).');
    };
    img.src = url;
  }

  /* ------------------------------------------------------------- UI */

  function syncLabels() {
    el.angleOut.textContent = el.angle.value + '°';
    el.depthOut.textContent = el.depth.value + ' %';
    el.lightOut.textContent = el.light.value + '°';
    el.contrastOut.textContent = el.contrast.value + ' %';
    el.darknessOut.textContent = el.darkness.value + ' %';
    el.qualityOut.textContent = parseFloat(el.quality.value).toFixed(2) + '×';
    var shaded = el.mode.value === 'shaded';
    el.lightRow.style.display = shaded ? '' : 'none';
    el.contrastRow.style.display = shaded ? '' : 'none';
    el.customColor.disabled = !el.useCustom.checked;
    updateDepthUnits();
  }

  function updateDepthUnits() {
    if (!state.viewBox) { el.depthUnits.textContent = ''; return; }
    var v = currentVector();
    el.depthUnits.textContent = '≈ ' + round(v.depth) + ' units (Δ ' +
      round(v.dx) + ' / ' + round(v.dy) + ')';
  }

  function warn(msg) {
    el.warn.textContent = msg || '';
    el.warn.style.display = msg ? '' : 'none';
  }
})();
