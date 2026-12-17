// Tests only. Serve the byte-identical pinned archive to each isolated page.
// A full browser suite needs one network download per package at most.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { check, selectModel, download } from '../web/weights.js';

export const catalog = JSON.parse(await readFile(new URL('../native/tinyasr_cuda/checkpoint.json', import.meta.url)));
export const spec = code => selectModel(catalog, code);
const archives = new Map();

export async function archive(model) {
  if (!archives.has(model.name)) {
    const dir = process.env.TINYASR_MODELS_DIR;
    const data = dir ? await readFile(join(dir, model.name + '.gz')) : Buffer.from(await download(model));
    await check(data, model.gzipSize, model.gzipSha256);
    if (archives.size >= 3) archives.delete(archives.keys().next().value);
    archives.set(model.name, data);
  }
  return archives.get(model.name);
}

export function reply(route, body) {
  return route.fulfill({ body, contentType: 'application/octet-stream', headers: { 'Access-Control-Allow-Origin': '*' } });
}

export async function voiceWeights(model) {
  const dir = process.env.TINYASR_MODELS_DIR;
  const data = dir ? await readFile(join(dir, model.name + '.onnx')) : Buffer.from(await download(model));
  await check(data, model.size, model.sha256);
  return data;
}

export function stubModel(page, model) {
  return page.route(model.url, async route => reply(route, await archive(model)));
}

export async function offlineAfterDownload(page, model) {
  const en = await page.locator('html').getAttribute('lang') === 'en';
  const ready = page.getByText(en ? 'Model saved in this browser' : 'Модель в кеше браузера', {exact:true});
  await page.locator('#prepare').click();
  await ready.waitFor({timeout:180000});
  await page.unroute(model.url);
  await page.context().setOffline(true);
  await page.reload();
  await ready.waitFor();
}
