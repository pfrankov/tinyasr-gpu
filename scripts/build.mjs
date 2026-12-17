import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { embeddedAssets, runtimeAssets } from './packed.mjs';

// Registry sources otherwise leave the builder's home path in panic strings.
// Keep the target-specific SIMD flags in .cargo/config.toml.
const registry = resolve(process.env.CARGO_HOME ?? resolve(homedir(),'.cargo'),'registry','src');
const remap = 'target.wasm32-unknown-unknown.rustflags=' +
  JSON.stringify(['--remap-path-prefix=' + registry + '=crates']);
execFileSync(process.execPath, ['node_modules/wasm-pack/run.js', 'build', '--target', 'web',
  '--release', '--out-dir', 'target/pkg', '--out-name', 'tinyasr', '--no-pack', '--no-opt', '--locked',
  '--config', remap], {stdio:'inherit'});

const manifest = resolve('native/tinyasr_cuda/checkpoint.json');
const generated = {
  name:'generated-modules',
  setup(build) {
    build.onResolve({filter:/^\.\/tinyasr\.js$/}, () => ({path:resolve('target/pkg/tinyasr.js')}));
    build.onResolve({filter:/^\.\/catalog\.js$/}, () => ({path:manifest}));
  }
};
const options = { bundle:true, minify:true, target:'es2022',
  define:{ 'import.meta.url':'self.location.href' } };
const { outputFiles } = await build({
  ...options, entryPoints:['web/worker.js'], format:'iife', plugins:[generated], write:false
});
const worker = outputFiles[0].contents;
const wasm = await readFile('target/pkg/tinyasr_bg.wasm');

// External consumers import this one module. The website, fonts, recording
// and all model weights are excluded, including when building with --sdk.
await rm('target/sdk', {recursive:true,force:true});
await cp('sdk','target/sdk',{recursive:true});
await build({
  ...options, entryPoints:['web/transcriber.js'], format:'esm', outfile:'target/sdk/tinyasr.mjs',
  plugins:[generated,embeddedAssets(runtimeAssets(worker,wasm))],
  banner:{js:'/*! TinyASR GPU | GPL-3.0-or-later | github.com/pfrankov/tinyasr-gpu */'}
});
for (const name of ['LICENSE','NOTICE.md']) await copyFile(name,'target/sdk/'+name);
console.log('Built target/sdk/tinyasr.mjs');

if (!process.argv.includes('--sdk')) {
  // Never retain obsolete modules, examples or weights from a previous build.
  await rm('dist', {recursive:true,force:true});
  await mkdir('dist', {recursive:true});
  await cp('web','dist',{
    recursive:true,
    filter: path => !/\.(?:onnx|tzf|safetensors)(?:\.|$)|[/\\](?:tokenizer\.json|semantic-index\.js)$/i.test(path)
  });
  for (const name of ['tinyasr.js','tinyasr_bg.wasm','tinyasr.d.ts','tinyasr_bg.wasm.d.ts']) {
    await copyFile('target/pkg/'+name,'dist/'+name);
  }
  const catalog = JSON.parse(await readFile(manifest));
  await writeFile('dist/catalog.js','export default ' + JSON.stringify(catalog) + ';\n');
  await writeFile('dist/worker.js',worker);
  await build({...options, entryPoints:['web/search-worker.js'], format:'iife', outfile:'dist/search-worker.js'});
  for (const name of ['LICENSE','NOTICE.md']) await copyFile(name,'dist/'+name);
  console.log('Built dist/');
}
