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
  /** Weakest nonblank token score gap. Lower is less certain. This is
   * not a probability. Only present for scored ASR words when requested. */
  margin?: number;
  /** Half-open UTF-16 range of a close token decision within this word. */
  weak?: [number, number];
  /** Number of low-margin spans, present only with at least two close decisions (gap ≤ 0.25). */
  contested?: number;
  /** Optional preferred spelling for a pronunciation starting at this word. */
  suggestion?: {text:string; count:number; source?:'dictionary'};
  /** Applied replacement, original phrase and position inside the new spelling. */
  replacement?: {from:string; offset:number; count:number; automatic?:boolean};
}
export interface Segment {
  start: number;
  end: number;
  text: string;
  words: Word[];
  backend: 'WebGPU' | 'CPU';
}
/** Choose complete recognition windows from two passes on the same audio.
 * Enable wordScores on the first pass for missing-phrase detection.
 * Returns a new array of the selected input segments. Timelines must match. */
export function selectRefinedSegments(first: readonly Segment[], refined: readonly Segment[]): Segment[];
export interface Result {
  text: string;
  /** Present on an explicitly requested dictionary-free run. */
  acousticOnly?: true;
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
  /** Shared decoder run. Words remain available if the voice model fails. */
  diarization?: Diarization;
  speakerError?: Error;
}
export type ModelProgress = { type:'download'; loaded:number; total:number }
  | { type:'verifying'; cached:boolean };
export type Progress = { type:'extracting'; total?:number } | ModelProgress | { type:'loading' }
  | ({ type:'transcribed' } & Pick<Result, 'duration'|'computeMs'|'elapsedMs'|'backend'|'fallback'|'cpuWorkers'>)
  | { type:'ready'; total?:number; cpuWorkers:0|CpuWorkers; backend:Segment['backend']; fallback?:string }
  | { type:'recheck'; processedSeconds:number; computeMs:number; refinementProgress:number }
  | (Segment & { type:'segment'; processedSeconds:number; computeMs:number; total?:number; cpuWorkers:0|CpuWorkers; levels:Uint8Array; fallback?:string; refinementProgress?:number });
export interface RequestOptions<Event = Progress> {
  signal?: AbortSignal;
  onProgress?: (event:Event) => void;
}
export const languages: readonly string[];
export interface VocabularyEntry {
  text: string;
  forms: readonly string[];
}
export interface SpellingSuggestion {
  text: string;
  source: 'dictionary' | 'history' | 'recording' | 'variant';
  start?: number;
  end?: number;
  automatic?: boolean;
}
/** Assess scored segments without changing them or accessing browser storage.
 * The set and map use the original word objects from the supplied segments. */
export function suggestWords(segments: readonly Segment[], options: {
  language: string;
  dictionary?: readonly string[];
  vocabulary?: readonly VocabularyEntry[];
  knownWords?: readonly string[];
  strong?: readonly string[];
}): {
  checks: Set<Word>;
  suggestions: Map<Word,SpellingSuggestion>;
  learned: string[];
  /** Clear mentions in this recording, for optional playback comparisons. */
  mentions: {text:string;start:number;end:number}[];
  strong: string[];
};
export interface TranscriptionOptions extends RequestOptions {
  /** Live input only. Replace the entire unconfirmed suffix with this draft.
   * A segment event commits its time range and supersedes overlapping drafts.
   * Omit this callback to skip speculative speech recognition. On a long
   * take the first confirmed window then needs 22 s of buffered audio. */
  onPartial?: (segments:Segment[]) => void;
  /** Preferred spellings, optionally followed by spoken forms separated by |. */
  dictionary?: readonly string[];
  /** Preferred words from corrections. Accent-only alternatives are assessed
   * after decoding. Earlier hearings apply only to uncertain cues. Enables word scores. */
  vocabulary?: readonly VocabularyEntry[];
  /** Confirmed whole words or phrases to substitute once per match. */
  replacements?: readonly {from:string; to:string}[];
  /** Width 1 (default) checks close token alternatives where a word table is available.
   * Widths 4 and 5 lift quiet speech and compare complete paths. Improve uses 5
   * with early pruning for duration-based models. */
  beam?: 1 | 4 | 5;
  /** Improve a completed file with beam 5. Supply its original, unsplit
   * recognition windows. Decode up to 24 s of context, then return each
   * paragraph on its original clock. Protect missing speech and recheck uncertain
   * boundaries with the same model. Use the returned segments for final
   * text and timing, as progress events precede the boundary checks. */
  previousSegments?: readonly Segment[];
  /** Optional ordered turns from the first pass. Prefer quiet changes
   * of voice when choosing Improve windows. Requires previousSegments.
   * Pass first.diarization?.turns, with no second diarization request. */
  speakerTurns?: readonly SpeakerTurn[];
  /** Return the decoder output without word ranking, previous-window hints or
   * external spellings. Cannot be combined with nonempty dictionary, vocabulary or replacements. */
  acousticOnly?: boolean;
  /** Include relative logit margins for manual review. */
  wordScores?: boolean;
  /** Run speaker analysis alongside transcription, sharing the decoded stream. */
  diarization?: boolean;
  onSpeakerProgress?: (event: SpeakerProgress) => void;
  /** Relative levels (one byte per 100 ms) before the corresponding text.
   * Improve uses the original recording intervals, just like segment events. */
  onWaveform?: (window:{start:number; end:number; total?:number; levels:Uint8Array}) => void;
  /** Original audio or a local PCM16 WAV. An interrupted movie can return its recognized prefix. */
  onAudio?: (audio:Blob, partialSeconds?:number) => void;
}
export function modelFor(language:string): Model;
/** Fixed, language-specific word evidence shared by both passes. */
export function rankModelFor(language:string): Readonly<Pick<Model,'name'|'url'|'size'|'sha256'>> | undefined;
/** Checks the speech checkpoint and the selected language's word table, if any. */
export function modelState(language:string): Promise<'saved'|'session'|'missing'>;
/** All widths use the same offline assets. */
export function prepareModel(language:string, options?:RequestOptions<ModelProgress> & {beam?:1|4|5}): Promise<Model>;
export function forgetModel(language:string): Promise<void>;
/** Append-only mono 16 kHz source. Pass it to transcribe() before writing. */
export class LiveAudio {
  /** Disable speculative speech and speaker updates while the reader is hidden.
   * Recording, confirmed windows and the final result continue. Defaults to true. */
  previewEnabled: boolean;
  /** Number of accepted samples, excluding pauses. */
  readonly length: number;
  /** The PCM16 recording after finish(). */
  readonly wave?: Blob;
  /** The samples are copied synchronously and can be reused by the caller. */
  write(pcm:Float32Array): void;
  /** Request an update without closing the source, e.g. when pausing. */
  flush(): void;
  /** End the input. Await transcribe() for the confirmed document. */
  finish(): Blob;
}
export class Transcriber {
  constructor(options?: {language?:string; backend?:Backend; cpuWorkers?:CpuWorkers});
  /** Prepare saved speech and optionally speaker models. No downloads. Returns false if speech or required ranking data is missing. */
  warmup(options?: {diarization?: boolean; acousticOnly?: boolean}): Promise<boolean>;
  transcribe(file:Blob | LiveAudio, options?:TranscriptionOptions): Promise<Result>;
  /** Request up to four alternative readings for a word or phrase after
   * transcription. Pass the audio Blob from onAudio for a video. Uses the
   * loaded or cached checkpoint and returns an empty array if none is cached. */
  alternatives(audio:Blob,segment:Segment,index:number,options?:{count?:number;signal?:AbortSignal}):Promise<string[]>;
  close(): void;
}

export interface SpeakerTurn {
  /** Absolute seconds. Different speakers' intervals may overlap. */
  start: number;
  end: number;
  /** One-based, local to this recording and grouping. */
  speaker: number;
}
export interface SpeakerGrouping {
  turns: SpeakerTurn[];
  speakerCount: number;
}
export interface Diarization extends SpeakerGrouping {
  duration: number;
  backend: Segment['backend'];
  fallback?: string;
  cpuWorkers: 0 | CpuWorkers;
  /** Union of active inference intervals plus global clustering. */
  computeMs: number;
  /** Reader and inference pipeline after loading the speaker engines. */
  elapsedMs: number;
  /** Entire diarize() call, including model preparation. */
  totalMs: number;
  /** Upper bound for regroup(), capped at 32. Zero for silence. */
  maxSpeakers: number;
  /** Omit speakers for automatic grouping. Does not use the file or rerun a model. */
  regroup(speakers?: number): SpeakerGrouping;
}
export type SpeakerProgress = Extract<Progress, {type:'download'|'loading'|'ready'}>
  | ({type:'partial'; duration:number} & SpeakerGrouping)
  | { type:'analyzing'; processedSeconds:number; computeMs:number; total?:number;
      cpuWorkers:0|CpuWorkers; backend:Segment['backend']; fallback?:string }
  | { type:'grouping'; duration:number };
export interface SpeakerOptions extends RequestOptions<SpeakerProgress> {
  backend?: Backend;
  cpuWorkers?: CpuWorkers;
  /** Expected number of speakers, 1–32. Omit to estimate. */
  speakers?: number;
}
export const speakerModelBytes: number;
export function speakerModelState(): Promise<'saved'|'session'|'partial'|'missing'>;
export function prepareSpeakerModels(options?:RequestOptions<Extract<SpeakerProgress,{type:'download'}>>): Promise<void>;
export function forgetSpeakerModels(): Promise<void>;
export function diarize(file:Blob, options?:SpeakerOptions): Promise<Diarization>;
export function labelSpeakers(segments:readonly Segment[], turns:readonly SpeakerTurn[]):
  (Segment & {speaker?:number})[];
