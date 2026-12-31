const { getConfig } = require("./config");
const { log, warn, decodeEntities } = require("./utils");
const { fullTitleCache, setLimitedCache, getCache } = require("./cache");
const { withFsLock, fetchPageWithFailover } = require("./flaresolverr");
const { normalizeTitle } = require("./parser");
const { extractDetailTokens } = require("./magnet");

// Names imported from TPB are cut at 75 characters; other sources keep the whole name.
const CUT_SOURCE = "tpb";
const CUT_LENGTH = 75;
const LOOKUP_BUDGET_MS = 10 * 1000;
const CACHE_ITEMS = 5000;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function mayBeCutTitle(item) {
  const length = String(item.title || "").length;
  // 74: the cut fell right after a space, which is trimmed
  return item.source === CUT_SOURCE && (length === CUT_LENGTH || length === CUT_LENGTH - 1);
}

// Finds the full name in the file list on the detail page: the only video file that starts with
// the title (equal when nothing was cut), or for season packs the shared ending of its episodes.
function findFullTitle(html, item) {
  const names = new Set();

  for (const m of String(html || "").matchAll(/\bdata-file-query=["']([^"']+)["']/gi)) {
    let file;
    try {
      file = decodeURIComponent(decodeEntities(m[1]));
    } catch {
      continue;
    }
    const video = file.split("/").pop().match(/^(.+)\.(?:mkv|mp4|avi|m4v|ts|m2ts|wmv|mov|webm|iso)$/i);
    if (!video) continue;
    const name = normalizeTitle(video[1]);
    if (!/\bsample$/i.test(name)) names.add(name);
  }

  const matching = [...names].filter(name => name.startsWith(item.title));
  if (matching.length) return matching.length === 1 ? matching[0] : "";
  return inferFromSiblings(item, [...names].map(title => ({ title, uploader: item.uploader })));
}

async function lookupFullTitle(item) {
  return await withFsLock(async () => {
    const cached = getCache(fullTitleCache, item.id);
    if (cached !== null) return cached;

    const { html } = await fetchPageWithFailover(item.relPath);
    const { pageToken, inlineMagnet } = extractDetailTokens(html);
    if (!pageToken && !inlineMagnet) throw new Error("not a torrent detail page");

    const full = findFullTitle(html, item);
    setLimitedCache(fullTitleCache, item.id, full, CACHE_ITEMS, CACHE_TTL_MS);
    log("[title] looked up", item.id, full || "(no match)");
    return full;
  });
}

function releaseGroup(title) {
  const m = String(title || "").match(/-([a-z][a-z0-9]{2,})$/i);
  return m ? m[1] : "";
}

// "-Kitsun" -> "-Kitsune" when exactly one group in the results fits. A known group that is also
// the start of a longer one ("Rapt", "Rapta") is ambiguous.
function inferFromGroups(item, groups) {
  const part = releaseGroup(item.title);
  if (!part) return "";
  const fits = [...groups].filter(g => g.startsWith(part));
  return fits.length === 1 ? item.title + fits[0].slice(part.length) : "";
}

// Splits "Show S04E06 Name 1080p NF WEB-DL ..." into what sibling episodes share: key and tail.
function releaseParts(item) {
  const m = String(item.title || "").match(/^(.*?\bS\d{2,4})(?:E\d+)?\b.*?\b((?:480|576|720|1080|2160)[pi]\b.*)$/i);
  return m && item.uploader ? { key: `${item.uploader}|${m[1]}`.toLowerCase(), tail: m[2] } : null;
}

// Borrows the missing end from another episode of the same season, uploader and quality.
function inferFromSiblings(item, completeItems) {
  const parts = releaseParts(item);
  if (!parts) return "";
  const tails = new Set();
  for (const other of completeItems) {
    const o = releaseParts(other);
    if (o && o.key === parts.key && o.tail.startsWith(parts.tail)) tails.add(o.tail);
  }
  const [tail] = tails;
  return tails.size === 1 ? item.title + tail.slice(parts.tail.length) : "";
}

// Completes cut titles with as few detail page requests as possible: known release groups and
// sibling episodes cost nothing, the rest is limited per call and by time. Unresolved items keep
// their title; a lookup still running at the deadline lands in the cache for the next search.
async function completeCutTitles(items, { maxLookups, budgetMs = LOOKUP_BUDGET_MS } = {}) {
  const config = getConfig();
  if (config.completeCutTitles === false) return items;
  // config.json can be edited by hand, so the limit is clamped here too; 0 disables detail pages
  const configured = Number(config.maxTitleLookups ?? 3);
  const lookupLimit = maxLookups ?? (Number.isFinite(configured) ? Math.min(10, Math.max(0, configured)) : 3);
  const suspects = items.filter(it => mayBeCutTitle(it));
  if (!suspects.length) return items;

  const complete = items.filter(it => !mayBeCutTitle(it));
  const groups = new Set(complete.map(it => releaseGroup(it.title)).filter(Boolean));
  const titles = new Map();
  const unresolved = [];

  for (const item of suspects) {
    const cached = getCache(fullTitleCache, item.id);
    const title = cached !== null ? cached : (inferFromGroups(item, groups) || null);
    if (title === null) {
      unresolved.push(item);
    } else if (title) {
      titles.set(item.id, title);
      complete.push({ ...item, title });
    }
  }

  let expired = false;
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      expired = true;
      resolve();
    }, budgetMs);
  });
  const work = (async () => {
    let lookups = 0;
    for (const item of unresolved) {
      if (expired) return;
      let title = inferFromSiblings(item, complete);
      if (!title && lookups < lookupLimit) {
        lookups++;
        try {
          title = await lookupFullTitle(item);
        } catch (e) {
          warn("[title] full title lookup failed for", item.id, ":", e.message || e);
          lookups = lookupLimit;
        }
        if (title) complete.push({ ...item, title });
      }
      if (title) titles.set(item.id, title);
    }
  })();
  await Promise.race([work, deadline]);
  clearTimeout(timer);

  return items.map(it => (titles.has(it.id) ? { ...it, title: titles.get(it.id) } : it));
}

module.exports = {
  mayBeCutTitle,
  findFullTitle,
  inferFromGroups,
  inferFromSiblings,
  completeCutTitles
};
