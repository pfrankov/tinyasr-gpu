export type Backend = 'auto' | 'webgpu' | 'cpu';
export type CpuWorkers = 1 | 2 | 3 | 4 | 5 | 6;
export interface Model {
  name: string;
  url: string;
  languages: readonly string[];
  size: number;
  gzipSize: number;
  sha256: string;
  gzipSha256: string;
}
export interface Word {
  /** Absolute, approximate start and end in seconds. */
  start: number;
  end: number;
  /** UTF-16 offsets into the owning segment. Use segment.text.slice(from, to). */
  from: number;
  to: number;
}
export interface Segment {
  start: number;
  end: number;
  text: string;
  words: Word[];
  backend: 'WebGPU' | 'CPU';
}
export interface Result {
  text: string;
  segments: Segment[];
  duration: number;
  cpuWorkers: 0 | CpuWorkers;
  /** Active model time. Overlapping encoder/decoder calls count once. */
  computeMs: number;
  /** Worker pipeline duration after the first window and primary model are ready. */
  elapsedMs: number;
  /** Entire transcribe() call, including any runtime and model preparation. */
  totalMs: number;
  backend: Segment['backend'];
  fallback?: string;
}
export type ModelProgress = { type:'download'; loaded:number; total:number }
  | { type:'verifying'; cached:boolean };
export type Progress = ModelProgress | { type:'loading' }
  | { type:'ready'; total?:number; cpuWorkers:0|CpuWorkers; backend:Segment['backend']; fallback?:string }
  | (Segment & { type:'segment'; processedSeconds:number; computeMs:number; total?:number; cpuWorkers:0|CpuWorkers; levels:Uint8Array; fallback?:string });
export interface RequestOptions<Event = Progress> {
  signal?: AbortSignal;
  onProgress?: (event:Event) => void;
}
export const languages: readonly string[];
export function modelFor(language:string): Model;
export function modelState(language:string): Promise<'saved'|'session'|'missing'>;
export function prepareModel(language:string, options?:RequestOptions<ModelProgress>): Promise<Model>;
export function forgetModel(language:string): Promise<void>;
export class Transcriber {
  constructor(options?: {language?:string; backend?:Backend; cpuWorkers?:CpuWorkers});
  transcribe(file:Blob, options?:RequestOptions): Promise<Result>;
  close(): void;
}
