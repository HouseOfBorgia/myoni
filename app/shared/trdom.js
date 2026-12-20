// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// trdom.js -- a page translated in place (the page preload includes it, top
// frame; main/translate.js runs the engine).
//
// The text comes in runs: what a block element holds between its blocks
// (a paragraph, a heading, a list item; or the words around a nested block),
// each sent as Bergamot HTML so links and bold stay on the right words:
//   Tänään <span x="1">Helsingissä</span> satoi<wbr x="2">.
// span x: an inline element of the run (its words translated with the rest);
// wbr/br x: one kept as it is (an image, code, an input, a line break).
// The answer comes back in the same markup and goes into the page:
//   - same shape (the same elements, in the same order): in place, each
//     text node given its new words: pages built with React and the like
//     keep the nodes they hold on to;
//   - otherwise the run's nodes replaced (the elements reused, so links and
//     their handlers stay; one used twice is copied, one left out goes if it
//     had words of its own, a kept one left out goes at the end).
// Every change is noted, so Show original puts the page back as it was.
//
// What is on the screen (and a screen above and below) goes first; a few
// requests at a time, so it can follow the reader. Text the page adds later
// (more posts, a feed) is translated as it comes (a MutationObserver).
//
// trdom.start(from, to, send, report): send(texts) -> Promise<texts>;
// report({ done, total }) now and then.  trdom.stop(): the page as it was.
// trdom.lang(): the page's declared language.

const trdom = (() => {
  // never translated: their contents aren't prose (or aren't text)
  const NEVER = new Set(['script', 'style', 'noscript', 'template', 'code', 'kbd', 'samp', 'var', 'pre', 'textarea',
    'input', 'select', 'option', 'svg', 'math', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'img',
    'picture', 'ruby', 'head', 'br', 'wbr']);
  const INFLIGHT = 3;       // requests out at a time
  const CHUNK_WORDS = 150;  // a request: some paragraphs
  const CHUNK_RUNS = 12;
  const NEAR = '100% 0px';  // a screen above and below the view counts as on it
  const RETRY_MAX = 4;      // a run the page keeps changing back: let go after this
  const CACHE_MAX = 4000;   // translations kept (a feed that goes on and on)

  let on = false, from = '', to = '';
  let send = null, report = null;
  let runs = [];            // waiting: { parent, nodes }
  let inflight = 0;
  let done = 0, total = 0;
  let undo = [];            // the changes, in order: [kind, ...]
  let ours = new WeakSet(); // text nodes holding our words
  let tries = new WeakMap();
  let near = new WeakSet(); // parents on or near the screen
  let io = null, mo = null;
  let moTimer = null, dirty = new Set();
  let reportTimer = null;
  let kinds = new WeakMap(); // an element's kind (below), worked out once
  let gen = 0;              // a stop: answers to older requests dropped
  const cache = new Map();  // markup -> translation (Translate again: at once)

  const words = (s) => (s.match(/\S+/g) || []).length;
  const hasLetters = (s) => /\p{L}/u.test(s);

  function lang() {
    const d = document.documentElement;
    let l = d.getAttribute('lang') || d.getAttribute('xml:lang') || '';
    if (!l) {
      const m = document.querySelector('meta[http-equiv="content-language" i]');
      l = m ? String(m.content || '').split(',')[0] : '';
    }
    return l.trim();
  }

  function baseLang(l) {
    return String(l || '').trim().toLowerCase().split(/[-_]/)[0];
  }

  // How an element takes part: 'inline' (its words go with the run),
  // 'keep' (in the run, left as it is), 'block' (a run of its own inside),
  // 'skip' (left out, and a break between runs).
  function kind(el) {
    let k = kinds.get(el);
    if (!k) {
      k = kindOf(el);
      kinds.set(el, k);
    }
    return k;
  }
  function kindOf(el) {
    const n = el.localName;
    let style = null;
    try {
      style = getComputedStyle(el);
    } catch (e) { /* not an element of this document */ }
    const display = style ? style.display : 'inline';
    const keep = NEVER.has(n) || el.getAttribute('translate') === 'no' || el.classList.contains('notranslate') ||
                 el.isContentEditable || n.startsWith('myoni-') ||
                 (el.hasAttribute('lang') && baseLang(el.getAttribute('lang')) !== baseLang(from) && el.getAttribute('lang') !== '');
    if (keep)
      return display === 'inline' || display === 'inline-block' || n === 'br' || n === 'wbr' || n === 'img' ? 'keep' : 'skip';
    if (display !== 'inline')
      return 'block';
    // inline, but holding a block (a link round a whole card): a block
    for (const c of el.children) {
      const k = kind(c);
      if (k === 'block' || k === 'skip')
        return 'block';
    }
    return 'inline';
  }

  // The runs in a block (and in the blocks in it), in document order.
  function scan(el, out) {
    let run = null;
    const flush = () => {
      if (run && hasLetters(runText(run.nodes)))
        out.push(run);
      run = null;
    };
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        (run || (run = { parent: el, nodes: [] })).nodes.push(n);
        continue;
      }
      if (n.nodeType !== 1) {
        if (run)
          run.nodes.push(n);
        continue;
      }
      const k = kind(n);
      if (k === 'inline' || k === 'keep') {
        (run || (run = { parent: el, nodes: [] })).nodes.push(n);
        continue;
      }
      flush();
      if (k === 'block')
        scan(n, out);
    }
    flush();
    return out;
  }

  // a run's words (kept elements' left out)
  function runText(nodes) {
    let s = '';
    for (const n of nodes) {
      if (n.nodeType === 3)
        s += n.data;
      else if (n.nodeType === 1 && kind(n) === 'inline')
        s += runText(n.childNodes);
    }
    return s;
  }

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  function unesc(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
      const l = e.toLowerCase();
      if (l[0] === '#')
        return String.fromCodePoint(l[1] === 'x' ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10));
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }[l];
    });
  }

  // A run as Bergamot HTML, and its elements by number.
  function markup(run) {
    const table = [];
    let s = '';
    const walk = (nodes) => {
      for (const n of nodes) {
        if (n.nodeType === 3) {
          s += esc(n.data.replace(/\s+/g, ' '));
        } else if (n.nodeType === 1) {
          const i = table.push(n) - 1;
          if (kind(n) === 'inline') {
            s += `<span x="${i}">`;
            walk(n.childNodes);
            s += '</span>';
          } else {
            s += n.localName === 'br' ? `<br x="${i}">` : `<wbr x="${i}">`;
          }
        }
      }
    };
    walk(run.nodes);
    return { s, table };
  }

  // The answer: [{ t: text } | { i, kids } | { v: i }]
  function parse(s) {
    const root = { kids: [] };
    const stack = [root];
    const re = /<span\s+x\s*=\s*"?(\d+)"?\s*>|<\/span\s*>|<(?:wbr|br)\s+x\s*=\s*"?(\d+)"?\s*\/?>|<[^>]*>/gi;
    let last = 0, m;
    const text = (t) => {
      if (t)
        stack[stack.length - 1].kids.push({ t: unesc(t) });
    };
    while ((m = re.exec(s))) {
      text(s.slice(last, m.index));
      last = re.lastIndex;
      const top = stack[stack.length - 1];
      if (m[1] !== undefined) {
        const e = { i: +m[1], kids: [] };
        top.kids.push(e);
        stack.push(e);
      } else if (/^<\/span/i.test(m[0])) {
        if (stack.length > 1)
          stack.pop();
      } else if (m[2] !== undefined) {
        top.kids.push({ v: +m[2] });
      }
    }
    text(s.slice(last));
    return root.kids;
  }

  // ---- into the page

  const isWs = (t) => !/\S/.test(t);

  // the shape of a node list against an answer's: the same elements in the
  // same order, text where there was text (space between them aside)
  function shape(nodes, kids, table) {
    const a = [], b = [];
    let lastT = false;
    for (const n of nodes) {
      if (n.nodeType === 3) {
        if (!isWs(n.data) && !lastT)
          a.push('t');
        lastT = lastT || !isWs(n.data);
      } else if (n.nodeType === 1) {
        a.push(table.indexOf(n));
        lastT = false;
      }
    }
    lastT = false;
    for (const k of kids) {
      if ('t' in k) {
        if (!isWs(k.t) && !lastT)
          b.push('t');
        lastT = lastT || !isWs(k.t);
      } else {
        b.push('v' in k ? k.v : k.i);
        lastT = false;
      }
    }
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }

  function fits(nodes, kids, table) {
    if (!shape(nodes, kids, table))
      return false;
    const els = kids.filter((k) => 'i' in k);
    return els.every((k) => {
      const el = table[k.i];
      return el && kind(el) === 'inline' && fits(el.childNodes, k.kids, table);
    });
  }

  function setText(node, t) {
    // the page's spacing at the ends, the words inside
    const lead = /^\s/.test(node.data) ? ' ' : '';
    const tail = /\s$/.test(node.data) ? ' ' : '';
    undo.push(['text', node, node.data]);
    node.data = lead + t.trim() + tail;
    ours.add(node);
  }

  function inPlace(nodes, kids, table) {
    // text in the answer between elements, gathered
    const texts = [];
    let cur = null;
    const els = [];
    for (const k of kids) {
      if ('t' in k) {
        if (cur === null)
          cur = '';
        cur += k.t;
      } else {
        if (cur !== null && !isWs(cur))
          texts.push(cur);
        cur = null;
        els.push(k);
      }
    }
    if (cur !== null && !isWs(cur))
      texts.push(cur);
    let ti = 0, ei = 0, inText = false;
    for (const n of nodes) {
      if (n.nodeType === 3) {
        if (isWs(n.data))
          continue;
        if (!inText) {
          setText(n, texts[ti++] || '');
          inText = true;
        } else {
          setText(n, '');   // a second text node in a row: its words went with the first
        }
      } else if (n.nodeType === 1) {
        inText = false;
        const k = els[ei++];
        if (k && 'i' in k)
          inPlace(n.childNodes, k.kids, table);
      }
    }
  }

  function replaceRun(run, kids, table) {
    const used = new Set();
    const build = (list) => {
      const out = [];
      for (const k of list) {
        if ('t' in k) {
          if (k.t) {
            const tn = document.createTextNode(k.t);
            ours.add(tn);
            out.push(tn);
          }
        } else if ('v' in k) {
          const n = table[k.v];
          if (n && !used.has(n)) {
            used.add(n);
            out.push(n);
          }
        } else {
          let n = table[k.i];
          const inner = build(k.kids);
          if (!n || kind(n) !== 'inline') {
            out.push(...inner);
            continue;
          }
          if (!inner.length && hasLetters(n.textContent))
            continue;   // its words went elsewhere
          if (used.has(n))
            n = n.cloneNode(false);
          used.add(n);
          undo.push(['kids', n, Array.from(n.childNodes)]);
          n.replaceChildren(...inner);
          out.push(n);
        }
      }
      return out;
    };
    const fresh = build(kids);
    // kept elements left out of the answer: at the end, so nothing shown is lost
    for (const n of table) {
      if (!used.has(n) && kind(n) === 'keep')
        fresh.push(n);
    }
    const p = run.parent;
    const first = run.nodes.find((n) => n.parentNode === p);
    if (!first)
      return;
    const mark = document.createComment('');
    p.insertBefore(mark, first);
    for (const n of run.nodes) {
      if (n.parentNode === p && !fresh.includes(n))
        n.remove();
    }
    for (const n of fresh)
      p.insertBefore(n, mark);
    mark.remove();
    undo.push(['run', p, run.nodes.slice(), fresh]);
    run.nodes = fresh;
  }

  function apply(run, table, answer) {
    if (!run.nodes.some((n) => n.isConnected))
      return;
    const kids = parse(answer);
    if (fits(run.nodes, kids, table))
      inPlace(run.nodes, kids, table);
    else
      replaceRun(run, kids, table);
  }

  // ---- the queue

  function pick() {
    const chunk = [];
    let w = 0;
    const take = (i) => {
      const r = runs[i];
      runs.splice(i, 1);
      chunk.push(r);
      w += r.words;
    };
    // on (or near) the screen first, in page order; then the rest
    for (let i = 0; i < runs.length && w < CHUNK_WORDS && chunk.length < CHUNK_RUNS;) {
      if (near.has(runs[i].parent))
        take(i);
      else
        i++;
    }
    while (runs.length && w < CHUNK_WORDS && chunk.length < CHUNK_RUNS)
      take(0);
    return chunk;
  }

  function pump() {
    while (on && inflight < INFLIGHT && runs.length) {
      const chunk = pick();
      const g = gen;
      const items = chunk.map((r) => ({ r, m: markup(r) }));
      const need = items.filter((x) => !cache.has(x.m.s));
      inflight++;
      const req = need.length ? send(need.map((x) => x.m.s)) : Promise.resolve([]);
      req.then((out) => {
        if (Array.isArray(out))
          need.forEach((x, i) => {
            if (typeof out[i] !== 'string')
              return;
            cache.set(x.m.s, out[i]);
            if (cache.size > CACHE_MAX)
              cache.delete(cache.keys().next().value);
          });
      }, (e) => {
        if (g === gen) {
          runs = [];   // the rest would fail the same way
          report({ error: String(e && e.message || e) });
        }
      }).then(() => {
        if (g !== gen || !on)
          return;
        inflight--;
        quiet(() => {
          for (const x of items) {
            const a = cache.get(x.m.s);
            if (a !== undefined)
              apply(x.r, x.m.table, a);
          }
        });
        done += chunk.length;
        progress();
        pump();
      });
    }
    progress();
  }

  function progress() {
    if (reportTimer)
      return;
    reportTimer = setTimeout(() => {
      reportTimer = null;
      if (on)
        report({ done, total });
    }, 250);
  }

  // our own changes, out of the observer's sight
  function quiet(fn) {
    try {
      fn();
    } finally {
      if (mo)
        mo.takeRecords();
    }
  }

  function add(found) {
    for (const r of found) {
      r.words = words(runText(r.nodes));
      runs.push(r);
      if (io)
        io.observe(r.parent);
    }
    total += found.length;
  }

  // ---- what the page changes later

  function changed(records) {
    for (const rec of records) {
      if (rec.type === 'characterData') {
        ours.delete(rec.target);   // the page's words again
        if (rec.target.parentElement)
          dirty.add(rec.target.parentElement);
        continue;
      }
      // what was added (a new post: its own block), or where text was
      for (const n of rec.addedNodes) {
        if (n.nodeType === 1)
          dirty.add(n);
        else if (n.nodeType === 3 && rec.target.nodeType === 1)
          dirty.add(rec.target);
      }
    }
    clearTimeout(moTimer);
    moTimer = setTimeout(rescan, 400);
  }

  // inside something left as it is (code, an editor, our own bits)?
  function skipped(el) {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const k = kind(e);
      if (k === 'skip' || k === 'keep')
        return true;
    }
    return false;
  }

  // the nearest block round an element
  function blockOf(el) {
    let e = el;
    while (e && e !== document.body && e.parentElement && kind(e) === 'inline')
      e = e.parentElement;
    return e;
  }

  function translated(run) {
    // every word of it ours already?
    const walk = (nodes) => nodes.every((n) => n.nodeType !== 3 ? (n.nodeType !== 1 || kind(n) !== 'inline' || walk(Array.from(n.childNodes)))
      : isWs(n.data) || ours.has(n));
    return walk(run.nodes);
  }

  function rescan() {
    if (!on)
      return;
    const blocks = new Set();
    for (const el of dirty) {
      if (el.isConnected && !skipped(el))
        blocks.add(kind(el) === 'block' ? el : blockOf(el));
    }
    dirty = new Set();
    // the outermost only
    const list = [...blocks].filter((b) => ![...blocks].some((o) => o !== b && o.contains(b)));
    const found = [];
    for (const b of list) {
      for (const r of scan(b, [])) {
        if (translated(r))
          continue;
        if (runs.some((w) => w.parent === r.parent && w.nodes[0] === r.nodes[0]))
          continue;   // waiting already
        const n = (tries.get(r.parent) || 0) + 1;
        tries.set(r.parent, n);
        if (n <= RETRY_MAX)
          found.push(r);
      }
    }
    if (found.length) {
      add(found);
      pump();
    }
  }

  // ---- start, stop

  function start(f, t, sendFn, reportFn) {
    stop();
    on = true;
    from = f;
    to = t;
    send = sendFn;
    report = reportFn;
    done = 0;
    total = 0;
    runs = [];
    near = new WeakSet();
    kinds = new WeakMap();
    const root = document.body || document.documentElement;
    const found = scan(root, []);
    // on the screen now (the observer tells later changes)
    const h = innerHeight;
    for (const r of found) {
      if (near.has(r.parent))
        continue;
      const b = r.parent.getBoundingClientRect();
      if (b.bottom > -h && b.top < 2 * h && (b.width || b.height))
        near.add(r.parent);
    }
    io = new IntersectionObserver((es) => {
      for (const e of es) {
        if (e.isIntersecting)
          near.add(e.target);
        else
          near.delete(e.target);
      }
    }, { rootMargin: NEAR });
    add(found);
    mo = new MutationObserver(changed);
    mo.observe(root, { childList: true, subtree: true, characterData: true });
    pump();
    // the title too
    if (document.title && hasLetters(document.title)) {
      const g = gen;
      const before = document.title;
      send([esc(before)]).then((out) => {
        if (g === gen && on && out && typeof out[0] === 'string' && document.title === before) {
          undo.push(['title', before]);
          document.title = unesc(out[0].replace(/<[^>]*>/g, ''));
        }
      }, () => {});
    }
    return found.length;
  }

  function stop() {
    gen++;
    on = false;
    if (io)
      io.disconnect();
    if (mo)
      mo.disconnect();
    io = mo = null;
    clearTimeout(moTimer);
    clearTimeout(reportTimer);
    reportTimer = null;
    dirty = new Set();
    runs = [];
    inflight = 0;
    // back as it was, the last change first
    for (let i = undo.length - 1; i >= 0; i--) {
      const u = undo[i];
      try {
        if (u[0] === 'text') {
          u[1].data = u[2];
        } else if (u[0] === 'kids') {
          u[1].replaceChildren(...u[2]);
        } else if (u[0] === 'run') {
          const [, p, old, fresh] = u;
          const first = fresh.find((n) => n.parentNode === p);
          if (!first)
            continue;
          const mark = document.createComment('');
          p.insertBefore(mark, first);
          for (const n of fresh) {
            if (n.parentNode === p && !old.includes(n))
              n.remove();
          }
          for (const n of old)
            p.insertBefore(n, mark);
          mark.remove();
        } else if (u[0] === 'title') {
          document.title = u[1];
        }
      } catch (e) { /* the page moved it on */ }
    }
    undo = [];
    ours = new WeakSet();
    tries = new WeakMap();
  }

  return { start, stop, lang, active: () => on };
})();
