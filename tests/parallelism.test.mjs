import test from 'node:test';
import assert from 'node:assert/strict';
import { gpuWindowLimit, workerLimit, workerCount } from '../web/parallelism.js';

test('CPU parallelism is bounded by both CPU and memory information', () => {
  for (const [cores, memory, expected] of [
    [undefined,undefined,1], [2,16,1], [4,2,1], [4,4,2],
    [8,undefined,2], [16,4,2], [6,8,3], [8,8,4], [12,8,4],
    [10,16,5], [12,16,6], [48,32,6]
  ]) assert.equal(workerLimit(undefined,cores,memory),expected);
  for (let n = 1; n <= 6; n++) assert.equal(workerLimit(n,2,2),n);
  for (const n of [0,1.5,-1,7,Infinity,NaN,null,'4']) assert.throws(()=>workerLimit(n,12,16),RangeError);
});
test('short or unknown lengths stay serial, longer files can reuse the pool', () => {
  for (const d of [undefined,NaN,Infinity,0,5.4,59.9]) assert.equal(workerCount(6,d),1);
  assert.equal(workerCount(6,60),3);
  assert.equal(workerCount(6,64.8),4);
  assert.equal(workerCount(6,96),6);
  assert.equal(workerCount(2,3600),2);
  assert.equal(workerCount(1,3600),1);
});

test('GPU batches are bounded even when a memory hint is absent', () => {
  for (const [cores, memory, limit] of [
    [undefined,undefined,16], [2,16,16], [4,8,16], [8,2,16], [12,4,16],
    [6,8,48], [8,undefined,48], [16,undefined,48], [8,8,96], [32,16,96]
  ]) assert.equal(gpuWindowLimit(cores,memory),limit);
});
