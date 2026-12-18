/*
 * publication-authors.js
 * Adds author lists and a "First Author" tag to the ORCID-driven
 * publication list on varunjain.me.
 *
 * It does not replace your existing ORCID code. It waits for the
 * existing script to render the .publication-item cards inside
 * #publications-list, then:
 *   1. pulls the full ORCID records (which include contributors),
 *   2. falls back to Crossref (by DOI) when ORCID has no contributors,
 *   3. inserts an author line under each title with your name in bold,
 *   4. adds a "First Author" tag next to the existing type tags.
 *
 * Usage: save as /js/publication-authors.js and add, just before </body>
 * and AFTER your existing publications script:
 *   <script src="js/publication-authors.js"></script>
 */
(function () {
  'use strict';

  // ---- Settings you may want to edit --------------------------------------
  var ORCID_ID = '0000-0002-1366-9331';
  var LIST_SELECTOR = '#publications-list';

  // Name forms that count as "you" (compared after lower-casing and
  // stripping punctuation). Add any others journals have used.
  var MY_NAMES = ['varun jain', 'v jain', 'jain v', 'jain varun', 'varun j'];

  // Show this many authors before collapsing the rest behind "et al."
  var MAX_AUTHORS_SHOWN = 8;

  // Manual fixes, keyed by DOI (lower case) or by exact title.
  //   firstAuthor: true/false  -> force the tag on or off
  //   coFirst: true            -> show "Co-First Author" instead
  //   authors: [...]           -> use this list (for student papers etc.)
  var OVERRIDES = {
    // '10.1016/j.arth.2025.xxxxx': { coFirst: true },
    // 'Investigating the Influence of Handedness on EMG Movement Features – A Frequency-Based Analysis':
    //   { authors: ['Varun Jain', 'Co-author Name'], firstAuthor: true },
  };

  var CACHE_KEY = 'vj-pub-authors-v2';
  var CACHE_HOURS = 24;
  // ---------------------------------------------------------------------------

  var JSON_HEADERS = { headers: { Accept: 'application/json' } };

  function norm(s) {
    return (s || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isMe(name) {
    var n = norm(name);
    return MY_NAMES.some(function (m) { return n === m; }) ||
      /(^| )jain$/.test(n) && /^v/.test(n);
  }

  function cleanDoi(d) {
    if (!d) return null;
    return d.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').trim().toLowerCase();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---- Cache (best effort; storage can be unavailable) --------------------
  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (Date.now() - obj.t > CACHE_HOURS * 3600 * 1000) return null;
      return obj.data;
    } catch (e) { return null; }
  }
  function writeCache(data) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data: data })); } catch (e) {}
  }

  // ---- Data loading --------------------------------------------------------
  function fetchJson(url, opts) {
    return fetch(url, opts).then(function (r) {
      if (!r.ok) throw new Error(r.status + ' ' + url);
      return r.json();
    });
  }

  function orcidAuthors(work) {
    var list = (work.contributors && work.contributors.contributor) || [];
    return list.map(function (c) {
      var path = c['contributor-orcid'] && c['contributor-orcid'].path;
      var seq = c['contributor-attributes'] && c['contributor-attributes']['contributor-sequence'];
      var raw = (c['credit-name'] && c['credit-name'].value) || '';
      // "Jain, V." -> "V. Jain" so every entry reads the same way
      var m = raw.match(/^\s*([^,]+),\s*(.+)$/);
      return {
        name: m ? m[2].trim() + ' ' + m[1].trim() : raw,
        me: path === ORCID_ID,
        first: seq === 'first'
      };
    }).filter(function (a) { return a.name; });
  }

  function crossrefAuthors(doi) {
    return fetchJson('https://api.crossref.org/works/' + encodeURIComponent(doi))
      .then(function (j) {
        return ((j.message && j.message.author) || []).map(function (a) {
          var name = a.name || [a.given, a.family].filter(Boolean).join(' ');
          return {
            name: name,
            me: !!(a.ORCID && a.ORCID.indexOf(ORCID_ID) !== -1),
            first: a.sequence === 'first'
          };
        });
      })
      .catch(function () { return []; });
  }

  function loadRecords() {
    var cached = readCache();
    if (cached) return Promise.resolve(cached);

    var base = 'https://pub.orcid.org/v3.0/' + ORCID_ID;
    return fetchJson(base + '/works', JSON_HEADERS).then(function (works) {
      var codes = (works.group || []).map(function (g) {
        return g['work-summary'][0]['put-code'];
      });
      // ORCID's bulk endpoint takes up to 100 put-codes at once.
      var chunks = [];
      for (var i = 0; i < codes.length; i += 100) chunks.push(codes.slice(i, i + 100));
      return Promise.all(chunks.map(function (c) {
        return fetchJson(base + '/works/' + c.join(','), JSON_HEADERS);
      }));
    }).then(function (responses) {
      var works = [];
      responses.forEach(function (r) {
        (r.bulk || []).forEach(function (b) { if (b.work) works.push(b.work); });
      });
      return Promise.all(works.map(function (w) {
        var ids = (w['external-ids'] && w['external-ids']['external-id']) || [];
        var doiId = ids.filter(function (e) { return e['external-id-type'] === 'doi'; })[0];
        var doi = doiId ? cleanDoi(doiId['external-id-value']) : null;
        var title = w.title && w.title.title ? w.title.title.value : '';
        var authors = orcidAuthors(w);
        // Prefer the journal's own author list (via DOI); fall back to ORCID.
        var p = doi
          ? crossrefAuthors(doi).then(function (cr) { return cr.length ? cr : authors; })
          : Promise.resolve(authors);
        return p.then(function (a) { return { title: title, doi: doi, authors: a }; });
      }));
    }).then(function (records) {
      writeCache(records);
      return records;
    });
  }

  // ---- Rendering -----------------------------------------------------------
  function findRecord(records, item) {
    var link = item.querySelector('.publication-title a');
    var title = item.querySelector('.publication-title');
    var href = link ? link.getAttribute('href') || '' : '';
    var doiMatch = href.match(/10\.\d{4,9}\/[^\s?#]+/);
    var doi = doiMatch ? cleanDoi(decodeURIComponent(doiMatch[0])) : null;
    var t = norm(title ? title.textContent : '');
    return records.filter(function (r) { return doi && r.doi === doi; })[0] ||
      records.filter(function (r) { return norm(r.title) === t; })[0] || null;
  }

  function enhanceItem(item, records) {
    if (item.getAttribute('data-authors-done')) return;
    item.setAttribute('data-authors-done', '1');

    var titleEl = item.querySelector('.publication-title');
    var rec = findRecord(records, item) || { title: titleEl ? titleEl.textContent.trim() : '', doi: null, authors: [] };
    var ov = OVERRIDES[rec.doi] || OVERRIDES[rec.title] ||
      OVERRIDES[titleEl ? titleEl.textContent.trim() : ''] || {};

    var authors = ov.authors
      ? ov.authors.map(function (n) { return { name: n, me: isMe(n) }; })
      : rec.authors.map(function (a) { return { name: a.name, me: a.me || isMe(a.name) }; });

    // Author line
    if (authors.length && titleEl) {
      var p = document.createElement('p');
      p.className = 'publication-authors mb-1';
      var html = authors.map(function (a) {
        return a.me ? '<strong class="publication-author-me">' + escapeHtml(a.name) + '</strong>'
                    : escapeHtml(a.name);
      });
      if (html.length > MAX_AUTHORS_SHOWN) {
        var myIdx = authors.findIndex(function (a) { return a.me; });
        var shown = html.slice(0, MAX_AUTHORS_SHOWN);
        var hidden = html.slice(MAX_AUTHORS_SHOWN);
        // Keep your name visible even when it falls in the collapsed part.
        var mine = myIdx >= MAX_AUTHORS_SHOWN
          ? '<span class="publication-authors-mine">, &hellip;, ' + html[myIdx] + '</span>' : '';
        p.innerHTML = shown.join(', ') + mine +
          '<span class="publication-authors-more" hidden>, ' + hidden.join(', ') + '</span>' +
          ' <button type="button" class="publication-authors-toggle">et al. (+' + hidden.length + ')</button>';
        var btn = p.querySelector('.publication-authors-toggle');
        var more = p.querySelector('.publication-authors-more');
        var mineEl = p.querySelector('.publication-authors-mine');
        btn.addEventListener('click', function () {
          var expand = more.hidden;
          more.hidden = !expand;
          if (mineEl) mineEl.hidden = expand;
          btn.textContent = expand ? 'show less' : 'et al. (+' + hidden.length + ')';
        });
      } else {
        p.innerHTML = html.join(', ');
      }
      titleEl.insertAdjacentElement('afterend', p);
    }

    // First-author tag
    var first = authors.length ? authors[0].me : false;
    if (typeof ov.firstAuthor === 'boolean') first = ov.firstAuthor;
    if (first || ov.coFirst) {
      var tags = item.querySelector('.publication-tags');
      if (!tags) {
        tags = document.createElement('div');
        tags.className = 'publication-tags mt-2';
        (item.querySelector('.publication-body') || item).appendChild(tags);
      }
      var tag = document.createElement('span');
      tag.className = 'publication-tag publication-tag--first-author';
      tag.textContent = ov.coFirst ? 'Co-First Author' : 'First Author';
      tags.insertBefore(tag, tags.firstChild);
    }
  }

  function run() {
    var list = document.querySelector(LIST_SELECTOR);
    if (!list) return;
    var records = null;
    var pending = false;

    function enhanceAll() {
      if (!records) return;
      Array.prototype.forEach.call(list.querySelectorAll('.publication-item'), function (it) {
        enhanceItem(it, records);
      });
    }

    // Your existing script renders asynchronously (and "show more" may add
    // items later), so watch the list for new cards.
    new MutationObserver(function () {
      if (pending) return;
      pending = true;
      requestAnimationFrame(function () { pending = false; enhanceAll(); });
    }).observe(list, { childList: true, subtree: true });

    loadRecords().then(function (r) { records = r; enhanceAll(); })
      .catch(function (e) { console.warn('[publication-authors]', e); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();
