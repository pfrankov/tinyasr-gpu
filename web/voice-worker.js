import init, { AudioFile, SpeakerEngine } from './tinyasr.js';
import { source } from './audio-worker.js';
import { InferenceTime } from './compute.js';
import { voiceBatches, voiceGrid } from './voice-batches.js';
import { buildGroups, regroup } from './speaker-groups.js';

const stamp = () => performance.timeOrigin + performance.now();
const failed = e => self.postMessage({ type: 'error', message: e.message || String(e) });

export async function voiceModel({ wasm, backend, weights, port }) {
  await init({ module_or_path: wasm });
  const engine = await SpeakerEngine.load(...weights, backend);
  weights = null;
  const actual = () => ({ backend: engine.backend, fallback: engine.fallback });
  self.postMessage({ type: 'device', capacity: engine.capacity, ...actual() });
  // Never borrow the same WASM model twice while WebGPU is in flight.
  port.onmessage = async ({ data: { pcm, last } }) => {
    try {
      const start = stamp();
      const result = await engine.analyze(pcm, last);
      const end = stamp();
      const activity = result.take_activity();
      const support = result.take_support();
      const vectors = result.into_vectors();
      port.postMessage({ start, end, activity, support, vectors, ...actual() }, [
        activity.buffer,
        support.buffer,
        vectors.buffer
      ]);
    } catch (error) {
      failed(error);
    }
  };
}

function lane(port) {
  let waiting;
  port.onmessage = ({ data }) => waiting(data);
  port.onmessageerror = () => failed(Error('Invalid speaker inference reply'));
  return ({ pcm, last }) =>
    new Promise(resolve => {
      waiting = resolve;
      port.postMessage({ pcm, last }, [pcm.buffer]);
    });
}

export async function voiceReader({ wasm, port, size: bytes, speakers }) {
  await init({ module_or_path: wasm });
  const audio = await AudioFile.open(source(port, bytes), bytes);
  try {
    const first = await audio.next_pcm();
    if (!first?.length) throw Error('Empty recording');
    const total = audio.duration;
    const { step, windows } = voiceGrid(total);
    const pending = new Promise(resolve => {
      self.onmessage = ({ data }) => resolve(data);
    });
    self.postMessage({ type: 'opened', windows });
    const config = await pending;
    const lanes = config.ports.map(lane);
    let { backend, fallback } = config;
    const active = () => ({ backend, fallback, cpuWorkers: backend === 'CPU' ? lanes.length : 0 });
    self.postMessage({ type: 'ready', total, ...active() });
    const started = performance.now();
    const time = new InferenceTime();
    let samples = 0;
    const capacity = Math.min(config.width, windows ?? config.width);
    const packets = [],
      queue = [];
    async function collect() {
      const next = queue.shift();
      const data = await next.reply;
      if (data.backend === 'CPU') {
        backend = 'CPU';
        fallback ||= data.fallback;
      }
      const { activity, support, vectors } = data;
      packets.push({ activity, support, vectors });
      samples = next.samples;
      time.add(data.start, data.end);
      time.retireBefore(queue[0]?.submitted ?? data.end);
      self.postMessage({
        type: 'analyzing',
        processedSeconds: samples / 16000,
        total,
        computeMs: time.ms,
        ...active()
      });
    }
    let k = 0;
    for await (const batch of voiceBatches(audio, first, capacity, step)) {
      // The reader prepares the next job during inference. Each lane has
      // one outstanding call. Retire in file order, not completion order.
      if (queue.length === lanes.length) await collect();
      const submit = lanes[k++ % lanes.length];
      queue.push({ samples: batch.samples, submitted: stamp(), reply: submit(batch) });
    }
    while (queue.length) await collect();
    const duration = samples / 16000;
    self.postMessage({ type: 'grouping', duration });
    const start = stamp();
    const grouping = buildGroups(packets, duration, step);
    const result = regroup(grouping, speakers && Math.min(speakers, grouping.limit));
    time.add(start, stamp());
    self.postMessage(
      {
        type: 'diarized',
        ...result,
        grouping,
        duration,
        computeMs: time.ms,
        elapsedMs: performance.now() - started,
        ...active()
      },
      [grouping.activity.buffer, grouping.support.buffer, grouping.vectors.buffer]
    );
  } finally {
    audio.free();
    port.close();
  }
}
