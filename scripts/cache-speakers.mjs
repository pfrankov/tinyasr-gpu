// Optional test cache. The app and SDK build without this directory.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { check, download } from '../web/weights.js';
import { voiceModels } from '../web/voice-models.js';

const dir = process.env.TINYASR_MODELS_DIR || '.cache';
await mkdir(dir, { recursive: true });
for (const model of voiceModels) {
  const path = join(dir, model.name + '.onnx');
  const cached = await readFile(path).catch(e => {
    if (e.code !== 'ENOENT') throw e;
  });
  const bytes = cached ?? (await download(model));
  await check(bytes, model.size, model.sha256);
  if (!cached) await writeFile(path, bytes, { flag: 'wx' });
  console.log(path, model.sha256);
}
