const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const srv = require("../server.js");
const { mayBeCutTitle, findFullTitle, inferFromGroups, completeCutTitles } = require("../src/full-title");
const { clearAllCaches } = require("../src/cache");

const CUT = "Orphan Black S04E06 The Scandal of Altruism 1080p NF WEB-DL DD 5 1 H 264-pl";
const FULL = CUT + "ayWEB";
const files = (...names) => names.map(n => `<a data-file-query="${encodeURIComponent(n)}">${n}</a>`).join("");

const tpb = (title, extra = {}) => ({ id: "1", title, source: "tpb", uploader: "tvteam", ...extra });

test("mayBeCutTitle: only TPB titles of 74-75 characters", () => {
  assert.equal(mayBeCutTitle(tpb(CUT)), true);
  assert.equal(mayBeCutTitle(tpb(CUT.slice(0, 74))), true);
  assert.equal(mayBeCutTitle(tpb(CUT.slice(0, 73))), false);
  assert.equal(mayBeCutTitle(tpb(FULL)), false);
  assert.equal(mayBeCutTitle(tpb(CUT, { source: "eztv" })), false);
  assert.equal(mayBeCutTitle(tpb(CUT, { source: "" })), false);
});

test("findFullTitle: extends the title only from a single matching video file", () => {
  const find = (...names) => findFullTitle(files(...names), tpb(CUT));
  assert.equal(find(`${FULL}.mkv`, `${FULL}.nfo`, "Torrent Downloaded From UIndex.org .txt"), FULL);
  assert.equal(find(`${FULL}.mkv`, `${FULL}-sample.mkv`), FULL);
  assert.equal(find(`${CUT}.mkv`), CUT);
  assert.equal(find(`${CUT}.mkv`, `${CUT}.extras.mkv`), "");
  assert.equal(find(`${CUT} part1.mkv`, `${CUT} part2.mkv`), "");
  assert.equal(find("Another.Name.1080p.mkv", `${FULL}.nfo`), "");
  assert.equal(find(), "");
});

test("findFullTitle: completes a season pack from the shared ending of its episodes", () => {
  const pack = tpb("Some Very Long Show Name S04 Complete Season 1080p NF WEB-DL DD 5 1 H 264-pl");
  const episode = (n, end) => `Some Very Long Show Name S04E0${n} Name ${n} 1080p NF WEB-DL DD 5 1 H 264-${end}.mkv`;
  assert.equal(findFullTitle(files(episode(1, "playWEB"), episode(2, "playWEB")), pack), `${pack.title}ayWEB`);
  assert.equal(findFullTitle(files(episode(1, "playWEB"), episode(2, "plus")), pack), "");
});

test("inferFromGroups: completes a cut release group only when one known group fits", () => {
  const item = tpb("Fallout S02E06 1080p H 264-Kitsun");
  assert.equal(inferFromGroups(item, new Set(["Kitsune", "FLUX"])), `${item.title}e`);
  assert.equal(inferFromGroups(item, new Set(["Kitsun"])), item.title);
  assert.equal(inferFromGroups(item, new Set(["Kitsune", "KitsunX"])), "");
  assert.equal(inferFromGroups(item, new Set(["Kitsun", "Kitsune"])), "");
  assert.equal(inferFromGroups(item, new Set(["FLUX"])), "");
  assert.equal(inferFromGroups(tpb("Show 1080p WEB-DL DDP5 1 H 2"), new Set(["DLX"])), "");
});

test("parseForm: reads and clamps the cut title settings", () => {
  const on = srv.parseForm("completeCutTitles=on&maxTitleLookups=0");
  assert.deepEqual([on.completeCutTitles, on.maxTitleLookups], [true, 0]);
  const off = srv.parseForm("maxTitleLookups=99");
  assert.deepEqual([off.completeCutTitles, off.maxTitleLookups], [false, 10]);
  assert.equal(srv.parseForm("maxTitleLookups=").maxTitleLookups, 3);
  const env = srv.applyEnvOverrides({ maxTitleLookups: 3 }, { COMPLETE_CUT_TITLES: "false", MAX_TITLE_LOOKUPS: "0" });
  assert.deepEqual([env.completeCutTitles, env.maxTitleLookups], [false, 0]);
});

test("completeCutTitles: completes titles, caches lookups, and keeps originals on failure or timeout", async () => {
  const prev = { ...srv.getConfig() };
  const hits = [];
  const upstream = http.createServer((req, res) => {
    hits.push(req.url);
    const reply = () => {
      if (req.url.startsWith("/broken-")) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<script>window.pageToken='t';window.csrfToken='c';</script>${files(`${FULL}.mkv`)}`);
    };
    if (req.url.startsWith("/slow-")) setTimeout(reply, 300);
    else reply();
  });
  const fs = http.createServer((req, res) => {
    res.writeHead(500, { "content-type": "application/json" });
    res.end("{}");
  });
  await Promise.all([upstream, fs].map(s => new Promise(r => s.listen(0, "127.0.0.1", r))));
  clearAllCaches();
  srv.resetFailoverState();
  srv.setConfigForTest({
    baseUrl: `http://127.0.0.1:${upstream.address().port}`,
    fallbackBaseUrls: [],
    flaresolverrUrl: `http://127.0.0.1:${fs.address().port}/v1`,
    tryDirectFirst: true
  });
  const item = (id, slug, title = CUT) => ({ id, title, source: "tpb", relPath: `/${slug}-${id}/` });

  try {
    const input = [item("1", "cut"), item("2", "short", "Short Title")];
    for (let i = 0; i < 2; i++) {
      assert.deepEqual((await completeCutTitles(input)).map(x => x.title), [FULL, "Short Title"]);
    }
    assert.deepEqual(hits, ["/cut-1/"]);

    assert.equal((await completeCutTitles([item("3", "broken")]))[0].title, CUT);

    // Over budget: original title now, completed from cache once the lookup has finished
    assert.equal((await completeCutTitles([item("4", "slow")], { budgetMs: 50 }))[0].title, CUT);
    await new Promise(r => setTimeout(r, 500));
    assert.equal((await completeCutTitles([item("4", "slow")], { budgetMs: 50 }))[0].title, FULL);
    assert.equal(hits.filter(u => u === "/slow-4/").length, 1);

    // Siblings: one lookup completes the whole season, other uploaders are not guessed
    clearAllCaches();
    hits.length = 0;
    const cutTo75 = s => s.slice(0, 75);
    const ep = (id, n, uploader, name) => ({ ...item(id, "ep", cutTo75(`Orphan Black S04E${n} ${name} 1080p NF WEB-DL DD 5 1 H 264-playWEB`)), uploader });
    const season = [
      { ...item("10", "ep"), uploader: "tvteam" },
      ep("11", "01", "tvteam", "The Collapse of Nature"),
      ep("12", "10", "tvteam", "From Dancing Mice to Psychopaths")
    ];
    const done = await completeCutTitles(season);
    assert.ok(done.every(x => x.title.endsWith("H 264-playWEB")), JSON.stringify(done.map(x => x.title)));
    assert.deepEqual(hits, ["/ep-10/"]);
    const foreign = await completeCutTitles([season[0], { ...season[1], id: "13", uploader: "other" }], { maxLookups: 0 });
    assert.equal(foreign[1].title, season[1].title);

    // Known release group in the same results: nothing to look up
    hits.length = 0;
    const flux = "House of the Dragon S03E02 2160p HMAX WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX";
    assert.equal((await completeCutTitles([item("20", "g", flux), item("21", "g", "Other.Show.S01E01-FLUX")]))[0].title, flux);
    assert.deepEqual(hits, []);

    // Lookup limit per call
    await completeCutTitles([30, 31, 32, 33, 34, 35, 36].map(n => item(String(n), "limit")));
    assert.equal(hits.length, 3);

    // Settings: 0 opens no detail pages, completeCutTitles=false leaves titles alone
    clearAllCaches();
    hits.length = 0;
    srv.setConfigForTest({ maxTitleLookups: 0 });
    const cutGroup = item("40", "g", "The Pitt S02E02 8 00 A M REPACK 1080p AMZN WEB-DL DDP5 1 Atmos H 264-Kitsun");
    const listing = [cutGroup, item("41", "g", "Other.Show.S01E01-Kitsune"), item("42", "g")];
    assert.deepEqual((await completeCutTitles(listing)).map(x => x.title), [`${cutGroup.title}e`, listing[1].title, CUT]);
    srv.setConfigForTest({ completeCutTitles: false, maxTitleLookups: 3 });
    assert.deepEqual(await completeCutTitles(listing), listing);
    assert.deepEqual(hits, []);
  } finally {
    await Promise.all([upstream, fs].map(s => new Promise(r => { s.close(r); s.closeAllConnections(); })));
    srv.setConfigForTest(prev);
    srv.resetFailoverState();
    clearAllCaches();
  }
});
