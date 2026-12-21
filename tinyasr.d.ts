/* tslint:disable */
/* eslint-disable */

export class AudioFile {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    async excerpt(start: number, end: number): Promise<Features>;
    async next_pcm(): Promise<Float32Array | undefined>;
    async next_window(): Promise<Features | undefined>;
    static async open(reader: { read(start: number, end: number): Promise<Uint8Array> }, len: number, language?: string | null, beam?: number | null): Promise<AudioFile>;
    /**
     * Ordered, disjoint ranges of 20 ms ticks on the presentation clock.
     */
    refine(hints: Uint32Array | number[]): void;
    /**
     * Pairs of source offsets and lengths on the 16 kHz presentation clock.
     */
    set_timeline(edits: Int32Array | number[]): void;
    readonly duration: number | undefined;
}

export class Candidate {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get frames(): Uint16Array;
    set frames(value: Uint16Array | number[]);
    gap: number;
    get margins(): Uint8Array;
    set margins(value: Uint8Array | number[]);
    text: string;
}

export class Encoding {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    into_projection(): Float32Array;
    readonly levels: Uint8Array;
    readonly samples: number;
}

export class FeatureExtractor {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    static create(live: boolean, beam?: number | null): FeatureExtractor;
    /**
     * Match the file decoder's low-energy boundary on a growing PCM window.
     */
    static cut(pcm: Float32Array | number[], language: string | null | undefined, draft: boolean): number;
    extract(x: Float32Array | number[]): Features;
}

export class Features {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    static from_parts(samples: number, frames: Float32Array | number[], levels: Uint8Array | number[]): Features;
    into_frames(): Float32Array;
    take_levels(): Uint8Array;
    readonly samples: number;
}

export class PreparedSpeakers {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
}

export class PreparedSpeech {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly available: boolean;
}

export class Reading {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get frames(): Uint16Array;
    set frames(value: Uint16Array | number[]);
    gap: number;
    text: string;
}

export class Segment {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    take_candidates(): Candidate[];
    take_substitutions(): Uint16Array;
    get frames(): Uint16Array;
    set frames(value: Uint16Array | number[]);
    get levels(): Uint8Array;
    set levels(value: Uint8Array | number[]);
    get margins(): Uint8Array;
    set margins(value: Uint8Array | number[]);
    samples: number;
    text: string;
}

export class SpeakerEngine {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    analyze(pcm: Float32Array | number[], last: number): Promise<SpeakerWindows>;
    static load(segmentation: Uint8Array | number[], embedding: Uint8Array | number[], backend: string, prepared?: PreparedSpeakers | null): Promise<SpeakerEngine>;
    static prepare_gpu(backend: string): Promise<PreparedSpeakers>;
    readonly backend: string;
    readonly capacity: number;
    readonly fallback: string | undefined;
}

export class SpeakerWindows {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    into_vectors(): Float32Array;
    take_activity(): Uint8Array;
    take_support(): Uint16Array;
}

export class TinyASR {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    encode(window: Features): Promise<Encoding>;
    static load(model: Uint8Array | number[], language: string, backend: string, prepared?: PreparedSpeech | null): Promise<TinyASR>;
    static prepare_gpu(backend: string): Promise<PreparedSpeech>;
    prepare_search(decoder: TokenDecoder, limit: number): Promise<number>;
    recognize(windows: Features[], decoder: TokenDecoder): Promise<Segment[] | undefined>;
    set_live(enabled: boolean): void;
    take_decoder(): TokenDecoder;
    take_pending(): Features[];
    readonly backend: string;
    readonly fallback: string | undefined;
}

export class TokenDecoder {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Read-only hypotheses for one short excerpt. Keep the projection in
     * WASM and leave the normal speech decoder and its dictionary in place.
     */
    alternatives(encoded: Encoding, first: number, last: number): Reading[];
    configure(dictionary: string, beam: number): void;
    decode(encoded: Encoding): string;
    decode_projection(projection: Float32Array | number[]): string;
    set_live(enabled: boolean): void;
    take_candidates(): Candidate[];
    take_frames(): Uint16Array;
    take_margins(): Uint8Array;
    take_substitutions(): Uint16Array;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_audiofile_free: (a: number, b: number) => void;
    readonly __wbg_candidate_free: (a: number, b: number) => void;
    readonly __wbg_encoding_free: (a: number, b: number) => void;
    readonly __wbg_featureextractor_free: (a: number, b: number) => void;
    readonly __wbg_features_free: (a: number, b: number) => void;
    readonly __wbg_get_candidate_frames: (a: number) => [number, number];
    readonly __wbg_get_candidate_gap: (a: number) => number;
    readonly __wbg_get_candidate_margins: (a: number) => [number, number];
    readonly __wbg_get_candidate_text: (a: number) => [number, number];
    readonly __wbg_get_encoding_samples: (a: number) => number;
    readonly __wbg_get_reading_frames: (a: number) => [number, number];
    readonly __wbg_get_reading_gap: (a: number) => number;
    readonly __wbg_get_reading_text: (a: number) => [number, number];
    readonly __wbg_get_segment_frames: (a: number) => [number, number];
    readonly __wbg_get_segment_levels: (a: number) => [number, number];
    readonly __wbg_get_segment_margins: (a: number) => [number, number];
    readonly __wbg_get_segment_samples: (a: number) => number;
    readonly __wbg_get_segment_text: (a: number) => [number, number];
    readonly __wbg_preparedspeakers_free: (a: number, b: number) => void;
    readonly __wbg_preparedspeech_free: (a: number, b: number) => void;
    readonly __wbg_reading_free: (a: number, b: number) => void;
    readonly __wbg_segment_free: (a: number, b: number) => void;
    readonly __wbg_set_candidate_frames: (a: number, b: number, c: number) => void;
    readonly __wbg_set_candidate_gap: (a: number, b: number) => void;
    readonly __wbg_set_candidate_margins: (a: number, b: number, c: number) => void;
    readonly __wbg_set_candidate_text: (a: number, b: number, c: number) => void;
    readonly __wbg_set_reading_frames: (a: number, b: number, c: number) => void;
    readonly __wbg_set_reading_gap: (a: number, b: number) => void;
    readonly __wbg_set_reading_text: (a: number, b: number, c: number) => void;
    readonly __wbg_set_segment_frames: (a: number, b: number, c: number) => void;
    readonly __wbg_set_segment_levels: (a: number, b: number, c: number) => void;
    readonly __wbg_set_segment_margins: (a: number, b: number, c: number) => void;
    readonly __wbg_set_segment_samples: (a: number, b: number) => void;
    readonly __wbg_set_segment_text: (a: number, b: number, c: number) => void;
    readonly __wbg_speakerengine_free: (a: number, b: number) => void;
    readonly __wbg_speakerwindows_free: (a: number, b: number) => void;
    readonly __wbg_tinyasr_free: (a: number, b: number) => void;
    readonly __wbg_tokendecoder_free: (a: number, b: number) => void;
    readonly audiofile_duration: (a: number) => [number, number];
    readonly audiofile_excerpt: (a: number, b: number, c: number) => [number, number, number];
    readonly audiofile_next_pcm: (a: number) => [number, number, number, number];
    readonly audiofile_next_window: (a: number) => [number, number, number];
    readonly audiofile_open: (a: any, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly audiofile_refine: (a: number, b: number, c: number) => [number, number];
    readonly audiofile_set_timeline: (a: number, b: number, c: number) => [number, number];
    readonly encoding_into_projection: (a: number) => [number, number];
    readonly encoding_levels: (a: number) => [number, number];
    readonly featureextractor_create: (a: number, b: number) => number;
    readonly featureextractor_cut: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly featureextractor_extract: (a: number, b: number, c: number) => [number, number, number];
    readonly features_from_parts: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly features_into_frames: (a: number) => [number, number];
    readonly features_samples: (a: number) => number;
    readonly features_take_levels: (a: number) => [number, number];
    readonly preparedspeech_available: (a: number) => number;
    readonly segment_take_candidates: (a: number) => [number, number];
    readonly segment_take_substitutions: (a: number) => [number, number];
    readonly speakerengine_analyze: (a: number, b: number, c: number, d: number) => any;
    readonly speakerengine_backend: (a: number) => [number, number];
    readonly speakerengine_capacity: (a: number) => number;
    readonly speakerengine_fallback: (a: number) => [number, number];
    readonly speakerengine_load: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => any;
    readonly speakerengine_prepare_gpu: (a: number, b: number) => any;
    readonly speakerwindows_into_vectors: (a: number) => [number, number];
    readonly speakerwindows_take_activity: (a: number) => [number, number];
    readonly speakerwindows_take_support: (a: number) => [number, number];
    readonly tinyasr_backend: (a: number) => [number, number];
    readonly tinyasr_encode: (a: number, b: number) => any;
    readonly tinyasr_fallback: (a: number) => [number, number];
    readonly tinyasr_load: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => any;
    readonly tinyasr_prepare_gpu: (a: number, b: number) => any;
    readonly tinyasr_prepare_search: (a: number, b: number, c: number) => any;
    readonly tinyasr_recognize: (a: number, b: number, c: number, d: number) => any;
    readonly tinyasr_set_live: (a: number, b: number) => void;
    readonly tinyasr_take_decoder: (a: number) => [number, number, number];
    readonly tinyasr_take_pending: (a: number) => [number, number];
    readonly tokendecoder_alternatives: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly tokendecoder_configure: (a: number, b: number, c: number, d: number) => [number, number];
    readonly tokendecoder_decode: (a: number, b: number) => [number, number, number, number];
    readonly tokendecoder_decode_projection: (a: number, b: number, c: number) => [number, number, number, number];
    readonly tokendecoder_set_live: (a: number, b: number) => void;
    readonly tokendecoder_take_candidates: (a: number) => [number, number];
    readonly tokendecoder_take_frames: (a: number) => [number, number];
    readonly tokendecoder_take_margins: (a: number) => [number, number];
    readonly tokendecoder_take_substitutions: (a: number) => [number, number];
    readonly __wbg_jspi_task_poll: (a: number) => void;
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke___js_sys_ec62e739d583dea8___Function_fn_wasm_bindgen_91adc682b0df836d___JsValue_____wasm_bindgen_91adc682b0df836d___sys__Undefined___js_sys_ec62e739d583dea8___Function_fn_wasm_bindgen_91adc682b0df836d___JsValue_____wasm_bindgen_91adc682b0df836d___sys__Undefined_______true_: (a: number, b: number, c: any, d: any) => void;
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke___wasm_bindgen_91adc682b0df836d___JsValue__core_6a51abefd5362b2___result__Result_____wasm_bindgen_91adc682b0df836d___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke___wasm_bindgen_91adc682b0df836d___sys__JsNullable_wgpu_38d82070adc4faa5___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_6a51abefd5362b2___result__Result_____wasm_bindgen_91adc682b0df836d___JsError___true_: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke___wasm_bindgen_91adc682b0df836d___sys__JsNullable_wgpu_38d82070adc4faa5___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_6a51abefd5362b2___result__Result_____wasm_bindgen_91adc682b0df836d___JsError___true__77: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke___wasm_bindgen_91adc682b0df836d___sys__JsNullable_wgpu_38d82070adc4faa5___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_6a51abefd5362b2___result__Result_____wasm_bindgen_91adc682b0df836d___JsError___true__78: (a: number, b: number, c: any) => [number, number];
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke___wgpu_38d82070adc4faa5___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true_: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke___wgpu_38d82070adc4faa5___backend__webgpu__webgpu_sys__gen_GpuDeviceLostInfo__GpuDeviceLostInfo______true__76: (a: number, b: number, c: any) => void;
    readonly wasm_bindgen_91adc682b0df836d___convert__closures_____invoke_______true_: (a: number, b: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_destroy_closure: (a: number, b: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
