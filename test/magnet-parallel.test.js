const test = require("node:test");
const assert = require("node:assert/strict");
const srv = require("../server.js");
const { resolveMagnetCached } = require("../src/magnet");
const { magnetCache, searchTokenCache } = require("../src/cache");

test("resolveMagnetCached: looks up at most 3 magnets at once, each torrent only once, and one by one after a refusal", async () => {
  const baseUrl = srv.getEffectiveBaseUrl();
  const prevFetch = global.fetch;
  let running = 0;
  let maxRunning = 0;
  const asked = [];
  let refuse = false;

  const setToken = () => srv.setLimitedCache(searchTokenCache, baseUrl, { searchPageToken: "t", csrf: "c", cookies: [], baseUrl }, 16, 60000);
  setToken();
  global.fetch = async (url, options) => {
    if (!String(url).includes("/ajax/")) throw new Error("no FlareSolverr in the test");
    const id = new URLSearchParams(options.body).get("torrent_id");
    asked.push(id);
    maxRunning = Math.max(maxRunning, ++running);
    await new Promise(resolve => setTimeout(resolve, 10));
    running--;
    if (refuse) return new Response("{}", { status: 429 });
    return new Response(JSON.stringify({ success: true, magnet: `magnet:?xt=urn:btih:${id.padStart(40, "0")}` }));
  };

  try {
    const ids = Array.from({ length: 12 }, (_, i) => String(9000 + i));
    const magnets = await Promise.all([...ids, ids[0]].map(id => resolveMagnetCached(id, `/x-${id}/`)));
    assert.deepEqual(magnets, [...ids, ids[0]].map(id => `magnet:?xt=urn:btih:${id.padStart(40, "0")}`));
    assert.deepEqual(asked, ids);
    assert.equal(maxRunning, 3);

    refuse = true;
    await assert.rejects(resolveMagnetCached("8000", "/x-8000/"));
    refuse = false;
    setToken();
    maxRunning = 0;
    await Promise.all(["8001", "8002", "8003", "8004"].map(id => resolveMagnetCached(id, `/x-${id}/`)));
    assert.equal(maxRunning, 1);
  } finally {
    global.fetch = prevFetch;
    magnetCache.clear();
    searchTokenCache.clear();
  }
});
