import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('a private run only rehearses publishing, the public branch contains only site files and updates fast-forward', t=>{
  const dir=mkdtempSync(join(tmpdir(),'tinyasr pages '));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const repo=join(dir,'source'), remote=join(dir,'local.git');
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:'pipe'}).trim();
  const pages=(...args)=>git('--git-dir='+remote,...args);
  const script=resolve('scripts/publish-pages.sh');
  mkdirSync(repo);
  git('init','-q','-b','main');
  git('init','-q','--bare','-b','main',remote);
  git('config','user.name','Release test');
  git('config','user.email','release@example.invalid');
  git('remote','add','origin',remote);
  const makeRevision=value=>{
    writeFileSync(join(repo,'source.txt'),value);
    git('add','source.txt');
    git('commit','-q','-m','Release '+value);
    git('push','-q','origin','main');
    return git('rev-parse','HEAD');
  };
  const run=(visibility,sha,tag,extra=[],missing)=>{
    const site=mkdtempSync(join(dir,'site '));
    mkdirSync(join(site,'fonts'));
    for(const name of ['index.html','app.js','i18n.js','examples.js','speakers.js','diarization.js',
      'quality.js','personal.js','dictionary.js','suggestions.js','timing.js',
      'rank-models.js','demo-score.js','wer-worker.js','example.wer.json','example-en.wer.json',
      'speaker-groups.js','speaker-text.js','voice-models.js','soundtrack.js','worker.js','tinyasr_bg.wasm','example.opus',
      'search.js','search-models.js','search-worker.js','example-en.opus','LICENSE','NOTICE.md','fonts/OFL.txt',...extra]) {
      if (name!==missing) writeFileSync(join(site,name),tag);
    }
    const output=join(site,'..','output');
    writeFileSync(output,'');
    execFileSync('bash',[script,site,visibility],{cwd:repo,stdio:'pipe',
      env:{...process.env,GITHUB_SHA:sha,GITHUB_OUTPUT:output}});
    return readFileSync(output,'utf8').trim();
  };
  const a=makeRevision('one');
  assert.throws(()=>run('public',a,'a',[],'suggestions.js'),/Missing suggestions.js/);
  for (const asset of ['example.wer.json','example-en.wer.json','wer-worker.js'])
    assert.throws(()=>run('public',a,'a',[],asset),error=>error.message.includes('Missing '+asset));
  for (const file of ['segmentation.onnx','weights.onnx.gz','speech.tzf.gz','model.safetensors','tokenizer.json','ru.bin','fr.bin.gz'])
    assert.throws(()=>run('public',a,'a',[file]),/Expected only public web assets/);
  assert.equal(run('private',a,'a'),'');
  assert.equal(pages('branch','--list','gh-pages'),'');
  assert.equal(run('public',a,'a'),'published=true');
  const first=pages('rev-parse','gh-pages');
  assert.equal(pages('show','gh-pages:revision.txt'),a);
  assert.equal(pages('show','gh-pages:index.html'),'a');
  assert.equal(pages('log','-1','--format=%ae','gh-pages'),'release@example.invalid');
  assert.equal(pages('log','-1','--format=%s','gh-pages'),'Publish TinyASR from '+a);
  const files=pages('ls-tree','-r','--name-only','gh-pages').split('\n');
  assert.ok(files.includes('.nojekyll') && !files.includes('source.txt'));
  const b=makeRevision('two');
  assert.equal(run('private',b,'b'),'');
  assert.equal(pages('rev-parse','gh-pages'),first);
  assert.equal(run('public',b,'b'),'published=true');
  assert.equal(pages('rev-parse','gh-pages^'),first);
  assert.equal(pages('show','gh-pages:index.html'),'b');
  const head=pages('rev-parse','gh-pages');
  run('public',b,'b');
  assert.equal(pages('rev-parse','gh-pages'),head);
  git('switch','--detach',a);
  assert.equal(run('public',a,'a'),'');
  assert.equal(pages('rev-parse','gh-pages'),head);
  assert.equal(pages('rev-parse','main'),b);
});
