// usage: node scripts/layout-reference.mjs           Lays the shared reference out in a real browser and lists what differs.
//        node scripts/layout-reference.mjs --write   Takes the browser's rectangles over, after a layout was added or changed.
// Needs a build and Chrome or Edge (CHROME_BIN, or found in the usual install location). The reference is
// adapters/flutter/test/fixtures/dimensions.json; the Flutter tests use a Dart copy, because a device cannot read files of the host.
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const referenceFile = new URL('../adapters/flutter/test/fixtures/dimensions.json', import.meta.url),
  dartFile = new URL('../adapters/flutter/test/dimensions_fixture.dart', import.meta.url);

export const browserBinary =
  process.env.CHROME_BIN ||
  [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].find(path => existsSync(path));

export const readReference = () => JSON.parse(readFileSync(referenceFile, 'utf8'));

// The host style takes the browser's own margins away and gives the text one font, whose characters are all squares. What remains is the layout.
const page = ({ fonts, width, cases }) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Layout reference</title><style>
${Object.entries(fonts)
  .map(([weight, data]) => `@font-face{font-family:Box;font-weight:${weight};src:url(data:font/ttf;base64,${data})}`)
  .join('\n')}
body{margin:0;font:16px/1.5 Box} h1,h2,h3,h4,h5,p{margin:0} small{display:block}
</style><main></main><img src="/wait" alt=""><script type="module">
import {A2UIRenderer,basicRegistry} from '/renderer.js';
const result={};
try{
 await Promise.all([400,700].map(weight=>document.fonts.load(weight+' 16px Box')));
 result.layouts=Object.fromEntries(${JSON.stringify(cases)}.map(({name,direction,components})=>{
  const host=document.createElement('div');host.style.width='${width}px';host.dir=direction??'ltr';document.querySelector('main').append(host);
  const renderer=new A2UIRenderer(host,basicRegistry(),()=>{});
  renderer.apply({version:'v0.9.1',createSurface:{surfaceId:'main',catalogId:'https://a2ui.org/specification/v0_9_1/catalogs/basic/catalog.json'}});
  renderer.apply({version:'v0.9.1',updateComponents:{surfaceId:'main',components}});
  const {left,top}=host.getBoundingClientRect();
  return [name,Object.fromEntries([...host.querySelectorAll('[data-component-id]')].map(element=>{
   const box=element.getBoundingClientRect();
   return [element.dataset.componentId,[box.left-left,box.top-top,box.width,box.height].map(value=>Math.round(value*100)/100+0)];
  }))];
 }));
}catch(error){result.error=String(error);}
await fetch('/result',{method:'POST',body:JSON.stringify(result)});
</script></html>`;

/** Where the web renderer puts each component of each layout in a real browser: name to component id to [left, top, width, height]. */
export async function measureLayouts(reference) {
  let result, release;
  const reported = new Promise(resolve => (release = resolve));
  const server = createServer(async (req, res) => {
    if (req.url === '/renderer.js') res.writeHead(200, { 'content-type': 'text/javascript' }).end(readFileSync(new URL('../packages/web/dist/index.js', import.meta.url)));
    else if (req.url === '/result' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      result = JSON.parse(body);
      res.writeHead(204).end();
      release();
    } else if (req.url === '/wait') {
      // The browser prints the page and ends once every image has loaded, so this one waits for the result.
      await reported;
      res.writeHead(204).end();
    } else res.writeHead(200, { 'content-type': 'text/html' }).end(page(reference));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = await mkdtemp(join(tmpdir(), 'app-mixer-layout-reference-'));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`,
      flags = ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--font-render-hinting=none', '--force-device-scale-factor=1'];
    await new Promise((resolve, reject) =>
      execFile(browserBinary, [...flags, '--user-data-dir=' + profile, '--dump-dom', url], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, error => (error ? reject(error) : resolve()))
    );
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  if (!result?.layouts) throw Error('The browser reported no layout: ' + (result?.error ?? 'nothing received'));
  return result.layouts;
}

/** What differs by more than half a pixel between the recorded rectangles and the [measured] ones, one line per component. */
export function layoutDifferences({ cases }, measured) {
  const differences = [];
  for (const { name, rects = {} } of cases)
    for (const id of new Set([...Object.keys(rects), ...Object.keys(measured[name])])) {
      const recorded = rects[id],
        actual = measured[name][id];
      if (!recorded || !actual || recorded.some((value, index) => Math.abs(value - actual[index]) > 0.5)) differences.push(`${name}: ${id} is recorded at [${recorded}] and is at [${actual}]`);
    }
  return differences;
}

const list = (items, indent) => `[\n${items.map(item => indent + '  ' + JSON.stringify(item)).join(',\n')}\n${indent}]`;
const layout = ({ name, direction, components, rects }) =>
  [
    `{\n      "name": ${JSON.stringify(name)}`,
    ...(direction ? [`"direction": ${JSON.stringify(direction)}`] : []),
    `"components": ${list(components, '      ')}`,
    `"rects": ${JSON.stringify(rects)}`
  ].join(',\n      ') + '\n    }';
const json = ({ description, width, fonts, cases }) =>
  `{\n  "description": ${JSON.stringify(description)},\n  "width": ${width},\n  "fonts": ${JSON.stringify(fonts)},\n  "cases": [\n    ${cases.map(layout).join(',\n    ')}\n  ]\n}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reference = readReference(),
    measured = await measureLayouts(reference),
    differences = layoutDifferences(reference, measured);
  console.log(differences.join('\n') || `${reference.cases.length} layouts are as recorded.`);
  if (process.argv.includes('--write')) {
    const text = json({ ...reference, cases: reference.cases.map(item => ({ ...item, rects: measured[item.name] })) });
    writeFileSync(referenceFile, text);
    writeFileSync(
      dartFile,
      [
        '// Generated copy of fixtures/dimensions.json for device tests, which cannot read host files.',
        '// Written by scripts/layout-reference.mjs --write; renderer_test.dart fails if the two differ.',
        `const dimensionsFixtureJson = r'''${text.trimEnd()}''';\n`
      ].join('\n')
    );
  } else process.exitCode = differences.length ? 1 : 0;
}
