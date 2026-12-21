// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// keep.js -- included in preload/page.js and preload/written.js (tools/gen-preload.py).

// A page that writes a frame with document.open() (w3schools' Try it
// result, editors' previews) erases every listener on that frame's window
// and document, Myoni's too: its fields then got no keyboard. This world's
// own EventTarget methods (the page's are another world's) keep a list of
// what Myoni adds to the window and the document, and the list goes back on
// when the document's children are replaced (adding a listener twice is a
// no-op). One-time listeners are left out. A bare addEventListener(...) in
// strict code calls these with no this (undefined): the window's (those
// weren't kept before 2026-12-21: a rewritten frame lost the caret's).
const keptListeners = [];
{
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const capt = (o) => !!(o === true || (o && typeof o === 'object' && o.capture));
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    const self = this === undefined || this === null ? window : this;
    if ((self === window || self === document) && fn && !(opts && typeof opts === 'object' && opts.once))
      keptListeners.push([self, type, fn, opts]);
    return add.call(self, type, fn, opts);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, opts) {
    const self = this === undefined || this === null ? window : this;
    const i = keptListeners.findIndex((k) => k[0] === self && k[1] === type && k[2] === fn && capt(k[3]) === capt(opts));
    if (i >= 0)
      keptListeners.splice(i, 1);
    return remove.call(self, type, fn, opts);
  };
  try {
    new MutationObserver(() => {
      for (const [target, type, fn, opts] of keptListeners)
        add.call(target, type, fn, opts);
    }).observe(document, { childList: true });
  } catch (e) { /* no document */ }
}
