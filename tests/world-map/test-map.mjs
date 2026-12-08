// Actual homepage scripts and map assets run in Chromium. All remote requests are
// isolated: fixture GET responses only, no accounts, reservations or notifications.
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const repo = resolve(directory, '../..');
const { chromium } = await import(process.env.RIDE24_PLAYWRIGHT_PATH
  ? pathToFileURL(process.env.RIDE24_PLAYWRIGHT_PATH).href : 'playwright');
const args = process.env.RIDE24_CHROMIUM_ARGS ? JSON.parse(process.env.RIDE24_CHROMIUM_ARGS) : [];
const launchOptions = { headless: true, executablePath: process.env.RIDE24_CHROMIUM_PATH || undefined, args };
const browsers = [];
const fixture = JSON.parse(await readFile(resolve(directory, 'locations-fixture.json'), 'utf8'));
const output = resolve(directory, 'test-results');
await mkdir(output, { recursive: true });
const external = new Map();
const resources = [
  ['supabase.js', 'https://unpkg.com/@supabase/supabase-js@2'],
  ['vector.js', 'https://cdn.jsdelivr.net/npm/jsvectormap/dist/js/jsvectormap.min.js'],
  ['world.js', 'https://cdn.jsdelivr.net/npm/jsvectormap/dist/maps/world.js'],
  ['vector.css', 'https://cdn.jsdelivr.net/npm/jsvectormap/dist/css/jsvectormap.min.css'],
  ['flatpickr.js', 'https://cdn.jsdelivr.net/npm/flatpickr'],
  ['flatpickr.css', 'https://cdn.jsdelivr.net/npm/flatpickr/dist/flatpickr.min.css'],
  ['flatpickr-pl.js', 'https://npmcdn.com/flatpickr/dist/l10n/pl.js']
];
for (const [name, url] of resources) {
  const content = process.env.RIDE24_TEST_EXTERNAL_DIR
    ? await readFile(resolve(process.env.RIDE24_TEST_EXTERNAL_DIR, name))
    : Buffer.from(await (await fetch(url)).arrayBuffer());
  external.set(url, content);
}
const type = path => ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }[extname(path)] || 'application/octet-stream');
const report = [];

async function pageFor(viewport, { language = 'pl', legacy = false, assetFailure = false, rows = fixture } = {}) {
  const browser = await chromium.launch(launchOptions);
  browsers.push(browser);
  const context = await browser.newContext({ viewport });
  const requests = [];
  const writes = [];
  const errors = [];
  const warnings = [];
  await context.addInitScript(value => {
    localStorage.setItem('lang', value);
    // User dismisses the independent cookie banner before using the map.
    localStorage.setItem('cookie_consent', 'reject');
  }, language);
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ url: request.url(), method: request.method() });
    if (!['GET', 'HEAD'].includes(request.method())) {
      writes.push(request.url());
      return route.abort();
    }
    if (url.hostname === 'ride24.test') {
      let file = resolve(repo, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
      if (!file.startsWith(repo + '/')) return route.abort();
      if (assetFailure && url.pathname.endsWith('/maps/regions-v1.json')) return route.fulfill({ status: 503, body: 'Fixture asset failure' });
      try { return route.fulfill({ contentType: type(file), body: await readFile(file) }); }
      catch { return route.fulfill({ status: 404, body: 'Not found' }); }
    }
    if (url.hostname.endsWith('.supabase.co')) {
      let data = [];
      if (url.pathname.endsWith('/partner_locations')) {
        data = rows;
        const country = url.searchParams.get('country');
        if (country?.startsWith('eq.')) data = data.filter(item => item.country === country.slice(3));
      }
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(data), headers: { 'access-control-allow-origin': '*' } });
    }
    if (external.has(request.url())) return route.fulfill({ contentType: type(resources.find(item => item[1] === request.url())[0]), body: external.get(request.url()) });
    if (url.hostname === 'challenges.cloudflare.com') return route.fulfill({ contentType: 'text/javascript', body: 'window.turnstile={render:()=>1,reset:()=>{}};' });
    return route.fulfill({ status: 200, body: '' });
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); });
  await page.goto('https://ride24.test/' + (legacy ? '?ride24Map=legacy' : ''), { waitUntil: 'networkidle' });
  return { page, context: { close: async () => { await context.close(); await browser.close(); } }, requests, writes, errors, warnings };
}

try {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 360, height: 640 }, { width: 320, height: 568 }, { width: 844, height: 390 }]) {
    const state = await pageFor(viewport);
    const { page } = state;
    assert(!state.requests.some(r => r.url.includes('regions-v1.json')), 'Geometry must load only after opening map');
    await page.evaluate(() => openWorldMap());
    await page.waitForSelector('.r24-map-coverage');
    assert.equal(await page.locator('.r24-map-coverage').count(), 5);
    assert.equal(await page.locator('#worldMapSvg svg text').count(), 0, 'No map labels or counters');
    assert.equal(await page.locator('.r24-area-count').count(), 0, 'No location count before selection');
    assert.equal(await page.locator('#worldMapModal img:not(.r24-map-flag)').count(), 0, 'No logo');
    await page.waitForFunction(() => [...document.querySelectorAll('.r24-map-flag')].every(img => img.complete && img.naturalWidth > 0));
    assert.equal(await page.locator('.r24-area-choice .r24-map-flag').count(), 5, 'Destination flags');
    assert(await page.locator('.r24-map-flag').evaluateAll(images => images.every(img => img.complete && img.naturalWidth > 0)), 'Flags must load');
    assert.match(await page.locator('.r24-area-choice[data-area="PT-AZORES"] img').getAttribute('src'), /\/flags\/pt\.svg$/);
    assert.match(await page.locator('.r24-area-choice[data-area="PT-MADEIRA"] img').getAttribute('src'), /\/flags\/pt\.svg$/);
    const layout = await page.evaluate(() => {
      const m = document.querySelector('.world-map-content');
      const p = document.getElementById('worldMapSvg').getBoundingClientRect();
      const list = document.querySelector('.world-locations-panel').getBoundingClientRect();
      return { horizontalOverflow: m.scrollWidth - m.clientWidth, scroll: m.scrollHeight - m.clientHeight, sideBySide: list.left > p.left + p.width - 2, bottom: m.getBoundingClientRect().bottom };
    });
    assert(layout.horizontalOverflow <= 1, 'No horizontal scrolling');
    assert(layout.bottom <= viewport.height + 1, 'Modal must fit viewport');
    assert(layout.scroll <= 75, 'Initial view needs at most a short scroll on the smallest phones');
    assert.equal(layout.sideBySide, viewport.width > 768 || viewport.height < 500 && viewport.width > 600);
    await page.locator('.r24-map-target[data-area="CY"]').click();
    assert.equal(await page.locator('.r24-area-count strong').textContent(), '3');
    assert.equal(await page.locator('.r24-map-location').count(), 3);
    assert.equal(await page.locator('.r24-map-coverage.is-selected').count(), 1);
    assert.match(await page.locator('#countryLocationsTitle .r24-map-flag').getAttribute('src'), /\/flags\/cy\.svg$/);
    assert.equal(await page.locator('#worldMapSvg svg text').count(), 0);
    await page.screenshot({ path: resolve(output, 'map-' + viewport.width + '-cyprus.png') });
    await page.locator('.r24-map-location').filter({ hasText: 'Larnaca Airport (LCA)' }).click();
    assert.equal(await page.inputValue('#smart-search-pickup'), 'Larnaca Airport (LCA)');
    assert.equal(await page.inputValue('#smart-search-drop'), 'Larnaca Airport (LCA)');
    await page.waitForTimeout(750);
    const selection = await page.evaluate(() => ({ pickup: SELECTED_PICKUP, drop: SELECTED_DROP, dropdowns: [...document.querySelectorAll('#pickup-results,#drop-results')].some(x => x.classList.contains('show')) }));
    assert.equal(selection.pickup.country, 'Cyprus');
    assert.equal(selection.pickup.city, 'Larnaca');
    assert.deepEqual(selection.pickup, selection.drop);
    assert.equal(selection.dropdowns, false);
    assert.equal(await page.locator('#worldMapModal').isVisible(), false);

    // Reopen and exercise separate island lists plus expansion of the mainland list.
    for (const [id, count] of [['PT-AZORES', 3], ['PT-MADEIRA', 4], ['BG', 2], ['PT', 10]]) {
      await page.evaluate(() => openWorldMap());
      await page.locator('.r24-map-target[data-area="' + id + '"]').click();
      assert.equal(await page.locator('.r24-area-count strong').textContent(), String(count));
      assert.equal(await page.locator('.r24-map-location').count(), Math.min(count, 4));
      if (count > 4) {
        await page.locator('.r24-map-more').click();
        assert.equal(await page.locator('.r24-map-location').count(), count);
      }
      await page.locator('.r24-map-back').click();
      assert.equal(await page.locator('.r24-area-count').count(), 0);
      await page.evaluate(() => closeWorldMap());
    }
    // Search proceeds with the existing object and dates, without creating a booking.
    await page.evaluate(() => openWorldMap());
    await page.locator('.r24-map-target[data-area="PT-AZORES"]').click();
    await page.locator('.r24-map-location').filter({ hasText: 'Ponta Delgada Airport (PDL)' }).click();
    const pickupDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const dropDate = new Date(Date.now() + 34 * 86400000).toISOString().slice(0, 10);
    await page.evaluate(([pickup, drop]) => {
      document.getElementById('pickup-date').value = pickup;
      document.getElementById('drop-date').value = drop;
    }, [pickupDate, dropDate]);
    await page.locator('#searchBtn').click();
    const search = await page.evaluate(() => JSON.parse(localStorage.getItem('searchParams')));
    assert.equal(search.pickup_location.location_name, 'Ponta Delgada Airport (PDL)');
    assert.equal(search.pickup_location.region, 'Azores');
    assert.deepEqual(search.pickup_location, search.drop_location);
    assert.equal(search.pickup_date, pickupDate);
    assert.equal(state.writes.length, 0, 'No remote writes');
    assert.deepEqual(state.errors, [], 'No homepage runtime errors');
    assert(!state.warnings.some(value => value.includes('restoring the previous map')), 'New map must not silently fall back in normal cases');
    report.push({ viewport, layout, locations: 22, selection: 'passed', search: 'passed' });
    await state.context.close();
  }

  const english = await pageFor({ width: 390, height: 844 }, { language: 'en' });
  await english.page.evaluate(() => openWorldMap());
  await english.page.locator('.r24-map-target[data-area="PT"]').click();
  assert.equal(await english.page.locator('#countryLocationsTitle').textContent(), 'Mainland Portugal');
  assert.match(await english.page.locator('.r24-area-count').textContent(), /10locations/);
  await english.page.evaluate(() => setLang('pl'));
  assert.equal(await english.page.locator('#countryLocationsTitle').textContent(), 'Portugalia kontynentalna');
  await english.page.keyboard.press('Escape');
  assert.equal(await english.page.locator('#worldMapModal').isVisible(), false);
  assert.deepEqual(english.errors, []);
  await english.context.close();

  // All new standard countries/territories get a locally hosted flag without
  // another code deployment. Existing island assignments retain parent flags.
  const registryCheck = await pageFor({ width: 1280, height: 800 });
  const registry = await registryCheck.page.evaluate(() => Object.values(window.RIDE24_COUNTRIES));
  assert.equal(registry.length, 250);
  const missingAliases = await registryCheck.page.evaluate(() =>
    Object.values(window.RIDE24_COUNTRIES).filter(country =>
      [country.en, country.pl, country.code, country.code.toLowerCase()].some(value =>
        getRide24CountryCode(value) !== country.code)).map(country => country.code));
  assert.deepEqual(missingAliases, [], 'All PL/EN names and ISO codes resolve');
  await registryCheck.context.close();
  const allRows = registry.map(country => ({
    country: country.en, region: '', city: 'Fixture City',
    location_name: country.en + ' Fixture Office', type: 'office', active: true
  }));
  const everyCountry = await pageFor({ width: 1280, height: 800 }, { rows: allRows });
  await everyCountry.page.evaluate(() => openWorldMap());
  assert.equal(await everyCountry.page.locator('.r24-area-choice').count(), 250);
  await everyCountry.page.waitForFunction(() => {
    const flags = [...document.querySelectorAll('.r24-area-choice .r24-map-flag')];
    return flags.length === 250 && flags.every(img => img.complete && img.naturalWidth > 0);
  });
  assert.equal(everyCountry.writes.length, 0);
  assert.deepEqual(everyCountry.errors, []);
  await everyCountry.context.close();
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const serbia = await pageFor(viewport, { rows: [
      { country: 'Serbia', region: '', city: 'Belgrade', location_name: 'Belgrade Nikola Tesla Airport (BEG)', type: 'airport', active: true },
      { country: 'Serbia', region: '', city: 'Belgrade', location_name: 'Belgrade City', type: 'office', active: true },
      { country: 'Macedonia Północna', region: '', city: 'Skopje', location_name: 'Skopje City', type: 'city', active: true }
    ] });
    await serbia.page.evaluate(() => openWorldMap());
    assert.match(await serbia.page.locator('.r24-area-choice[data-area="RS"] img').getAttribute('src'), /\/flags\/rs\.svg$/);
    assert.match(await serbia.page.locator('.r24-area-choice[data-area="MK"] img').getAttribute('src'), /\/flags\/mk\.svg$/);
    await serbia.page.locator('.r24-area-choice[data-area="RS"]').click();
    await serbia.page.waitForFunction(() => {
      const flag = document.querySelector('#countryLocationsTitle img');
      return flag?.complete && flag.naturalWidth > 0;
    });
    assert.equal(await serbia.page.locator('.r24-area-count strong').textContent(), '2');
    await serbia.page.locator('.r24-map-location').filter({ hasText: 'Belgrade City' }).click();
    assert.equal(await serbia.page.inputValue('#smart-search-pickup'), 'Belgrade City');
    assert.equal(await serbia.page.inputValue('#smart-search-drop'), 'Belgrade City');
    assert.equal(serbia.writes.length, 0);
    assert.deepEqual(serbia.errors, []);
    await serbia.context.close();
  }

  // Island-only offers must not paint mainland Italy, and northern Cyprus must
  // not be grouped into the existing southern area.
  const island = await pageFor({ width: 1280, height: 800 }, { rows: [
    { id: 'sicily-fixture', country: 'Italy', region: 'Sicily', city: 'Catania', location_name: 'Catania Airport (CTA)', type: 'airport', active: true },
    { id: 'north-fixture', country: 'Cyprus', region: 'Northern Cyprus', city: 'Girne', location_name: 'Ercan Airport (ECN)', type: 'airport', active: true },
    // Partner rows stored with the country "North Cyprus" join the same northern area.
    { id: 'north-rcz-fixture', country: 'North Cyprus', region: 'Kyrenia (Girne)', city: 'Kyrenia', location_name: 'Kyrenia (Girne)', type: 'city', active: true }
  ] });
  await island.page.evaluate(() => openWorldMap());
  assert.equal(await island.page.locator('.r24-map-coverage[data-area="IT-SICILY"]').count(), 1);
  assert.equal(await island.page.locator('.r24-map-coverage[data-area="IT"]').count(), 0);
  assert.equal(await island.page.locator('.r24-map-coverage[data-area="CY-NORTH"]').count(), 1);
  assert.equal(await island.page.locator('.r24-map-coverage[data-area="CY"]').count(), 0);
  await island.context.close();

  // Island-only partners appear under their own flag + island destination;
  // the parent country must not become a selectable/green mainland area.
  const islandDestinations = await pageFor({ width: 1280, height: 800 }, { rows: [
    { id: 'mallorca-fixture', country: 'Spain', region: 'Balearic Islands', city: 'Palma', location_name: 'Son Sant Joan Airport', type: 'airport', active: true },
    { id: 'zanzibar-fixture', country: 'Tanzania', region: '', city: 'Kisauni', location_name: 'Abeid Amani Karume International Airport', type: 'airport', active: true }
  ] });
  await islandDestinations.page.evaluate(() => openWorldMap());
  assert.equal(await islandDestinations.page.locator('.r24-area-choice[data-area="ES-MALLORCA"]').count(), 1);
  assert.equal(await islandDestinations.page.locator('.r24-area-choice[data-area="TZ-ZANZIBAR"]').count(), 1);
  assert.equal(await islandDestinations.page.locator('.r24-area-choice[data-area="ES"]').count(), 0);
  assert.equal(await islandDestinations.page.locator('.r24-area-choice[data-area="TZ-MAINLAND"]').count(), 0);
  assert.equal(await islandDestinations.page.locator('.r24-map-coverage[data-area="ES"]').count(), 0);
  assert.equal(await islandDestinations.page.locator('.r24-map-coverage[data-area="TZ-MAINLAND"]').count(), 0);
  assert.match(await islandDestinations.page.locator('.r24-area-choice[data-area="ES-MALLORCA"]').textContent(), /Majorka/);
  assert.match(await islandDestinations.page.locator('.r24-area-choice[data-area="TZ-ZANZIBAR"]').textContent(), /Zanzibar/);
  await islandDestinations.context.close();

  const empty = await pageFor({ width: 320, height: 568 }, { rows: [] });
  await empty.page.evaluate(() => openWorldMap());
  assert.equal(await empty.page.locator('.r24-map-coverage').count(), 0);
  assert.match(await empty.page.locator('#countryLocations').textContent(), /Brak aktywnych/);
  await empty.context.close();

  const closing = await pageFor({ width: 390, height: 844 });
  await closing.page.evaluate(() => {
    openWorldMap();
    closeWorldMap();
  });
  await closing.page.waitForTimeout(200);
  assert.equal(await closing.page.locator('#worldMapModal').isVisible(), false, 'Late load cannot reopen closed map');
  await closing.page.evaluate(() => Promise.all([openWorldMap(), openWorldMap()]));
  await closing.page.evaluate(() => closeWorldMap());
  assert.equal(await closing.page.evaluate(() => document.body.style.overflow), '', 'Rapid repeated opening must restore page scrolling');
  await closing.context.close();

  for (const options of [{ legacy: true }, { assetFailure: true }]) {
    const state = await pageFor({ width: 1280, height: 800 }, options);
    await state.page.evaluate(() => openWorldMap());
    await state.page.waitForSelector('#worldMapSvg.jvm-container svg');
    assert.equal(await state.page.locator('#worldMapModal.r24-regions').count(), 0, 'Legacy fallback active');
    await state.page.evaluate(() => loadLocations('Cyprus'));
    await state.page.locator('.country-location-item').filter({ hasText: 'Larnaca Airport (LCA)' }).click();
    assert.equal(await state.page.inputValue('#smart-search-pickup'), 'Larnaca Airport (LCA)');
    assert.equal(state.writes.length, 0);
    await state.context.close();
  }
  await writeFile(resolve(output, 'report.json'), JSON.stringify({ passed: true, report, language: 'PL/EN', fallback: 'passed', islands: 'passed', empty: 'passed', closeRace: 'passed', remoteWrites: 0 }, null, 2));
  console.log(JSON.stringify({ passed: true, viewports: report.length, language: 'PL/EN', fallback: 'passed', islands: 'passed', empty: 'passed', closeRace: 'passed', completeFlags: 250, serbia: 'desktop/mobile passed', remoteWrites: 0 }));
} finally {
  await Promise.all(browsers.map(browser => browser.close()));
}
