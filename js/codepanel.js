/* codepanel.js — SVG in and out via copy & paste
 *
 * Deliberately fully self-contained: brings its own markup and CSS and only
 * hooks into app.js through public means —
 *   In  : synthetic drop event with text/plain (the drop handler in
 *         app.js accepts source text just like a file)
 *   Out : serialization of the finished <svg> from #preview
 * That way app.js needs no changes; index.html only needs
 *   <script src="js/codepanel.js"></script>
 * after the other scripts.
 */
(function () {
  'use strict';

  var CSS = [
    '.drawer{position:absolute;left:0;right:0;bottom:0;height:46%;min-height:220px;',
    '  background:var(--panel);border-top:1px solid var(--line);display:flex;',
    '  flex-direction:column;z-index:20;box-shadow:0 -14px 34px rgba(0,0,0,.36)}',
    '.drawer[hidden]{display:none}',
    '.drawer-head{display:flex;align-items:center;gap:10px;padding:9px 14px;',
    '  border-bottom:1px solid var(--line)}',
    '.drawer-head h3{margin:0;font-size:11px;letter-spacing:.8px;',
    '  text-transform:uppercase;color:var(--muted);font-weight:600}',
    '.drawer-head .spacer{flex:1}',
    '.drawer-head .note{font-size:11px;color:var(--accent-2)}',
    '.drawer-close{background:none;border:0;color:var(--muted);font-size:15px;',
    '  cursor:pointer;padding:0 4px;line-height:1}',
    '.drawer-close:hover{color:var(--text)}',
    '.drawer-cols{flex:1;display:flex;gap:12px;padding:12px 14px 14px;min-height:0}',
    '.drawer-col{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0}',
    '.drawer-col > label{font-size:12px;color:#c7cdda;margin-bottom:6px;',
    '  display:flex;justify-content:space-between;align-items:baseline}',
    '.drawer-col > label .hint{margin:0;font-size:10.5px}',
    '.drawer-col textarea{flex:1;min-height:0;resize:none;background:#12141a;',
    '  color:var(--text);border:1px solid var(--line);border-radius:7px;',
    '  padding:9px 10px;font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;',
    '  white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;tab-size:2}',
    '.drawer-col textarea:focus{outline:none;border-color:var(--accent)}',
    '.drawer-col textarea[readonly]{color:#b8c0d0;background:#0f1116}',
    '.drawer-col .row{margin-top:8px}'
  ].join('');

  var els = {};

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  function init() {
    var stage = document.getElementById('stage');
    var preview = document.getElementById('preview');
    var btnPng = document.getElementById('btnPng');
    if (!stage || !preview || !btnPng) return;

    var style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    buildButtons(btnPng);
    buildDrawer(stage);

    // Every recalculation of the body is mirrored into the output field
    new MutationObserver(scheduleOut).observe(preview, {
      childList: true, subtree: true, attributes: true
    });

    document.addEventListener('paste', onPaste);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !els.drawer.hidden) toggle(false);
    });
  }

  /* ------------------------------------------------------------ Markup */

  function buildButtons(btnPng) {
    var group = btnPng.closest('.group');
    var row = document.createElement('div');
    row.className = 'row buttons';
    row.style.marginTop = '8px';

    els.btnCopy = mkBtn('Copy SVG', function () {
      copy(serialize(), els.btnCopy, 'Copy SVG');
    });
    els.btnCode = mkBtn('Code panel', function () { toggle(); });
    row.appendChild(els.btnCopy);
    row.appendChild(els.btnCode);
    group.appendChild(row);

    var hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = 'SVG source can be pasted directly into the window at ' +
      'any time with ' + modKey() + 'V.';
    group.appendChild(hint);
  }

  function buildDrawer(stage) {
    var d = document.createElement('section');
    d.className = 'drawer';
    d.id = 'drawer';
    d.hidden = true;

    var head = document.createElement('div');
    head.className = 'drawer-head';
    var h3 = document.createElement('h3');
    h3.textContent = 'SVG Code';
    els.note = document.createElement('span');
    els.note.className = 'note';
    var spacer = document.createElement('span');
    spacer.className = 'spacer';
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'drawer-close';
    close.textContent = '✕';
    close.title = 'Close (Esc)';
    close.addEventListener('click', function () { toggle(false); });
    head.appendChild(h3);
    head.appendChild(els.note);
    head.appendChild(spacer);
    head.appendChild(close);

    var cols = document.createElement('div');
    cols.className = 'drawer-cols';

    /* --- Input --- */
    var inCol = document.createElement('div');
    inCol.className = 'drawer-col';
    inCol.appendChild(mkLabel('Paste', 'Copy source text in here'));
    els.codeIn = document.createElement('textarea');
    els.codeIn.spellcheck = false;
    els.codeIn.placeholder = '<svg viewBox="0 0 100 100"> … </svg>';
    inCol.appendChild(els.codeIn);
    var inRow = document.createElement('div');
    inRow.className = 'row buttons';
    els.btnApply = mkBtn('Apply', applyInput, true);
    inRow.appendChild(els.btnApply);
    inRow.appendChild(mkBtn('From clipboard', pasteFromClipboard));
    inRow.appendChild(mkBtn('Clear', function () {
      els.codeIn.value = '';
      els.codeIn.focus();
    }));
    inCol.appendChild(inRow);

    /* --- Output --- */
    var outCol = document.createElement('div');
    outCol.className = 'drawer-col';
    outCol.appendChild(mkLabel('Result', 'extruded SVG'));
    els.codeOut = document.createElement('textarea');
    els.codeOut.readOnly = true;
    els.codeOut.spellcheck = false;
    outCol.appendChild(els.codeOut);
    var outRow = document.createElement('div');
    outRow.className = 'row buttons';
    els.btnCopyOut = mkBtn('Copy', function () {
      copy(els.codeOut.value || serialize(), els.btnCopyOut, 'Copy');
    }, true);
    outRow.appendChild(els.btnCopyOut);
    outRow.appendChild(mkBtn('Select all', function () {
      els.codeOut.focus();
      els.codeOut.select();
    }));
    outCol.appendChild(outRow);

    cols.appendChild(inCol);
    cols.appendChild(outCol);
    d.appendChild(head);
    d.appendChild(cols);
    stage.appendChild(d);
    els.drawer = d;
  }

  function mkBtn(text, onClick, primary) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn' + (primary ? ' primary' : '');
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  function mkLabel(text, hint) {
    var l = document.createElement('label');
    l.appendChild(document.createTextNode(text));
    var s = document.createElement('span');
    s.className = 'hint';
    s.textContent = hint;
    l.appendChild(s);
    return l;
  }

  function modKey() {
    return /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl+';
  }

  /* ------------------------------------------------------------ Input */

  // app.js keeps loadSvgText private, but its drop handler accepts text/plain.
  function loadText(text) {
    if (!text || text.indexOf('<svg') < 0) {
      note('No SVG source detected.', true);
      return false;
    }
    var dt = new DataTransfer();
    dt.setData('text/plain', text);
    window.dispatchEvent(new DragEvent('drop', {
      dataTransfer: dt, bubbles: true, cancelable: true
    }));
    return true;
  }

  function applyInput() {
    if (loadText(els.codeIn.value.trim())) {
      note('Applied.');
      scheduleOut();
    }
  }

  function pasteFromClipboard() {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      note('Cannot read the clipboard — please use ' + modKey() +
        'V in the text field.', true);
      els.codeIn.focus();
      return;
    }
    navigator.clipboard.readText().then(function (t) {
      els.codeIn.value = t;
      applyInput();
    }, function () {
      note('Clipboard access denied — please use ' + modKey() +
        'V in the text field.', true);
      els.codeIn.focus();
    });
  }

  // Pasting anywhere in the window loads the SVG directly
  function onPaste(e) {
    var t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' ||
      t.isContentEditable)) return;
    if (!e.clipboardData) return;

    var files = e.clipboardData.files;
    if (files && files.length) {
      var f = files[0];
      if (/\.svg$/i.test(f.name || '') || f.type === 'image/svg+xml') {
        e.preventDefault();
        var fr = new FileReader();
        fr.onload = function () {
          if (loadText(String(fr.result))) {
            els.codeIn.value = String(fr.result);
            note('Applied from clipboard.');
          }
        };
        fr.readAsText(f);
        return;
      }
    }

    var text = e.clipboardData.getData('text/plain') || '';
    if (text.indexOf('<svg') < 0) return;
    e.preventDefault();
    if (loadText(text)) {
      els.codeIn.value = text;
      note('Applied from clipboard.');
    }
  }

  /* ------------------------------------------------------------ Output */

  function serialize() {
    var svg = document.querySelector('#preview svg');
    if (!svg) return '';
    var clone = svg.cloneNode(true);
    var vb = (clone.getAttribute('viewBox') || '').split(/[\s,]+/).map(parseFloat);
    if (vb.length === 4 && !isNaN(vb[2])) {
      clone.setAttribute('width', Math.round(vb[2] * 100) / 100);
      clone.setAttribute('height', Math.round(vb[3] * 100) / 100);
    }
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      new XMLSerializer().serializeToString(clone);
  }

  var outPending = false;
  function scheduleOut() {
    if (outPending || !els.drawer || els.drawer.hidden) return;
    outPending = true;
    requestAnimationFrame(function () {
      outPending = false;
      var txt = serialize();
      if (els.codeOut.value !== txt) els.codeOut.value = txt;
    });
  }

  function copy(text, btn, label) {
    if (!text) { note('No SVG loaded yet.', true); return; }

    function done() {
      note('Copied to clipboard (' + Math.round(text.length / 1024) + ' KB).');
      if (btn) {
        btn.textContent = 'Copied ✓';
        setTimeout(function () { btn.textContent = label; }, 1400);
      }
    }

    if (navigator.clipboard && navigator.clipboard.writeText &&
      window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, function () {
        if (legacyCopy(text)) done();
        else note('Copy failed — please select it in the code panel.', true);
      });
      return;
    }
    // file:// is not a secure context -> fallback
    if (legacyCopy(text)) done();
    else note('Copy failed — please select it in the code panel.', true);
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    var sel = document.getSelection();
    var prev = sel.rangeCount ? sel.getRangeAt(0) : null;
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    if (prev) { sel.removeAllRanges(); sel.addRange(prev); }
    return ok;
  }

  /* --------------------------------------------------------------- UI */

  function toggle(force) {
    var show = force === undefined ? els.drawer.hidden : force;
    els.drawer.hidden = !show;
    els.btnCode.textContent = show ? 'Close code panel' : 'Code panel';
    if (show) {
      scheduleOut();
      els.codeIn.focus();
    }
  }

  var noteTimer = null;
  function note(msg, isError) {
    if (!els.note) return;
    els.note.textContent = msg;
    els.note.style.color = isError ? 'var(--warn)' : 'var(--accent-2)';
    clearTimeout(noteTimer);
    noteTimer = setTimeout(function () { els.note.textContent = ''; }, 3500);
  }
})();
