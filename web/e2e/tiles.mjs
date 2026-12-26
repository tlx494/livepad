// Round 8 Z2: what shows beside a picture that does not fill its tile, light and dark. No key is real.
// Run: npm run build (in server and web), then `E2E_PORT=7815 node e2e/tiles.mjs`.
import { join } from "node:path";

process.env.E2E_PORT ??= "7815";
const { checker, PORT, SHOTS } = await import("./lib.mjs");
const { house, launch, openPage, sleep, slowServer, until } = await import("./walk-lib.mjs");
const { results, check } = checker();
const srv = await slowServer(PORT);
const browser = await launch();
const colour = (p, sel) => p.$$eval(sel, (l) => l.map((e) => getComputedStyle(e).backgroundColor));
const WHITE = "rgb(255, 255, 255)";

try {
  const sketch = await srv.session("Sketch");
  const picture = await srv.session("Picture");
  for (const sid of [sketch, picture]) {
    const p = await openPage(browser, srv, { w: 1280, h: 800, sid });
    await until(() => p.evaluate(() => window.livepad?.conn?.connected === true), 8000);
    await house(p);
    await until(() => p.$$eval(".thumb img", (l) => l.length === 3 && l.every((i) => i.naturalWidth)), 20000);
    if (sid === picture) await p.click(".thumb");
    await sleep(1500);
    await p.close();
  }
  for (const dark of [true, false]) {
    const name = dark ? "-dark" : "";
    const p = await openPage(browser, srv, { w: 1280, h: 800, dark, sid: sketch, dpr: 2 });
    await until(() => p.$$eval(".thumb img", (l) => l.length === 3 && l.every((i) => i.naturalWidth)), 20000);
    const strip = await colour(p, ".thumb");
    check(`option tiles show no paper beside their pictures${name}`, strip.length === 3 && !strip.includes(WHITE), strip);
    await p.screenshot({ path: join(SHOTS, `r8z2-tiles-options${name}.png`) });
    await p.evaluate(() => window.livepadFeatures.gallery.open());
    await until(() => p.$$eval(".lp-card-open img", (l) => l.length >= 2 && l.every((i) => i.naturalWidth)), 8000);
    await sleep(500);
    const of = async (sid) => (await colour(p, `[data-session="${sid}"]`))[0];
    check(`a sketch keeps its paper in the gallery${name}`, (await of(sketch)) === WHITE, await of(sketch));
    check(`a picture does not${name}`, (await of(picture)) !== WHITE, await of(picture));
    await p.screenshot({ path: join(SHOTS, `r8z2-tiles-gallery${name}.png`) });
    await p.close();
  }
} finally {
  await browser.close();
  await srv.down();
}
console.log(`${results.filter((r) => r.ok).length} of ${results.length}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
