// Use one decoder for the HTML's data elements and the importable ES module.
// Neither build initializes the runtime until it is needed.
import { gzipSync } from 'node:zlib';

function decode(encoded, mime) {
  const padding = encoded.endsWith('==') ? 2 : Number(encoded.endsWith('='));
  const bytes = new Uint8Array(encoded.length * 3 / 4 - padding);
  for (let start = 0; start < encoded.length; start += 262144) {
    const data = atob(encoded.slice(start, start + 262144));
    const offset = start * 3 / 4;
    for (let i = 0; i < data.length; i++) bytes[i + offset] = data.charCodeAt(i);
  }
  return mime === 'application/gzip'
    ? new Response(new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : bytes.buffer;
}

export function runtimeAssets(worker, wasm) {
  return {
    'worker.js':['text/javascript', worker],
    'tinyasr_bg.wasm':['application/gzip', gzipSync(wasm,{level:9})]
  };
}

export function embeddedAssets(assets) {
  const get = assets ? `
    const source = ${JSON.stringify(Object.fromEntries(Object.entries(assets).map(
      ([name,[mime,bytes]]) => [name,[Buffer.from(bytes).toString('base64'),mime]]
    )))};
    function unpack(name) {
      const value = decode(...source[name]);
      delete source[name];
      return value;
    }` : `
    function unpack(name) {
      const source = document.getElementById('asset-' + name);
      const value = decode(source.textContent, source.dataset.mime);
      source.remove();
      return value;
    }`;
  return {
    name:'local-assets',
    setup(build) {
      build.onLoad({ filter:/[/\\]assets\.js$/ }, () => ({
        contents:`
          ${decode.toString()}
          ${get}
          const resources = new Map();
          export function asset(name) {
            if (!resources.has(name)) resources.set(name, unpack(name));
            return resources.get(name);
          }
        `
      }));
    }
  };
}
