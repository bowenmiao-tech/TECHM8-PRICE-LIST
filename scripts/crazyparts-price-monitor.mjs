import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { SpreadsheetFile, Workbook } from '@oai/artifact-tool';
import { reportCrazyPartsStatus, trackedFamilyFromArgs } from './crazyparts-status.mjs';
import { assertSupplierPage, assertProductResult } from './crazyparts-page-validation.mjs';
import { openCheckpoint } from './crazyparts-checkpoint.mjs';
import { protectedIpad, ipadCategory } from './crazyparts-ipad-rules.mjs';
import { readEmbeddedCollection, productsFromCollection } from './crazyparts-page-data.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(projectRoot, 'crazyparts-price-monitor.config.json');

function parseArgs(argv) {
  const options = {
    all: false,
    headful: false,
    maxModels: 0,
    concurrency: 1,
    families: [],
    models: [],
    rebuildLatest: false,
    listFamilies: false,
    historyPathFile: '',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--all') options.all = true;
    else if (arg === '--headful') options.headful = true;
    else if (arg === '--family') options.families.push(argv[++index]);
    else if (arg === '--model') options.models.push(argv[++index]);
    else if (arg === '--max-models') options.maxModels = Number(argv[++index] || 0);
    else if (arg === '--concurrency') options.concurrency = Number(argv[++index] || 1);
    else if (arg === '--rebuild-latest') options.rebuildLatest = true;
    else if (arg === '--list-families') options.listFamilies = true;
    else if (arg === '--history-path-file') options.historyPathFile = argv[++index];
    else if (arg === '--help') options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

function printHelp() {
  console.log(`TECHM8 Crazy Parts price monitor

Usage:
  node scripts/crazyparts-price-monitor.mjs --all
  node scripts/crazyparts-price-monitor.mjs --family "A Series"
  node scripts/crazyparts-price-monitor.mjs --model "a17-5g-(a176)"

Options:
  --all                Process every discovered model
  --family <name>      Process one menu family, for example "A Series"
  --model <slug/url>   Process one model; may be repeated
  --max-models <n>     Limit the selected models for a controlled test
  --concurrency <n>    Number of model pages processed in parallel (default 1)
  --headful            Show the browser window
  --rebuild-latest     Rebuild the workbook from the latest saved raw run
  --list-families      Log in and list the currently available model families
  --history-path-file  Save the exact successful history path for the sync step
`);
}

function brisbaneTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Brisbane',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}+10:00`;
}

function safeRunId(timestamp) {
  return timestamp.replace(/[-:]/g, '').replace('T', '-').replace('+1000', '').replace('+10:00', '');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanMenuText(text) {
  return String(text || '')
    .replace(/Coming Soon/gi, '')
    .replace(/New$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normaliseModelHref(input) {
  const value = String(input || '').trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return new URL(value).pathname;
  if (value.startsWith('/products/') || value.startsWith('/collection/')) return value.split('?')[0];
  return `/collection/${value.replace(/^\/+|\/+$/g, '')}`;
}

function isEligibleRepairModel(model) {
  if (/^ipad /i.test(model.family) && protectedIpad(model.name)) return false;
  const family = String(model.family || '').trim().toLowerCase();
  const name = String(model.name || '').trim();
  if (name.toLowerCase() === family) return false;
  // A menu entry that links to the whole family page (e.g. "MacBook Neo" ->
  // /collection/macbook) lists every model's parts, not one model's.
  const hrefSlug = decodeURIComponent(String(model.href || '').split('?')[0]).replace(/^\/collection\//i, '').toLowerCase();
  if (family && hrefSlug === family.replace(/\s+/g, '-')) return false;
  if (/\b(?:xbox|nintendo|playstation|steam deck)\b|^(?:PS[345]|Switch|Wii|GameCube|Game Boy|DS Lite|[23]DS)\b/i.test(name)) return false;
  if (family === 'sony' && (/playstation/i.test(name) || /^sony\s+xperia$/i.test(name))) return false;
  return true;
}

const macbookFamilies = new Set(['macbook pro', 'macbook air', 'macbook']);

function isMacbookFamily(family) {
  return macbookFamilies.has(String(family || '').trim().toLowerCase());
}

function categoryLabel(category) {
  const labels = {
    screen: 'Screen',
    screen_aftermarket: 'Aftermarket Screen',
    screen_premium_aftermarket: 'Premium Aftermarket Screen',
    screen_original: 'Original Screen',
    battery: 'Battery',
    charging_port: 'Charging Port',
    camera: 'Camera',
    speaker: 'Speaker',
    back_cover: 'Back Cover',
    fan: 'Fan',
    ipad_port_plug: 'Charging Port (Plug-in)',
    ipad_port_solder: 'Charging Port (Soldering)',
    ipad_port_flat: 'Charging Port',
    ipad_front_camera: 'Front Camera',
    ipad_rear_camera: 'Rear Camera',
  };
  if (labels[category]) return labels[category];
  if (String(category || '').startsWith('imac:')) return String(category).slice(5);
  if (String(category || '').startsWith('pixel:')) return String(category).slice(6);
  return '';
}

// Google Pixel keeps every available repair part. Screens use the screen
// labour; every other part uses the small-part labour (see sync config).
function pixelPartCategory(name) {
  const original = String(name || '').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
  if (!original) return null;
  if (/screen protector|tempered glass|privacy glass|hydrogel|protector film|\bfilm\b|\bcase\b|cover case|ring holder|wallet|wall charger|car charger|power adapter|charging cable|data cable|usb cable|adhesive|glue|sticker|\btape\b|tool kit|opening tool|screwdriver|stylus/i.test(original)) return null;
  // Parts of other brands occasionally appear on a Pixel page.
  if (/\b(?:samsung|galaxy|iphone|ipad|huawei|xiaomi|redmi|oppo|motorola|oneplus|nokia|sony|vivo|realme)\b/i.test(original)) return null;

  const pick = (label) => `pixel:${label}`;
  const isScreen = /\b(?:oled|amoled|lcd|display|screen)\b/i.test(original)
    && /(assembly|replacement|digitizer)/i.test(original)
    && !/(bracket|connector|flex|sidebar|frame only|glass only|digitizer only)/i.test(original);
  if (isScreen) return pick(/\bouter\b/i.test(original) ? 'Outer Screen Replacement' : 'Screen Replacement');
  if (/\bbattery\b/i.test(original) && !/(connector|flex|cover|door)/i.test(original)) return pick('Battery Replacement');
  if (/wireless charging/i.test(original)) return pick('Wireless Charging Coil');
  if (/(charging port|charge port|charging board|usb[- ]?c (?:port|board)|sub ?board)/i.test(original)) return pick('Charging Port');
  if (/(rear|back) housing/i.test(original)) return pick('Back Housing');
  if (/cover top glass/i.test(original)) return pick('Back Top Glass');
  if (/(rear|back) (?:cover|door)(?: glass)?/i.test(original)) return pick('Back Glass');
  if (/camera/i.test(original) && /(lens|bezel|glass)/i.test(original)) return pick('Rear Camera Lens');
  if (/front camera|selfie camera/i.test(original)) return pick('Front Camera');
  if (/rear camera|back camera|main camera/i.test(original)) return pick('Rear Camera');
  if (/main ?board flex|motherboard flex/i.test(original)) return pick('Main Board Flex');
  if (/mid(?:dle)? frame|frame only|lcd frame|housing bezel/i.test(original)) return pick('Mid Frame');
  if (/earpiece/i.test(original)) return pick('Earpiece Speaker');
  if (/speaker|buzzer|ringer/i.test(original)) return pick('Loud Speaker');
  if (/(power|volume).*flex/i.test(original)) return pick('Power / Volume Flex');
  if (/side button|power button|volume button/i.test(original)) return pick('Side Buttons');
  if (/sim card (?:reader|slot)/i.test(original)) return pick('SIM Card Reader');
  if (/sim (?:card )?tray/i.test(original)) return pick('SIM Card Tray');
  if (/vibrat/i.test(original)) return pick('Vibrator');
  if (/fingerprint/i.test(original)) return pick('Fingerprint Sensor');
  if (/microphone/i.test(original)) return pick('Microphone');
  if (/antenna/i.test(original)) return pick('Antenna');

  // Anything else must look like a real part listing; bare colour names are
  // accessory variants (cases) whose title only shows the colour.
  if (!/\s(?:for|compatible)\b/i.test(original)
    && !/\b(?:flex|cable|board|bracket|frame|module|sensor|connector|antenna|glass|housing|reader|motor|coil|button)\b/i.test(original)) return null;
  const generic = original
    .replace(/^(?:AMPLUS|AMP|BQ7|PULL-A|REFURB)\s+/i, '')
    .split(/\s+(?:for|compatible)\b/i)[0]
    .replace(/\b[A-Z]\d{3}-\d{5}-\d{2}\b/g, '')
    .replace(/\((?:PULL-A|Service Pack|AU Version)\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!generic || /^(?:google|pixel)$/i.test(generic)) return null;
  return pick(generic.slice(0, 60));
}

function imacPartCategory(name) {
  const original = String(name || '').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
  const value = original.toLowerCase();
  if (!original) return null;
  if (/lcd display assembly|complete (?:lcd|display|screen)|screen assembly|display assembly/i.test(original)) return 'imac:Screen';
  if (/display flex cable|lcd flex cable|screen flex cable/i.test(original)) return 'imac:Display Cable';
  if (/screen adhesive|adhesive tape/i.test(original)) return 'imac:Screen Adhesive';
  if (/power supply/i.test(original)) return 'imac:Power Supply';
  if (/backlight board/i.test(original)) return 'imac:Backlight Board';
  if (/\bfan\b/i.test(original)) return 'imac:Fan';
  if (/speaker/i.test(original)) return 'imac:Speaker';
  if (/camera|facetime/i.test(original)) return 'imac:Camera';
  if (/stand|hinge/i.test(original)) return 'imac:Stand / Hinge';
  if (/logic board|motherboard/i.test(original)) return 'imac:Logic Board';
  if (/ssd|solid state/i.test(original)) return 'imac:SSD';
  if (/hard (?:drive|disk)|\bhdd\b/i.test(original)) return 'imac:Hard Drive';
  if (/wi-?fi|bluetooth/i.test(original)) return 'imac:Wi-Fi / Bluetooth';

  const generic = original
    .replace(/^(?:AMPLUS|BQ7)\s+/i, '')
    .replace(/\s+\(PULL-A\).*$/i, '')
    .split(/\s+(?:for|compatible (?:with|for))\s+iMac\b/i)[0]
    .replace(/\s+/g, ' ')
    .trim();
  if (!generic || value === 'imac') return null;
  return `imac:${generic.slice(0, 80)}`;
}

function classifyProduct(name, family, productReference = '') {
  const original = String(name || '').replace(/[–—]/g, '-');
  const value = original.toLowerCase();
  const qualityMarker = `${original} ${String(productReference || '')}`;
  const normalizedFamily = String(family || '').trim().toLowerCase();
  if (normalizedFamily.startsWith('ipad ')) return ipadCategory(name);

  if (normalizedFamily === 'imac') return imacPartCategory(original);
  if (normalizedFamily === 'pixel') return pixelPartCategory(original);

  if (isMacbookFamily(normalizedFamily)) {
    if (/keyboard|keycap|keyboard backlight|top case with keyboard/i.test(original)) return null;

    const screenExcluded = /(screen protector|tempered glass|front glass|glass only|display flex|lcd flex|screen flex|flex cable|connector|adhesive|tape|tester|frame only|housing)/i;
    const screenAssembly = /(complete\s+(?:lcd|display|screen)|lcd display assembly|screen assembly|display assembly)/i;
    if (!screenExcluded.test(original) && screenAssembly.test(original)) {
      if (/\b(?:AMPLUS|AMP)\b/i.test(qualityMarker)) return 'screen_aftermarket';
      if (/\bBQ7\b/i.test(qualityMarker)) return 'screen_premium_aftermarket';
      if (/\bPULL[- ]?A\b/i.test(qualityMarker)) return 'screen_original';
      return null;
    }

    const batteryExcluded = /(battery adhesive|battery sticker|battery connector|battery connect|battery indicator|battery tester|battery flex|battery cable|battery board|power bank|screws?\b|charger ic|charging ic)/i;
    if (/\bbattery\b/i.test(original) && !batteryExcluded.test(original)) return 'battery';

    const portExcluded = /(fpc connector|on the motherboard|test cable|flex cable|controller ic|adapter|wall charger|car charger)/i;
    const portTerms = /(usb[- ]?c board|charging port|charge port|magsafe (?:dc-?in )?(?:board|port)|dc-?in board|i\/o board)/i;
    if (portTerms.test(original) && !portExcluded.test(original)) return 'charging_port';

    if (/(?:loud\s*)?speaker/i.test(original) && !/(speaker adhesive|speaker mesh|speaker grill|speaker cable|speaker flex|speaker connector)/i.test(original)) return 'speaker';
    if (/(bottom case|bottom cover|back cover|rear cover)/i.test(original) && !/(screw|keyboard)/i.test(original)) return 'back_cover';
    if (/\bfan\b/i.test(original) && !/(fan connector|fan cable)/i.test(original)) return 'fan';
    return null;
  }

  const screenExcluded = /(screen protector|tempered glass|protective glass|rear cover|back glass|tester|testing|test cable|fpc connector|lcd connector|screen connector|display connector|screen flex|lcd flex|digitizer flex|frame only|middle frame|housing|front glass|screen glass only)/i;
  const screenTerms = /(\blcd\b|\boled\b|screen replacement|screen assembly|display assembly|digitizer)/i;
  if (!screenExcluded.test(value) && screenTerms.test(value)) return 'screen';

  const batteryExcluded = /(battery adhesive|battery sticker|battery pull tab|battery cover|battery door|battery connector|battery tester|power bank|battery case)/i;
  const batteryTerms = /\bbattery\b|\b\d{3,5}\s?mah\b.*\beb-[a-z0-9-]+/i;
  if (batteryTerms.test(value) && !batteryExcluded.test(value)) return 'battery';

  const portTerms = /(charging port|charge port|charger port|charging board|charge board|dock connector|charging connector|usb[- ]?[c]?(?: port| connector)|\bcport\b)/i;
  const portExcluded = /(tester|test cable|wall charger|car charger|charging adapter)/i;
  if (portTerms.test(value) && !portExcluded.test(value)) return 'charging_port';

  const cameraTerms = /(front camera|rear camera|camera module|camera assembly)/i;
  const cameraExcluded = /(camera glass|camera lens|lens glass|camera frame|camera cover|camera protector|camera protection)/i;
  if (cameraTerms.test(value) && !cameraExcluded.test(value)) return 'camera';

  return null;
}

function productMatchesModel(productName, modelHeading, model) {
  const family = String(model?.family || '').trim().toLowerCase();
  if (family !== 'a series') return true;

  const title = String(productName || '');
  const heading = String(modelHeading || '');
  const parenthetical = [...heading.matchAll(/\(([^)]+)\)/g)].map((match) => match[1]).join(' ');
  const modelCodes = parenthetical.match(/\b[A-Z]\d{2,4}[A-Z]?\b/gi) || [];
  if (modelCodes.some((code) => new RegExp(`\\b${code}[A-Z]?\\b`, 'i').test(title))) return true;

  const plainHeading = heading.replace(/^Samsung\s+(?:Galaxy\s+)?/i, '').trim();
  const token = plainHeading.match(/^([A-Z]\d+[A-Z]*)\b/i)?.[1];
  if (!token) return true;
  return new RegExp(`\\b(?:Samsung(?:\\s+Galaxy)?|Galaxy)\\s+${token}\\b`, 'i').test(title);
}

function parseMoney(value) {
  const number = Number(String(value || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(number) ? number : null;
}

function productCountFromPageText(value) {
  const text = String(value || '').replace(/,/g, '').replace(/\s+/g, ' ');
  const patterns = [
    /\b\d+\s*-\s*\d+\s+of\s+(\d+)\b/i,
    /\bshowing\s+\d+\s+(?:to|-)\s+\d+\s+of\s+(\d+)\b/i,
    /(\d+)\s+items?\b/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1]);
  }
  return 0;
}

function isAvailableStock(stock) {
  return /in stock|low stock/i.test(stock || '');
}

async function launchBrowser(config, headful) {
  const baseOptions = {
    headless: !headful && config.browserHeadless !== false,
    args: ['--disable-blink-features=AutomationControlled'],
  };

  const channels = [config.browserChannel, 'chrome', 'msedge'].filter(Boolean);
  let lastError;
  for (const channel of [...new Set(channels)]) {
    try {
      return await chromium.launch({ ...baseOptions, channel });
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(`Could not launch Chrome or Edge: ${lastError?.message || 'unknown error'}`);
}

async function selectDispatchWarehouse(page, config) {
  const dialog = page.getByRole('dialog').filter({ hasText: 'Choose your dispatch store' });
  const visible = await dialog.waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false);
  if (!visible) return;

  const warehouse = config.dispatchWarehouse || 'Sydney Warehouse';
  const option = dialog.getByText(warehouse, { exact: true });
  if (!await option.isVisible().catch(() => false)) {
    throw new Error(`Crazy Parts requested a dispatch store, but ${warehouse} was not available.`);
  }

  await option.click();
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
}

async function verifySupplierPage(page, response, config) {
  let lastError;
  const deadline = Date.now() + (config.allowManualVerification ? 180000 : 0);
  do {
    try {
      assertSupplierPage({
        // After a manual challenge the initial response still says 403;
        // validate the newly loaded document instead of that old response.
        status: lastError ? 200 : response?.status(),
        title: await page.title(),
        heading: await page.locator('h1').first().innerText({ timeout: 1000 }).catch(() => ''),
        text: await page.locator('body').innerText(),
        url: page.url(),
      });
      return;
    } catch (error) {
      if (error.code !== 'CRAZYPARTS_VERIFICATION' || Date.now() >= deadline) throw error;
      if (!lastError) console.warn('Complete the Crazy Parts security verification in this browser window. Waiting up to 3 minutes.');
      lastError = error;
      await sleep(1000);
    }
  } while (Date.now() < deadline);
  throw lastError;
}

async function login(page, config, email, password) {
  let finalDetail = '';
  const attempts = Math.max(1, config.loginAttempts || 1);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const loginResponse = await page.goto(`${config.baseUrl}/account/login`, {
      waitUntil: 'domcontentloaded',
      timeout: config.navigationTimeoutMs,
    });
    await verifySupplierPage(page, loginResponse, config);

    await page.getByPlaceholder('Enter your email address').fill(email);
    await page.getByPlaceholder('Enter your password').fill(password);
    const termsCheckbox = page.getByRole('checkbox', { name: /terms and conditions/i });
    if (await termsCheckbox.isVisible().catch(() => false)) {
      await termsCheckbox.setChecked(true);
    }
    await selectDispatchWarehouse(page, config);
    try {
      await Promise.all([
        page.waitForURL((url) => (
          !/\/account\/login\/?$/i.test(url.pathname)
          && (/\/member\/dashboard\/?$/i.test(url.pathname) || /\/account\/?$/i.test(url.pathname))
        ), {
          waitUntil: 'domcontentloaded',
          timeout: config.navigationTimeoutMs,
        }),
        page.getByRole('button', { name: 'Login', exact: true }).click(),
      ]);
      finalDetail = '';
      break;
    } catch {
      const visibleAlerts = await page.locator('[role="alert"], .ant-message, .ant-notification').allTextContents().catch(() => []);
      finalDetail = visibleAlerts.map((value) => value.trim()).filter(Boolean).join(' | ');
      if (attempt < attempts) await sleep(config.loginRetryDelayMs || 5000);
    }
  }

  const loggedInPath = new URL(page.url()).pathname;
  if (/\/account\/login\/?$/i.test(loggedInPath)
    || !(/\/member\/dashboard\/?$/i.test(loggedInPath) || /\/account\/?$/i.test(loggedInPath))) {
    throw new Error(`Login did not reach the member account after ${attempts} attempt(s)${finalDetail ? `: ${finalDetail}` : ''}.`);
  }

  const dashboardText = await page.locator('body').innerText();
  if (!dashboardText.includes(config.expectedMemberTier)) {
    throw new Error(`Login succeeded, but the expected ${config.expectedMemberTier} member tier was not found.`);
  }
}

async function discoverModels(page, config) {
  const menuResponse = await page.goto(config.baseUrl, {
    waitUntil: 'domcontentloaded',
    timeout: config.navigationTimeoutMs,
  });
  await verifySupplierPage(page, menuResponse, config);

  // The navigation menu is hydrated after DOMContentLoaded. Reading it
  // immediately can intermittently return an empty shell, especially just
  // after login, and incorrectly report that the Crazy Parts layout changed.
  await page.waitForFunction(() => [...document.querySelectorAll('div.hidden')].some((element) => {
    const navs = [...element.children].filter((child) => child.tagName === 'NAV');
    return navs.length >= 4
      && /apple/i.test(`${navs[0].getAttribute('aria-label') || ''} ${navs[0].innerText || ''}`)
      && /samsung/i.test(`${navs[1].getAttribute('aria-label') || ''} ${navs[1].innerText || ''}`);
  }), undefined, {
    timeout: config.navigationTimeoutMs,
  }).catch(() => {
    throw new Error('The Crazy Parts model navigation did not finish loading. Run the update again after checking the site connection or verification page.');
  });

  const result = await page.locator('div.hidden').evaluateAll((elements) => {
    const host = elements.find((element) => {
      const navs = [...element.children].filter((child) => child.tagName === 'NAV');
      return navs.length >= 4
        && /apple/i.test(`${navs[0].getAttribute('aria-label') || ''} ${navs[0].innerText || ''}`)
        && /samsung/i.test(`${navs[1].getAttribute('aria-label') || ''} ${navs[1].innerText || ''}`);
    });

    if (!host) return null;

    const navBrands = ['Apple', 'Samsung', 'Google', 'Other Models'];
    const navs = [...host.children].slice(0, 4);
    const nestedResults = navs.flatMap((nav, navIndex) => {
      const brand = nav.getAttribute('aria-label') || navBrands[navIndex];
      if (navIndex === 3) {
        const root = nav.querySelector(':scope > div');
        return [...(root?.children || [])]
          .filter((group) => group.tagName === 'DIV')
          .flatMap((group) => {
            const familyMarker = group.querySelector(':scope > span, :scope > a');
            const family = (familyMarker?.textContent || '').trim();
            if (!family) return [];
            return [...group.querySelectorAll('a')]
              .filter((anchor) => anchor !== familyMarker)
              .filter((anchor) => {
                const href = anchor.getAttribute('href') || '';
                return href.startsWith('/products/') || href.startsWith('/collection/');
              })
              .map((anchor) => ({
                brand,
                family,
                name: (anchor.textContent || '').trim(),
                href: anchor.getAttribute('href').split('?')[0],
              }));
          });
      }

      const familyAnchors = [...nav.querySelectorAll(':scope > div > div > a')].filter((anchor) => {
        const href = anchor.getAttribute('href') || '';
        return href.startsWith('/products/') || href.startsWith('/collection/');
      });

      return familyAnchors.flatMap((familyAnchor) => {
        const familyContainer = familyAnchor.parentElement;
        const modelAnchors = [...(familyContainer?.children || [])]
          .filter((child) => child.tagName === 'DIV')
          .map((child) => child.querySelector(':scope > a'))
          .filter(Boolean)
          .filter((anchor) => {
            const href = anchor.getAttribute('href') || '';
            return href.startsWith('/products/') || href.startsWith('/collection/');
          });

        const family = (familyAnchor.textContent || brand).trim();
        return modelAnchors.map((anchor) => ({
          brand,
          family,
          name: (anchor.textContent || '').trim(),
          href: anchor.getAttribute('href').split('?')[0],
        }));
      });
    });

    if (nestedResults.length) return nestedResults;

    // Crazy Parts also serves a flattened menu where every section heading
    // and model is a direct child of the nav. Keep the nested parser above for
    // the earlier layout and reconstruct the supported sections here.
    const flattenedResults = [];
    const addModel = (brand, family, anchor) => {
      const href = anchor.getAttribute('href') || '';
      if (!family || !(href.startsWith('/products/') || href.startsWith('/collection/'))) return;
      flattenedResults.push({
        brand,
        family,
        name: (anchor.textContent || '').trim(),
        href: href.split('?')[0],
      });
    };

    const appleNav = navs.find((nav) => /apple/i.test(nav.getAttribute('aria-label') || ''));
    const appleFamilyNames = new Map([
      ['ipad pro', 'iPad Pro'],
      ['ipad air', 'iPad Air'],
      ['ipad mini', 'iPad Mini'],
      ['ipad', ''],
      ['watch', ''],
      ['airpods', ''],
      ['imac', 'iMac'],
      ['macbook pro', 'Macbook Pro'],
      ['macbook air', 'Macbook Air'],
      ['macbook', 'Macbook'],
    ]);
    let appleFamily = '';
    for (const anchor of appleNav?.querySelectorAll(':scope > a') || []) {
      const name = (anchor.textContent || '').trim();
      const family = appleFamilyNames.get(name.toLowerCase());
      if (appleFamilyNames.has(name.toLowerCase())) {
        appleFamily = family;
        continue;
      }
      if (appleFamily === 'Macbook' && /^(?:AMP|BQ7|REFURB|PULL|Service Pack) Screen$|^(?:Battery|Camera|Housing|Charging Port)$/i.test(name)) {
        appleFamily = '';
        continue;
      }
      addModel('Apple', appleFamily, anchor);
    }

    const samsungNav = navs.find((nav) => /samsung/i.test(nav.getAttribute('aria-label') || ''));
    let samsungFamily = '';
    for (const anchor of samsungNav?.querySelectorAll(':scope > a') || []) {
      const name = (anchor.textContent || '').trim();
      if (/series$/i.test(name) || /^tab other$/i.test(name)) {
        samsungFamily = name;
        continue;
      }
      addModel('Samsung', samsungFamily, anchor);
    }

    const googleNav = navs.find((nav) => /^google$/i.test((nav.getAttribute('aria-label') || '').trim()));
    for (const anchor of googleNav?.querySelectorAll(':scope > a') || []) {
      const name = (anchor.textContent || '').trim();
      if (/^pixel$/i.test(name)) continue;
      if (/^pixel\b/i.test(name)) addModel('Google', 'Pixel', anchor);
    }

    const otherNav = navs.find((nav) => /other models/i.test(nav.getAttribute('aria-label') || ''));
    let otherFamily = '';
    for (const anchor of otherNav?.querySelectorAll(':scope > a') || []) {
      const name = (anchor.textContent || '').trim();
      if (/^all nintendo$/i.test(name)) {
        otherFamily = '';
        continue;
      }
      // Gaming links now sit between All Nintendo and the OPPO models.
      // Start the phone family at an actual OPPO model, not that gaming menu.
      if (!otherFamily && /^(?:Oppo\b|Reno\b|Find\b|R\d+\b|A\d+\b)/i.test(name)) otherFamily = 'Oppo';
      const familyHeading = ['Oppo', 'Huawei', 'Xiaomi', 'Redmi', 'Motorola', 'Nokia', 'Oneplus', 'Realme', 'Vivo', 'Sony']
        .find((family) => family.toLowerCase() === name.toLowerCase());
      if (familyHeading) {
        otherFamily = familyHeading;
        continue;
      }
      if (otherFamily === 'Oppo' && /^(?:pura\b|p\d)/i.test(name)) otherFamily = 'Huawei';
      if (/^xiaomi$/i.test(name)) {
        otherFamily = 'Xiaomi';
        continue;
      }
      if (/^redmi\b/i.test(name) && otherFamily === 'Xiaomi') otherFamily = 'Redmi';
      if (/^razr\b/i.test(name) && otherFamily === 'Redmi') otherFamily = 'Motorola';
      if (/^nokia\b/i.test(name)) otherFamily = 'Nokia';
      if (/^oneplus\b/i.test(name)) otherFamily = 'Oneplus';
      if (/^realme series$/i.test(name)) {
        otherFamily = 'Realme';
        continue;
      }
      if (/^vivo\b/i.test(name) && otherFamily === 'Realme') otherFamily = 'Vivo';
      if (/^xperia series$/i.test(name)) {
        otherFamily = 'Sony';
        continue;
      }
      if (/^honor\b/i.test(name) && otherFamily === 'Sony') otherFamily = '';
      addModel('Other Models', otherFamily, anchor);
    }

    return flattenedResults;
  });

  if (!result?.length) {
    throw new Error('The model navigation menu could not be found. The Crazy Parts page layout may have changed.');
  }

  const unique = new Map();
  for (const item of result) {
    const name = cleanMenuText(item.name);
    if (!name || /Coming Soon/i.test(item.name)) continue;
    if (!unique.has(item.href)) {
      unique.set(item.href, { ...item, family: cleanMenuText(item.family), name });
    }
  }
  return [...unique.values()];
}

async function extractProductCards(page, config) {
  const tier = config.expectedMemberTier;
  return page.locator('a[href^="/products/detail/"], a[href^="/product/"]').evaluateAll(readProductCards, tier);
}

// Runs inside the page. Out-of-stock cards have no Add To Cart button.
export function readProductCards(anchors, expectedTier) {
    const uniqueAnchors = new Map();
    for (const anchor of anchors) {
      const href = anchor.getAttribute('href')?.split('&')[0];
      if (href && !uniqueAnchors.has(href)) uniqueAnchors.set(href, anchor);
    }

    const products = [];
    for (const [href, anchor] of uniqueAnchors.entries()) {
      let node = anchor;
      let card = null;
      while (node && node !== document.body) {
        const uniqueDetailLinks = new Set(
          [...node.querySelectorAll('a[href^="/products/detail/"], a[href^="/product/"]')]
            .map((link) => link.getAttribute('href')?.split('&')[0])
            .filter(Boolean),
        );
        const cardText = node.innerText || '';
        const hasMemberTier = cardText.split(/\r?\n/).some((line) => line.trim().toLowerCase() === String(expectedTier).toLowerCase());
        const hasStock = /(?:SYD|MEL)\s*:/i.test(cardText);
        if (hasMemberTier && hasStock && /\$\s*[\d,]+/.test(cardText) && uniqueDetailLinks.size === 1) {
          card = node;
          break;
        }
        node = node.parentElement;
      }
      if (!card) continue;

      const matchingLinks = [...card.querySelectorAll(`a[href^="${href.split('?')[0]}"]`)];
      const title = matchingLinks
        .map((link) => (link.innerText || link.querySelector('img')?.alt || '').trim())
        .sort((a, b) => b.length - a.length)[0];
      const lines = (card.innerText || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const tierIndex = lines.findIndex((line) => line.toLowerCase() === String(expectedTier).toLowerCase());
      const priceText = tierIndex >= 0 ? lines.slice(tierIndex + 1, tierIndex + 7).join(' ') : '';
      const splitPrice = priceText.match(/\$\s*([\d,]+)\.\s*(\d{2})\b/);
      const wholePrice = priceText.match(/\$\s*([\d,]+)\s*(?:\+\s*GST|GST)/i);
      const memberPriceLine = splitPrice
        ? `$${splitPrice[1]}.${splitPrice[2]}`
        : (wholePrice ? `$${wholePrice[1]}` : null);
      const syd = lines.find((line) => /^SYD:/i.test(line)) || '';
      const mel = lines.find((line) => /^MEL:/i.test(line)) || '';
      const retailMatch = (card.innerText || '').replace(/\s+/g, ' ')
        .match(/(?:RRP|Retail Price(?:\s*\(Ex\.\s*Tax\))?|Was)\s*:\s*\$\s*([\d,]+(?:\.\d+)?)/i);
      const retailPrice = retailMatch ? Number(retailMatch[1].replace(/,/g, '')) : null;
      const memberAmount = memberPriceLine ? Number(memberPriceLine.replace(/[$,]/g, '')) : null;
      const memberPriceVerified = retailPrice > 0 && memberAmount > 0 && memberAmount <= retailPrice * 0.95;

      if (title && memberPriceLine) {
        products.push({ title, href, memberPriceLine, priceText, syd, mel, retailPrice, memberPriceVerified });
      }
    }
    return products;
}

async function waitForMemberPrices(page, config, family) {
  const timeout = Math.max(1000, Number(config.memberPriceWaitMs || 4000));
  const deadline = Date.now() + timeout;
  let previous = '';
  let stableSamples = 0;
  do {
    // Out-of-stock cards that show no price at all (e.g. a sold-out case) never
    // render a member price, so they are not waited for.
    const linkCount = await page.locator('a[href^="/products/detail/"], a[href^="/product/"]').evaluateAll((anchors) => {
      const priced = new Set();
      for (const anchor of anchors) {
        const href = (anchor.getAttribute('href') || '').split('&')[0];
        if (!href || priced.has(href)) continue;
        let node = anchor;
        let cardText = null;
        while (node && node !== document.body) {
          const links = new Set([...node.querySelectorAll('a[href^="/products/detail/"], a[href^="/product/"]')]
            .map((link) => (link.getAttribute('href') || '').split('&')[0]));
          if (links.size > 1) break;
          if (/(?:SYD|MEL)\s*:/i.test(node.innerText || '')) { cardText = node.innerText || ''; break; }
          node = node.parentElement;
        }
        const soldOutWithoutPrice = cardText !== null
          && !/\$\s*[\d,]+/.test(cardText)
          && !/(?:SYD|MEL)\s*:\s*(?:In|Low) Stock/i.test(cardText);
        if (!soldOutWithoutPrice) priced.add(href);
      }
      return priced.size;
    });
    const cards = await extractProductCards(page, config);
    const active = cards.filter((card) => isAvailableStock(`${card.syd} ${card.mel}`) && classifyProduct(card.title, family, card.href));
    const ready = linkCount && cards.length >= linkCount && active.every((card) => card.retailPrice === null || card.memberPriceVerified);
    const signature = JSON.stringify(cards.map((card) => [card.href, card.memberPriceLine, card.syd, card.mel]));
    stableSamples = ready && signature === previous ? stableSamples + 1 : 0;
    previous = signature;
    if (ready && stableSamples >= 3) return true;
    const text = await page.locator('body').innerText();
    if (/Login to see price/i.test(text) || (!linkCount && /\b0\s+items\b|no products found/i.test(text))) return false;
    await sleep(400);
  } while (Date.now() < deadline);
  return false;
}

// The tier price key in the page data is confirmed once per run against the
// member price the logged-in page displays.
let memberTierConfirmed = false;

function confirmMemberTierKey(config, model, products, cardsByHref) {
  let matched = 0;
  for (const product of products) {
    const card = cardsByHref.get(product.href);
    if (product.promotional || product.memberPrice == null || !card?.memberPriceVerified) continue;
    const shown = parseMoney(card.memberPriceLine);
    if (Math.abs(shown - product.memberPrice) > 0.005) {
      const error = new Error(`The ${config.expectedMemberTier} price shown for ${product.title} ($${shown}) does not match page data tier ${config.memberTierPriceKey} ($${product.memberPrice}). Update memberTierPriceKey before running again.`);
      error.code = 'CRAZYPARTS_TIER_MISMATCH';
      throw error;
    }
    matched += 1;
  }
  if (!matched) {
    // A page with only promotional parts has nothing to compare. Every part
    // still carries the account's own sold price from the store API (checked
    // per part), so the page is priced and a later page confirms the tier.
    if (products.length && products.every((product) => product.soldPrice != null)) {
      console.log(`${model.name}: no regular-price part to confirm the tier; using the account's sold prices.`);
      return;
    }
    const error = new Error(`Could not confirm the ${config.expectedMemberTier} tier price on ${model.name}.`);
    error.code = 'CRAZYPARTS_PRICES_UNAVAILABLE';
    throw error;
  }
  memberTierConfirmed = true;
  console.log(`Confirmed ${config.expectedMemberTier} prices use page data tier ${config.memberTierPriceKey} (${matched} product(s) checked).`);
}

async function readPageData(page) {
  return page.evaluate(() => {
    const flight = (self.__next_f || []).map((entry) => (typeof entry?.[1] === 'string' ? entry[1] : '')).join('');
    const hrefByVariant = {};
    for (const anchor of document.querySelectorAll('a[href^="/product/"]')) {
      const href = anchor.getAttribute('href') || '';
      const variantId = href.match(/[?&]variant_id=(\d+)/)?.[1];
      if (variantId && !hrefByVariant[variantId]) hrefByVariant[variantId] = href.split('&')[0];
    }
    return { flight, hrefByVariant };
  });
}

async function readApiCollection(response) {
  if (!response || !response.ok()) return null;
  const body = await response.json().catch(() => null);
  const data = body?.data;
  if (!data || !Array.isArray(data.data)) return null;
  return { items: data.data, total: Number(data.total ?? data.data.length), perPage: Number(data.per_page) || null };
}

async function scrapeModel(page, model, config) {
  const productMap = new Map();
  let pageNumber = 1;
  let totalPages = 1;
  let heading = model.name;

  do {
    const url = new URL(model.href, config.baseUrl);
    url.searchParams.set('page', String(pageNumber));
    // Logged-in pages load their product list from the store API. The list
    // embedded in the page can be stale and miss products (for example extra
    // screen grades), so the API list is the one that is priced.
    const apiResponse = page.waitForResponse((candidate) => {
      if (!/\/store\/v2\/collection\/[^/]+\/products\?/.test(candidate.url())) return false;
      return (new URL(candidate.url()).searchParams.get('page') || '1') === String(pageNumber);
    }, { timeout: config.navigationTimeoutMs }).catch(() => null);
    const response = await page.goto(url.toString(), {
      waitUntil: 'domcontentloaded',
      timeout: config.navigationTimeoutMs,
    });
    await verifySupplierPage(page, response, config);

    if (page.url().includes('/account/login')) {
      const error = new Error('The Crazy Parts session expired during the run.');
      error.code = 'CRAZYPARTS_SESSION_EXPIRED';
      throw error;
    }

    const collection = await readApiCollection(await apiResponse);
    if (!collection) {
      const error = new Error(`The logged-in product list for ${model.name}, page ${pageNumber} did not load. The Crazy Parts page may have changed.`);
      error.code = 'CRAZYPARTS_PRICES_UNAVAILABLE';
      throw error;
    }
    // Prices come from page data, but the run still requires a live member
    // session. Product links render with it, so they are read afterwards.
    if (collection.items.length) {
      await page.waitForFunction((label) => (
        document.querySelector('a[href^="/product/"][href*="variant_id="]')
        && (document.body?.innerText || '').split(/\r?\n/).some((line) => line.trim().toLowerCase() === label.toLowerCase())
      ), String(config.expectedMemberTier), { timeout: Math.max(1000, Number(config.memberPriceWaitMs || 4000)) }).catch(() => {});
    }
    const loggedInData = await readPageData(page);
    if (process.env.CRAZYPARTS_DUMP_PAGE_DATA) {
      await fs.writeFile(`${process.env.CRAZYPARTS_DUMP_PAGE_DATA}-${pageNumber}.json`, JSON.stringify(collection, null, 2));
    }
    const products = productsFromCollection(collection, config.memberTierPriceKey, loggedInData.hrefByVariant);
    const bodyText = await page.locator('body').innerText();
    const documentTitle = await page.title();
    if (/Error 1015|rate.?limit|you are being rate limited/i.test(`${documentTitle}\n${bodyText}`)) {
      const error = new Error('Crazy Parts rate limit (Error 1015)');
      error.code = 'CRAZYPARTS_RATE_LIMIT';
      throw error;
    }
    if (products.length && /Login to see price/i.test(bodyText)) {
      const error = new Error('Member pricing is no longer available in the current session.');
      error.code = 'CRAZYPARTS_SESSION_EXPIRED';
      throw error;
    }

    heading = cleanMenuText(await page.locator('h1').first().innerText().catch(() => ''));
    assertSupplierPage({ title: documentTitle, heading, text: bodyText, url: page.url() });
    if (pageNumber === 1) {
      const perPage = collection.perPage || config.pageSize;
      totalPages = Math.max(1, Math.ceil((collection.total || 0) / perPage));
      if (process.env.CRAZYPARTS_DEBUG_PAGINATION === '1') {
        console.log(`${model.name}: supplier count ${collection.total ?? 'unknown'}, calculated pages ${totalPages}.`);
      }
    }
    const linkCount = await page.locator('a[href^="/products/detail/"], a[href^="/product/"]').count();
    assertProductResult({
      heading,
      text: collection.total === 0 ? `${bodyText}\n0 items` : bodyText,
      linkCount,
      cardCount: products.length,
    });
    // Displayed prices are only needed to confirm the tier once per run and
    // for promotional products, whose discounted price is not in the data.
    const cardsByHref = new Map();
    if (products.length && !memberTierConfirmed) {
      const ready = await waitForMemberPrices(page, config, model.family);
      for (const card of ready ? await extractProductCards(page, config) : []) cardsByHref.set(card.href, card);
    }
    if (products.length && !memberTierConfirmed) confirmMemberTierKey(config, model, products, cardsByHref);

    if (process.env.CRAZYPARTS_DEBUG_PAGINATION === '1') {
      console.log(`${model.name}: page ${pageNumber} yielded ${products.length} product(s) from page data.`);
    }
    for (const product of products) {
      if (process.env.CRAZYPARTS_DEBUG_PRICES === '1') {
        console.log(`Price debug: ${product.title} | tier ${config.memberTierPriceKey} | ${product.memberPrice}${product.promotional ? ' | promotional' : ''}`);
      }
      const category = classifyProduct(product.title, model.family, product.href);
      const solderBadge = undefined; // iPad ports now use the owner's flat $179 labour rule.
      const available = isAvailableStock(`${product.syd} | ${product.mel}`);
      const card = cardsByHref.get(product.href);
      // The store API's sold price is the price this account pays, including
      // promotions. Promotional prices come from it; others must agree with it.
      const price = product.promotional
        ? (product.soldPrice ?? (card?.memberPriceVerified ? parseMoney(card.memberPriceLine) : null))
        : product.memberPrice;
      if (!product.promotional && price != null && product.soldPrice != null && Math.abs(product.soldPrice - price) > 0.005) {
        const error = new Error(`${product.title}: account price $${product.soldPrice} does not match tier ${config.memberTierPriceKey} price $${price}. Update memberTierPriceKey before running again.`);
        error.code = 'CRAZYPARTS_TIER_MISMATCH';
        throw error;
      }
      if (price == null) {
        if (!available || !category) continue;
        const error = new Error(product.promotional
          ? `The promotional ${config.expectedMemberTier} price for ${product.title} has not finished loading.`
          : `${product.title} has no tier ${config.memberTierPriceKey} price in the Crazy Parts page data.`);
        error.code = 'CRAZYPARTS_PRICES_UNAVAILABLE';
        throw error;
      }
      productMap.set(product.href, {
        category,
        name: product.title,
        price,
        sydStock: product.syd.replace(/^SYD:/i, '').trim(),
        melStock: product.mel.replace(/^MEL:/i, '').trim(),
        available,
        memberPriceVerified: true,
        retailPrice: product.retailPrice,
        imageUrl: product.imageUrl,
        solderBadge,
        url: new URL(product.href, config.baseUrl).toString(),
      });
    }

    pageNumber += 1;
    if (pageNumber <= totalPages) await sleep(config.pageDelayMs);
  } while (pageNumber <= totalPages);

  return { ...model, heading, validated: true, products: [...productMap.values()] };
}

async function scrapeModelWithNetworkRetries(page, model, config, recoverSession) {
  const attempts = Math.max(1, config.modelRetryAttempts || 1);
  const sessionAttempts = Math.max(1, config.sessionRecoveryAttempts || 1);
  let sessionRecoveries = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await scrapeModel(page, model, config);
    } catch (error) {
      if (error.code === 'CRAZYPARTS_SESSION_EXPIRED' && sessionRecoveries < sessionAttempts) {
        sessionRecoveries += 1;
        const waitMs = Math.max(1000, Number(config.sessionRecoveryDelayMs || 5000)) * sessionRecoveries;
        console.warn(
          `${model.name}: member session expired; signing in again before retry ${sessionRecoveries}/${sessionAttempts}.`,
        );
        await sleep(waitMs);
        await recoverSession(page);
        attempt -= 1;
        continue;
      }
      const transient = error.code === 'CRAZYPARTS_PRICES_UNAVAILABLE'
        || /ERR_NETWORK|ERR_CONNECTION|ERR_INTERNET_DISCONNECTED|Timeout/i.test(error.message || '');
      if (!transient || attempt === attempts) throw error;
      const waitMs = Math.max(1000, config.modelRetryDelayMs || 5000) * attempt;
      console.warn(
        `${model.name}: page data not ready (${error.message}); waiting ${Math.round(waitMs / 1000)} seconds before retry ${attempt + 1}/${attempts}.`,
      );
      await sleep(waitMs);
    }
  }
  throw new Error(`Could not read ${model.name} after ${attempts} attempts.`);
}

function summariseModels(models, capturedAt) {
  const repairRows = [];
  const sourceRows = [];
  const exceptions = [];
  for (const model of models) {
    if (!isEligibleRepairModel({ ...model, name: model.heading || model.name })) continue;
    const relevant = model.products.filter((product) => (
      product.category && productMatchesModel(product.name, model.heading || model.name, model)
    ));
    for (const product of relevant) {
      sourceRows.push({
        brand: model.brand,
        family: model.family,
        model: model.heading || model.name,
        modelUrl: model.href,
        repairType: categoryLabel(product.category),
        ...product,
        capturedAt,
      });
    }

    const categoryOrder = [
      'screen_aftermarket', 'screen_premium_aftermarket', 'screen_original', 'screen',
      'speaker', 'battery', 'charging_port', 'back_cover', 'fan', 'camera',
    ];
    const categories = [...new Set(relevant.map((product) => product.category))].sort((left, right) => {
      const leftIndex = categoryOrder.indexOf(left);
      const rightIndex = categoryOrder.indexOf(right);
      if (leftIndex === -1 && rightIndex === -1) return categoryLabel(left).localeCompare(categoryLabel(right));
      if (leftIndex === -1) return 1;
      if (rightIndex === -1) return -1;
      return leftIndex - rightIndex;
    });
    for (const category of categories) {
      const matching = relevant.filter((product) => product.category === category);
      let active = matching.filter((product) => product.available).sort((a, b) => a.price - b.price);
      if (!matching.length) continue;
      let repairType = categoryLabel(category);
      // Pixel screens: PULL-A and Service Pack are both genuine. Use PULL-A
      // when it is in stock, otherwise Service Pack ("Screen Replacement").
      // With neither, REFURB or FULL ORIGINAL screens are priced as
      // "Screen Repair". Aftermarket screens are never used.
      if (/^pixel:(?:Outer )?Screen Replacement$/.test(category)) {
        const pullA = active.filter((product) => /\bpull-?a\b/i.test(`${product.name} ${product.url}`));
        const servicePack = active.filter((product) => /service[- ]pack/i.test(`${product.name} ${product.url}`));
        const fallback = active.filter((product) => /\brefurb|full[- ]original/i.test(`${product.name} ${product.url}`));
        let chosen = pullA.length ? pullA : servicePack;
        if (!chosen.length && fallback.length) {
          chosen = fallback;
          repairType = repairType.replace('Screen Replacement', 'Screen Repair');
        }
        if (!chosen.length) {
          exceptions.push({
            brand: model.brand,
            model: model.heading || model.name,
            repairType,
            issue: 'No PULL-A, Service Pack, REFURB or FULL ORIGINAL screen in stock',
            details: `${active.length} other in-stock screen(s) ignored`,
            url: new URL(model.href, 'https://www.crazyparts.com.au').toString(),
          });
          continue;
        }
        active = chosen;
      }
      if (!active.length) {
        exceptions.push({
          brand: model.brand,
          model: model.heading || model.name,
          repairType: categoryLabel(category),
          issue: 'All matching parts are out of stock',
          details: `${matching.length} matching product(s) found`,
          url: new URL(model.href, 'https://www.crazyparts.com.au').toString(),
        });
        continue;
      }

      const minimum = active[0];
      const maximum = active[active.length - 1];
      const lowStockOnly = active.every((product) => /low stock/i.test(`${product.sydStock} ${product.melStock}`)
        && !/in stock/i.test(`${product.sydStock} ${product.melStock}`));
      repairRows.push({
        brand: model.brand,
        family: model.family,
        model: model.heading || model.name,
        repairType,
        minPartPrice: minimum.price,
        maxPartPrice: maximum.price,
        optionCount: active.length,
        stockSummary: lowStockOnly ? 'Low stock only' : 'Available',
        status: 'OK',
        minProduct: minimum.name,
        maxProduct: maximum.name,
        minUrl: minimum.url,
        maxUrl: maximum.url,
        capturedAt,
      });
    }
  }

  return { repairRows, sourceRows, exceptions };
}

async function loadPreviousSuccessfulRun(historyDir) {
  const files = (await fs.readdir(historyDir).catch(() => []))
    .filter((name) => name.endsWith('.json') && !name.endsWith('-failed.json'))
    .sort()
    .reverse();
  for (const fileName of files) {
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(historyDir, fileName), 'utf8'));
      const rows = [...(parsed.repairRows || []), ...(parsed.sourceRows || [])];
      const hasRateLimitPage = rows.some((row) => /Error 1015|rate.?limit/i.test(`${row.model || ''} ${row.name || ''}`));
      const representedModels = new Set((parsed.sourceRows || []).map((row) => `${row.brand}|${row.model}`)).size;
      const expectedModels = Number(parsed.modelsProcessed || 0);
      const hasReasonableCoverage = !expectedModels || representedModels >= Math.ceil(expectedModels * 0.8);
      if (Array.isArray(parsed.repairRows) && !hasRateLimitPage && hasReasonableCoverage) return parsed;
    } catch {
      // Ignore a damaged history entry and continue to an older successful run.
    }
  }
  return null;
}

async function loadLatestSavedRun(historyDir) {
  const files = (await fs.readdir(historyDir).catch(() => []))
    .filter((name) => name.endsWith('.json') && !name.endsWith('-failed.json'))
    .sort()
    .reverse();
  for (const fileName of files) {
    try {
      const filePath = path.join(historyDir, fileName);
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
      if (Array.isArray(parsed.sourceRows)) return { filePath, parsed };
    } catch {
      // Ignore a damaged history entry and continue.
    }
  }
  return null;
}

function modelsFromSourceRows(sourceRows) {
  const models = new Map();
  for (const row of sourceRows) {
    const key = `${row.brand}|${row.family}|${row.model}|${row.modelUrl}`;
    if (!models.has(key)) {
      models.set(key, {
        brand: row.brand,
        family: row.family,
        name: row.model,
        heading: row.model,
        href: row.modelUrl,
        products: [],
      });
    }
    models.get(key).products.push({
      category: row.category,
      name: row.name,
      price: row.price,
      sydStock: row.sydStock,
      melStock: row.melStock,
      available: row.available,
      memberPriceVerified: row.memberPriceVerified,
      retailPrice: row.retailPrice,
      url: row.url,
    });
  }
  return [...models.values()];
}

function applyPriceChangeChecks(summary, previousRun, config) {
  if (!previousRun?.repairRows?.length) return;
  const previousRows = new Map(previousRun.repairRows.map((row) => [
    `${row.brand}|${row.model}|${row.repairType}`,
    row,
  ]));

  for (const row of summary.repairRows) {
    const previous = previousRows.get(`${row.brand}|${row.model}|${row.repairType}`);
    if (!previous) continue;
    const minChange = previous.minPartPrice > 0
      ? Math.abs(row.minPartPrice - previous.minPartPrice) / previous.minPartPrice * 100
      : 0;
    const maxChange = previous.maxPartPrice > 0
      ? Math.abs(row.maxPartPrice - previous.maxPartPrice) / previous.maxPartPrice * 100
      : 0;
    const largestChange = Math.max(minChange, maxChange);
    if (largestChange > config.maxPriceChangePercent) {
      row.status = 'REVIEW';
      summary.exceptions.push({
        brand: row.brand,
        model: row.model,
        repairType: row.repairType,
        issue: 'Large price change',
        details: `Maximum part-price movement was ${largestChange.toFixed(1)}% versus the previous successful run`,
        url: row.minUrl,
      });
    }
  }
}

function columnName(number) {
  let value = number;
  let result = '';
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function setWidths(sheet, lastRow, widths) {
  widths.forEach((width, index) => {
    const column = columnName(index + 1);
    sheet.getRange(`${column}1:${column}${lastRow}`).format.columnWidth = width;
  });
}

function safeWorkbookValue(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

function safeWorkbookRows(rows) {
  return rows.map((row) => row.map(safeWorkbookValue));
}

async function buildWorkbook(data, config, workbookPath, previewDir) {
  const capturedDisplay = data.capturedAt.replace('T', ' ').replace('+10:00', ' Brisbane');
  const workbook = Workbook.create();
  const prices = workbook.worksheets.add('Repair Prices');
  const source = workbook.worksheets.add('Source Products');
  const exceptions = workbook.worksheets.add('Exceptions');
  const settings = workbook.worksheets.add('Settings');

  for (const sheet of [prices, source, exceptions, settings]) sheet.showGridLines = false;

  settings.getRange('A1:B12').values = safeWorkbookRows([
    ['Setting', 'Value'],
    ['GST rate', config.gstRate],
    ['Phone labour charge', config.labourCharge],
    ['Samsung tablet labour charge', config.tabletLabourCharge],
    ['iMac labour charge', config.imacLabourCharge],
    ['MacBook screen labour charge', config.macbookScreenLabourCharge],
    ['MacBook other labour charge', config.macbookOtherLabourCharge],
    ['Round up increment', config.roundingIncrement],
    ['Member tier', config.expectedMemberTier],
    ['Captured at', capturedDisplay],
    ['Scope', data.scope],
    ['Source', config.baseUrl],
  ]);
  settings.getRange('A1:B1').format = { fill: '#123B5D', font: { bold: true, color: '#FFFFFF' } };
  settings.getRange('B2').format.numberFormat = '0%';
  settings.getRange('B3:B8').format.numberFormat = '"$"#,##0.00';
  setWidths(settings, 12, [30, 72]);
  settings.freezePanes.freezeRows(1);
  const settingsTable = settings.tables.add('A1:B12', true, 'SettingsTable');
  settingsTable.style = 'TableStyleMedium2';

  const priceHeaders = [
    'Brand', 'Family', 'Model', 'Repair Type', 'Min Part ex GST', 'Max Part ex GST',
    'Min Repair Price', 'Max Repair Price', 'Options', 'Stock', 'Status', 'Updated',
  ];
  prices.getRange('A1:L1').merge();
  prices.getRange('A1').values = [['TECHM8 Crazy Parts Repair Price List']];
  prices.getRange('A1:L1').format = {
    fill: '#123B5D',
    font: { bold: true, color: '#FFFFFF', size: 18 },
    rowHeight: 30,
  };
  prices.getRange('A2:L2').merge();
  prices.getRange('A2').values = [[`Formula: round up to nearest $${config.roundingIncrement} after part price + GST, then add the configured labour: $${config.labourCharge} phone, $${config.tabletLabourCharge} Samsung tablet, $${config.imacLabourCharge} iMac, $${config.macbookScreenLabourCharge} MacBook screen, or $${config.macbookOtherLabourCharge} other MacBook repairs; Google Pixel screens $150 and other Pixel parts $130.`]];
  prices.getRange('A2:L2').format = { fill: '#EAF2F8', font: { color: '#234E6F' }, wrapText: true, rowHeight: 34 };
  prices.getRange('A4:L4').merge();
  prices.getRange('A4').values = [[
    `Updated: ${capturedDisplay}   |   Models processed: ${data.modelsProcessed}   |   Repair prices: ${data.repairRows.length}   |   Exceptions: ${data.exceptions.length}`,
  ]];
  prices.getRange('A4:L4').format = { fill: '#DCEAF4', font: { bold: true, color: '#123B5D' } };
  prices.getRange('A6:L6').values = [priceHeaders];

  const priceStartRow = 7;
  if (data.repairRows.length) {
    const values = safeWorkbookRows(data.repairRows.map((row) => [
      row.brand, row.family, row.model, row.repairType, row.minPartPrice, row.maxPartPrice,
      null, null, row.optionCount, row.stockSummary, row.status,
      capturedDisplay,
    ]));
    const priceEndRow = priceStartRow + values.length - 1;
    prices.getRange(`A${priceStartRow}:L${priceEndRow}`).values = values;
    const standardLabourFormula = `IF($B${priceStartRow}="iMac",'Settings'!$B$5,IF(OR($B${priceStartRow}="Macbook Pro",$B${priceStartRow}="Macbook Air",$B${priceStartRow}="Macbook"),IF(ISNUMBER(SEARCH("Screen",$D${priceStartRow})),'Settings'!$B$6,'Settings'!$B$7),IF(OR($B${priceStartRow}="Tab A Series",$B${priceStartRow}="Tab S Series"),'Settings'!$B$4,'Settings'!$B$3)))`;
    const ipadLabourFormula = `IF(LEFT($B${priceStartRow},5)="iPad ",IF(OR($D${priceStartRow}="Screen",$D${priceStartRow}="Battery"),150,IF($D${priceStartRow}="Charging Port",179,120)),${standardLabourFormula})`;
    const labourFormula = `IF($B${priceStartRow}="Pixel",IF(ISNUMBER(SEARCH("Screen Re",$D${priceStartRow})),150,130),${ipadLabourFormula})`;
    prices.getRange(`G${priceStartRow}`).formulas = [[`=ROUNDUP((E${priceStartRow}*(1+'Settings'!$B$2)+${labourFormula})/'Settings'!$B$8,0)*'Settings'!$B$8`]];
    prices.getRange(`G${priceStartRow}:G${priceEndRow}`).fillDown();
    prices.getRange(`H${priceStartRow}`).formulas = [[`=ROUNDUP((F${priceStartRow}*(1+'Settings'!$B$2)+${labourFormula})/'Settings'!$B$8,0)*'Settings'!$B$8`]];
    prices.getRange(`H${priceStartRow}:H${priceEndRow}`).fillDown();
    prices.getRange(`E${priceStartRow}:F${priceEndRow}`).format.numberFormat = '"$"#,##0.00';
    prices.getRange(`G${priceStartRow}:H${priceEndRow}`).format.numberFormat = '"$"#,##0';
    prices.getRange(`I${priceStartRow}:I${priceEndRow}`).format.numberFormat = '#,##0';
    prices.getRange(`A6:L${priceEndRow}`).format.wrapText = true;
    prices.freezePanes.freezeRows(6);
    prices.freezePanes.freezeColumns(4);
    const priceTable = prices.tables.add(`A6:L${priceEndRow}`, true, 'RepairPricesTable');
    priceTable.style = 'TableStyleMedium2';
    prices.getRange(`J${priceStartRow}:K${priceEndRow}`).conditionalFormats.add('containsText', {
      text: 'Low',
      format: { fill: '#FFF2CC', font: { color: '#7A5200' } },
    });
    prices.getRange(`K${priceStartRow}:K${priceEndRow}`).conditionalFormats.add('containsText', {
      text: 'REVIEW',
      format: { fill: '#FCE8E6', font: { bold: true, color: '#B3261E' } },
    });
    setWidths(prices, priceEndRow, [13, 18, 29, 18, 16, 16, 17, 17, 11, 18, 12, 27]);
  } else {
    prices.getRange('A7:L7').merge();
    prices.getRange('A7').values = [['No eligible repair prices were produced. Check the Exceptions sheet.']];
    setWidths(prices, 7, [13, 18, 29, 18, 16, 16, 17, 17, 11, 18, 12, 27]);
  }

  const sourceHeaders = ['Brand', 'Family', 'Model', 'Repair Type', 'Product', 'Member Price ex GST', 'Sydney Stock', 'Melbourne Stock', 'Eligible', 'Product URL', 'Captured'];
  source.getRange('A1:K1').values = [sourceHeaders];
  const sourceRows = data.sourceRows.length ? safeWorkbookRows(data.sourceRows.map((row) => [
    row.brand, row.family, row.model, row.repairType, row.name, row.price,
    row.sydStock, row.melStock, row.available ? 'Yes' : 'No', row.url, capturedDisplay,
  ])) : [['', '', '', '', 'No matching source products', null, '', '', '', config.baseUrl, capturedDisplay]];
  source.getRange(`A2:K${sourceRows.length + 1}`).values = sourceRows;
  source.getRange(`F2:F${sourceRows.length + 1}`).format.numberFormat = '"$"#,##0.00';
  source.getRange(`A1:K${sourceRows.length + 1}`).format.wrapText = true;
  const sourceTable = source.tables.add(`A1:K${sourceRows.length + 1}`, true, 'SourceProductsTable');
  sourceTable.style = 'TableStyleMedium2';
  source.freezePanes.freezeRows(1);
  setWidths(source, sourceRows.length + 1, [13, 18, 29, 18, 55, 19, 16, 18, 12, 42, 23]);

  const exceptionHeaders = ['Brand', 'Model', 'Repair Type', 'Issue', 'Details', 'Model URL'];
  exceptions.getRange('A1:F1').values = [exceptionHeaders];
  const exceptionRows = data.exceptions.length ? safeWorkbookRows(data.exceptions.map((row) => [
    row.brand || '', row.model || '', row.repairType || '', row.issue, row.details || '', row.url || '',
  ])) : [['', '', '', 'No exceptions', '', '']];
  exceptions.getRange(`A2:F${exceptionRows.length + 1}`).values = exceptionRows;
  exceptions.getRange(`A1:F${exceptionRows.length + 1}`).format.wrapText = true;
  const exceptionTable = exceptions.tables.add(`A1:F${exceptionRows.length + 1}`, true, 'ExceptionsTable');
  exceptionTable.style = 'TableStyleMedium3';
  exceptions.freezePanes.freezeRows(1);
  setWidths(exceptions, exceptionRows.length + 1, [13, 31, 18, 32, 42, 45]);

  await fs.mkdir(previewDir, { recursive: true });
  const previewSpecs = [
    ['Repair Prices', 'A1:L16', 'repair-prices.png'],
    ['Source Products', `A1:K${Math.min(sourceRows.length + 1, 14)}`, 'source-products.png'],
    ['Exceptions', `A1:F${Math.min(exceptionRows.length + 1, 14)}`, 'exceptions.png'],
    ['Settings', 'A1:B8', 'settings.png'],
  ];
  for (const [sheetName, range, fileName] of previewSpecs) {
    const preview = await workbook.render({ sheetName, range, scale: 1.2, format: 'png' });
    await fs.writeFile(path.join(previewDir, fileName), new Uint8Array(await preview.arrayBuffer()));
  }

  const inspect = await workbook.inspect({
    kind: 'table',
    range: 'Repair Prices!A1:L16',
    include: 'values,formulas',
    tableMaxRows: 16,
    tableMaxCols: 12,
    maxChars: 8000,
  });
  const errors = await workbook.inspect({
    kind: 'match',
    searchTerm: '#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A',
    options: { useRegex: true, maxResults: 100 },
    summary: 'final formula error scan',
  });
  if (/#REF!|#DIV\/0!|#VALUE!|#NAME\?|#N\/A/.test(errors.ndjson || '')) {
    throw new Error(`Workbook formula verification failed: ${errors.ndjson}`);
  }

  console.log(inspect.ndjson);
  const temporaryPath = `${workbookPath}.tmp.xlsx`;
  await fs.rm(temporaryPath, { force: true }).catch(() => {});
  const output = await SpreadsheetFile.exportXlsx(workbook);
  await output.save(temporaryPath);
  try {
    await fs.rm(workbookPath, { force: true });
    await fs.rename(temporaryPath, workbookPath);
    return workbookPath;
  } catch (error) {
    if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    const extension = path.extname(workbookPath);
    const runDirectory = path.basename(path.dirname(previewDir));
    const pendingPath = `${workbookPath.slice(0, -extension.length)}_PENDING_${runDirectory}${extension}`;
    await fs.rm(pendingPath, { force: true }).catch(() => {});
    await fs.rename(temporaryPath, pendingPath);
    console.warn(`The current workbook is open or locked. The new workbook was saved as: ${pendingPath}`);
    return pendingPath;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const trackedFamily = trackedFamilyFromArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!args.all && !args.families.length && !args.models.length && !args.rebuildLatest && !args.listFamilies) {
    throw new Error('Choose --all, --family, or provide at least one --model. This safety check prevents accidental full-site runs.');
  }

  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  config.allowManualVerification = args.headful || config.browserHeadless === false;
  const capturedAt = brisbaneTimestamp();
  const runId = safeRunId(capturedAt);
  const outputDir = path.resolve(projectRoot, config.outputDir);
  const historyDir = path.join(outputDir, 'history');
  const previewDir = path.join(outputDir, '.runtime', runId, 'previews');
  const workbookPath = path.join(outputDir, 'TECHM8_CrazyParts_Repair_Prices.xlsx');
  await fs.mkdir(historyDir, { recursive: true });
  if (args.historyPathFile) {
    await fs.rm(path.resolve(projectRoot, args.historyPathFile), { force: true }).catch(() => {});
  }

  if (args.rebuildLatest) {
    const latest = await loadLatestSavedRun(historyDir);
    if (!latest) throw new Error('No saved raw run is available to rebuild.');
    const summary = summariseModels(modelsFromSourceRows(latest.parsed.sourceRows), latest.parsed.capturedAt);
    const retainedExceptions = (latest.parsed.exceptions || []).filter((item) => (
      item.issue !== 'Large price change' && item.issue !== 'All matching parts are out of stock'
    ));
    const rebuilt = {
      ...latest.parsed,
      repairRows: summary.repairRows,
      sourceRows: summary.sourceRows,
      exceptions: [...summary.exceptions, ...retainedExceptions],
    };
    await fs.writeFile(latest.filePath, JSON.stringify(rebuilt, null, 2));
    const savedWorkbookPath = await buildWorkbook(rebuilt, config, workbookPath, previewDir);
    console.log(`Workbook rebuilt: ${savedWorkbookPath}`);
    console.log(`Raw run history updated: ${latest.filePath}`);
    return;
  }

  const email = process.env.CRAZYPARTS_EMAIL;
  const password = process.env.CRAZYPARTS_PASSWORD;
  if (!email || !password) {
    throw new Error('Crazy Parts credentials are not available. Use run-crazyparts-price-monitor.ps1.');
  }

  if (trackedFamily) {
    reportCrazyPartsStatus(trackedFamily, {
      status: 'running',
      totalModels: 0,
      processedModels: 0,
      eligibleModels: 0,
      repairRows: 0,
      progressPercent: 0,
      message: 'Logging in and discovering Crazy Parts model pages.',
      startedNow: true,
    });
  }

  const browser = await launchBrowser(config, args.headful);
  const failures = [];
  const failedModels = new Map();
  const deadLinks = [];
  let selectedModels = [];
  const scrapedModels = [];
  let checkpoint;

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'en-AU',
      timezoneId: 'Australia/Brisbane',
    });
    const page = await context.newPage();
    await login(page, config, email, password);
    console.log(`Logged in with ${config.expectedMemberTier} member pricing.`);

    let discovered;
    const discoveryAttempts = Math.max(1, Number(config.navigationDiscoveryAttempts || 1));
    for (let attempt = 1; attempt <= discoveryAttempts; attempt += 1) {
      try {
        discovered = await discoverModels(page, config);
        break;
      } catch (error) {
        if (['CRAZYPARTS_VERIFICATION', 'CRAZYPARTS_INVALID_PAGE'].includes(error.code)) throw error;
        if (attempt === discoveryAttempts) throw error;
        console.warn(`Model menu was not ready; signing in again before retry ${attempt + 1}/${discoveryAttempts}.`);
        await sleep(Math.max(1000, Number(config.loginRetryDelayMs || 5000)) * attempt);
        await login(page, config, email, password);
      }
    }
    if (args.listFamilies) {
      const familyCounts = new Map();
      for (const model of discovered) {
        const key = `${model.brand}|${model.family}`;
        familyCounts.set(key, (familyCounts.get(key) || 0) + 1);
      }
      console.log('Available Crazy Parts model families:');
      for (const [key, count] of [...familyCounts].sort(([left], [right]) => left.localeCompare(right))) {
        const [brand, family] = key.split('|');
        console.log(`${brand}\t${family}\t${count}`);
      }
      await context.close();
      return;
    }
    const discoveredByHref = new Map(discovered.map((model) => [model.href, model]));
    if (args.all) {
      selectedModels = discovered.filter(isEligibleRepairModel);
    } else {
      const familyNames = new Set(args.families.map((value) => String(value || '').trim().toLowerCase()));
      const familyModels = discovered.filter((model) => (
        familyNames.has(model.family.toLowerCase()) && isEligibleRepairModel(model)
      ));
      const manualModels = args.models.map((value) => {
        const href = normaliseModelHref(value);
        return discoveredByHref.get(href) || {
          brand: 'Unknown', family: 'Manual', name: cleanMenuText(value), href,
        };
      });
      selectedModels = [...new Map([...familyModels, ...manualModels].map((model) => [model.href, model])).values()];
      for (const familyName of args.families) {
        if (!familyModels.some((model) => model.family.toLowerCase() === String(familyName).trim().toLowerCase())) {
          throw new Error(`No models were discovered for family: ${familyName}`);
        }
      }
    }
    if (args.maxModels > 0) selectedModels = selectedModels.slice(0, args.maxModels);
    const codeVersion = createHash('sha256').update(await fs.readFile(fileURLToPath(import.meta.url))).digest('hex');
    checkpoint = await openCheckpoint(path.join(outputDir, '.runtime', 'checkpoints'),
      JSON.stringify({ account: email, codeVersion, config, selection: selectedModels.map((model) => model.href) }), selectedModels);
    console.log(`Selected ${selectedModels.length} model page(s).`);
    if (trackedFamily) {
      reportCrazyPartsStatus(trackedFamily, {
        status: 'running',
        totalModels: selectedModels.length,
        processedModels: 0,
        progressPercent: 0,
        message: `Reading 0 of ${selectedModels.length} model pages.`,
      });
    }

    let nextIndex = 0;
    let completed = 0;
    let fatalError = null;
    let sessionRecoveryPromise = null;
    const recoverSession = async (workerPage) => {
      if (!sessionRecoveryPromise) {
        sessionRecoveryPromise = login(workerPage, config, email, password)
          .then(() => console.log('Crazy Parts member session restored.'))
          .finally(() => { sessionRecoveryPromise = null; });
      }
      await sessionRecoveryPromise;
    };
    const concurrency = Math.max(1, Math.min(8, Math.floor(args.concurrency || 1), selectedModels.length || 1));
    console.log(`Using ${concurrency} concurrent model page worker(s).`);
    const workers = Array.from({ length: concurrency }, async (_, workerIndex) => {
      const workerPage = workerIndex === 0 ? page : await context.newPage();
      while (true) {
        if (fatalError) break;
        const index = nextIndex;
        nextIndex += 1;
        if (index >= selectedModels.length) break;
        const model = selectedModels[index];
        const cachedResult = checkpoint.get(model.href);
        try {
          let result = cachedResult;
          if (result) console.log(`Resuming verified local capture: ${model.name}`);
          const rateLimitAttempts = Math.max(1, config.rateLimitRetryAttempts || 1);
          for (let attempt = 1; !result && attempt <= rateLimitAttempts; attempt += 1) {
            try {
              result = await scrapeModelWithNetworkRetries(workerPage, model, config, recoverSession);
              break;
            } catch (error) {
              if (error.code !== 'CRAZYPARTS_RATE_LIMIT' || attempt === rateLimitAttempts) throw error;
              const waitMs = Math.min(config.rateLimitBackoffMs * (2 ** (attempt - 1)), 300000);
              console.warn(`Crazy Parts rate limit reached. Waiting ${Math.round(waitMs / 1000)} seconds before retry ${attempt + 1}/${rateLimitAttempts}.`);
              await sleep(waitMs);
            }
          }
          await checkpoint.put(result);
          scrapedModels.push(result);
          completed += 1;
          console.log(`[${completed}/${selectedModels.length}] ${result.heading}: ${result.products.length} products read`);
          if (trackedFamily && (completed === selectedModels.length || completed % 5 === 0)) {
            reportCrazyPartsStatus(trackedFamily, {
              status: 'running',
              totalModels: selectedModels.length,
              processedModels: completed,
              progressPercent: Math.min(94, Math.round((completed / selectedModels.length) * 94)),
              message: `Reading model pages: ${completed} of ${selectedModels.length}.`,
            });
          }
        } catch (error) {
          if (error.code === 'CRAZYPARTS_MODEL_NOT_FOUND') {
            deadLinks.push(model);
            completed += 1;
            console.warn(`[${completed}/${selectedModels.length}] ${model.name}: skipped, ${error.message}`);
            if (nextIndex < selectedModels.length) await sleep(config.pageDelayMs);
            continue;
          }
          if (['CRAZYPARTS_RATE_LIMIT', 'CRAZYPARTS_VERIFICATION', 'CRAZYPARTS_INVALID_PAGE'].includes(error.code)) {
            fatalError = error;
            console.error(`Stopping this run at ${model.name} (${workerPage.url()}): ${error.message}`);
            break;
          }
          failures.push({
            brand: model.brand,
            model: model.name,
            repairType: '',
            issue: 'Model page failed',
            details: error.message,
            url: new URL(model.href, config.baseUrl).toString(),
          });
          failedModels.set(model.href, model);
          completed += 1;
          console.error(`[${completed}/${selectedModels.length}] ${model.name}: ${error.message}`);
          if (trackedFamily && (completed === selectedModels.length || completed % 5 === 0)) {
            reportCrazyPartsStatus(trackedFamily, {
              status: 'running',
              totalModels: selectedModels.length,
              processedModels: completed,
              progressPercent: Math.min(94, Math.round((completed / selectedModels.length) * 94)),
              message: `Reading model pages: ${completed} of ${selectedModels.length}; ${failures.length} failed.`,
            });
          }
        }
        if (nextIndex < selectedModels.length && !cachedResult) await sleep(config.pageDelayMs);
      }
      if (workerIndex !== 0) await workerPage.close();
    });
    await Promise.all(workers);
    if (fatalError) throw fatalError;

    // A page that failed once (prices still loading, product data missing) is
    // usually fine a minute later. Retry failed pages a few times before the
    // run is judged, so one slow page does not block the whole brand.
    const retryRounds = Math.max(0, Number(config.failedPageRetryRounds ?? 2));
    for (let round = 1; round <= retryRounds && failedModels.size; round += 1) {
      const retryDelayMs = Math.max(0, Number(config.failedPageRetryDelayMs ?? 60000));
      console.log(`Retrying ${failedModels.size} failed model page(s), round ${round}/${retryRounds}, after ${Math.round(retryDelayMs / 1000)} seconds.`);
      await sleep(retryDelayMs);
      for (const [href, model] of [...failedModels]) {
        try {
          const result = await scrapeModelWithNetworkRetries(page, model, config, recoverSession);
          await checkpoint.put(result);
          scrapedModels.push(result);
          failedModels.delete(href);
          failures.splice(failures.findIndex((item) => item.url === new URL(href, config.baseUrl).toString()), 1);
          console.log(`Retry succeeded: ${result.heading}: ${result.products.length} products read`);
        } catch (error) {
          if (error.code === 'CRAZYPARTS_MODEL_NOT_FOUND') {
            deadLinks.push(model);
            failedModels.delete(href);
            failures.splice(failures.findIndex((item) => item.url === new URL(href, config.baseUrl).toString()), 1);
            console.warn(`Retry: ${model.name} skipped, ${error.message}`);
          } else if (['CRAZYPARTS_RATE_LIMIT', 'CRAZYPARTS_VERIFICATION', 'CRAZYPARTS_INVALID_PAGE'].includes(error.code)) {
            console.error(`Stopping retries at ${model.name}: ${error.message}`);
            round = retryRounds;
            break;
          } else {
            const failure = failures.find((item) => item.url === new URL(href, config.baseUrl).toString());
            if (failure) failure.details = error.message;
            console.error(`Retry failed: ${model.name}: ${error.message}`);
          }
        }
        await sleep(config.pageDelayMs);
      }
    }

    await context.close();
  } finally {
    await browser.close();
  }

  // Dead menu links are dropped from the selection, but only a few: many at
  // once would look like a site problem and could delete real models.
  if (deadLinks.length > Math.max(1, Math.floor(selectedModels.length * 0.05))) {
    throw new Error(`${deadLinks.length} Crazy Parts menu links opened "Page not found" (${deadLinks.map((model) => model.name).join(', ')}). Existing prices were kept.`);
  }
  const deadHrefs = new Set(deadLinks.map((model) => model.href));
  selectedModels = selectedModels.filter((model) => !deadHrefs.has(model.href));
  const failureRate = selectedModels.length ? (failures.length / selectedModels.length) * 100 : 100;
  if (failureRate > config.maxFailureRatePercent) {
    const failedRunPath = path.join(historyDir, `${runId}-failed.json`);
    await fs.writeFile(failedRunPath, JSON.stringify({ capturedAt, selectedModels, failures }, null, 2));
    throw new Error(`Failure rate ${failureRate.toFixed(1)}% exceeded the ${config.maxFailureRatePercent}% safety limit. The current workbook was not replaced.`);
  }

  const summary = summariseModels(scrapedModels, capturedAt);
  if (!summary.repairRows.length) {
    throw new Error('No verified repair prices were captured. Existing prices and workbook were kept.');
  }
  summary.exceptions.push(...failures, ...deadLinks.map((model) => ({
    brand: model.brand,
    model: model.name,
    repairType: '',
    issue: 'Supplier menu link not found',
    details: 'Crazy Parts lists this model in its menu, but the page says "Page not found". The model was skipped.',
    url: new URL(model.href, config.baseUrl).toString(),
  })));
  const previousRun = await loadPreviousSuccessfulRun(historyDir);
  applyPriceChangeChecks(summary, previousRun, config);
  const scope = args.all
    ? 'All discovered models'
    : [...args.families.map((value) => `Family: ${value}`), ...args.models.map((value) => `Model: ${value}`)].join(', ');
  const rawData = {
    priceValidationVersion: 2,
    capturedAt,
    scope,
    selectionComplete: args.maxModels === 0 && args.models.length === 0,
    requestedFamilies: args.families,
    modelsSelected: selectedModels.length,
    modelsProcessed: scrapedModels.length,
    modelCatalog: selectedModels.map(({ brand, family, name, href }) => ({ brand, family, name, href })),
    modelResults: scrapedModels.map(({ family, name, href, heading, validated, products }) => ({ family, name, href, heading, validated, productCount: products.length })),
    productCatalog: scrapedModels
      .flatMap((model) => model.products.map((product) => ({
        family: model.family,
        model: model.heading || model.name,
        modelUrl: model.href,
        category: product.category ? categoryLabel(product.category) : '',
        name: product.name,
        imageUrl: product.imageUrl,
        solderBadge: product.solderBadge,
        price: product.price,
        sydStock: product.sydStock,
        melStock: product.melStock,
        available: product.available,
        url: product.url,
      }))),
    repairRows: summary.repairRows,
    sourceRows: summary.sourceRows,
    exceptions: summary.exceptions,
  };
  const historyPath = path.join(historyDir, `${runId}.json`);
  await fs.writeFile(historyPath, JSON.stringify(rawData, null, 2));
  if (args.historyPathFile) {
    await fs.mkdir(path.dirname(path.resolve(projectRoot, args.historyPathFile)), { recursive: true });
    await fs.writeFile(path.resolve(projectRoot, args.historyPathFile), historyPath, 'utf8');
  }

  if (trackedFamily) {
    reportCrazyPartsStatus(trackedFamily, {
      status: 'syncing',
      totalModels: selectedModels.length,
      processedModels: selectedModels.length,
      eligibleModels: new Set(summary.repairRows.map((row) => row.model)).size,
      repairRows: summary.repairRows.length,
      progressPercent: 95,
      message: 'Supplier prices captured. Updating and verifying the Admin price list.',
    });
  }

  const savedWorkbookPath = await buildWorkbook(rawData, config, workbookPath, previewDir);
  await checkpoint.clear();
  console.log(`Workbook updated: ${savedWorkbookPath}`);
  console.log(`Raw run history: ${historyPath}`);
}

export { launchBrowser, login, discoverModels, scrapeModel, extractProductCards, productCountFromPageText, isEligibleRepairModel };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => {
  const trackedFamily = trackedFamilyFromArgs(process.argv.slice(2));
  if (trackedFamily) {
    reportCrazyPartsStatus(trackedFamily, {
      status: error.code === 'CRAZYPARTS_RATE_LIMIT' ? 'rate_limited' : 'failed',
      message: error.code === 'CRAZYPARTS_RATE_LIMIT'
        ? 'Crazy Parts rate limit is active. The existing Admin prices were kept.'
        : `Update failed: ${error.message}`,
    });
  }
  console.error(`Crazy Parts price monitor failed: ${error.message}`);
  process.exitCode = 1;
});
