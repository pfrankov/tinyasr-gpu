// Tests only. Serve the byte-identical pinned archive to each isolated page.
// A full browser suite needs one network download per package at most.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { check, selectModel, download } from '../web/weights.js';
import { voiceModels } from '../web/voice-models.js';
import { searchModelFor } from '../web/search-models.js';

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
  return fixture(model, model.name + '.onnx');
}

export async function fixture(model, name = model.name) {
  const dir = process.env.TINYASR_MODELS_DIR;
  const data = dir ? await readFile(join(dir, name)) : Buffer.from(await download(model));
  await check(data, model.size, model.sha256);
  return data;
}

// Tests for unrelated controls remain isolated from the network and can
// exercise immediate in-text search with the optional model unavailable.
export async function offlineSearch(page, code) {
  const urls = searchModelFor(code).files.map(f => f.url);
  for (const url of urls) await page.route(url, route => route.abort('internetdisconnected'));
  return urls;
}

export async function stubSearch(page, code) {
  const files = searchModelFor(code)?.files ?? [];
  for (const file of files) {
    await page.route(file.url, async route => reply(route, await fixture(file)));
  }
  return files.map(f=>f.url);
}

export function stubModel(page, model) {
  return page.route(model.url, async route => reply(route, await archive(model)));
}

export const voiceUrls = voiceModels.map(m => m.url);
const voices = new Map();
export async function stubSpeakers(page) {
  for (const model of voiceModels) {
    await page.route(model.url, async route => {
      if (!voices.has(model)) voices.set(model,voiceWeights(model));
      await reply(route, await voices.get(model));
    });
  }
}

export async function stubAppModels(page, model) {
  await stubModel(page, model);
  await stubSpeakers(page);
}

// New file becomes available with the words. Tests that inspect labels,
// final timings or pooled workers must also wait for voice analysis.
export function waitForResult(page, options) {
  return page.locator('body:has(#result:not([hidden],.processing)) #again').waitFor(options);
}

export async function offlineAfterDownload(page, model) {
  const en = await page.locator('html').getAttribute('lang') === 'en';
  const ready = page.getByText(en ? 'Models saved in this browser' : 'Модели в кеше браузера', {exact:true});
  await page.locator('#prepare').click();
  await ready.waitFor({timeout:180000});
  await page.unroute(model.url);
  for (const url of voiceUrls) await page.unroute(url);
  for (const file of searchModelFor(en?'en':'ru').files) await page.unroute(file.url);
  await page.context().setOffline(true);
  await page.reload();
  await ready.waitFor();
}
