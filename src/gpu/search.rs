//! Keep the encoder projection in device memory. One readback contains
//! compact token IDs and frame numbers for the entire group of windows.
use super::{Batch, Gpu, Plan, Usage, check, error_scopes, make_buffer, tune, w};
use crate::{
    decoder::{
        Decoded, Decoder,
        tables::{MAX_FRAMES, TOKEN_STRIDE},
    },
    fbank,
};

const WIDTH: usize = 512;
const SEARCH_STEPS: usize = 96;
// Four cursor fields, six token IDs, alignment, hidden/cell/prediction rows.
const STATE_BYTES: usize = (12 + 3 * WIDTH) * 4;
const MAX_WINDOWS: usize = 96;
// A shared mapping buffer also serves a single 16 s encoder result.
const _: () =
    assert!(MAX_WINDOWS * TOKEN_STRIDE * 4 + tune::BYTES as usize <= (MAX_FRAMES - 2) * WIDTH * 4);

pub(super) struct Search {
    pipeline: w::ComputePipeline,
    binding: w::BindGroup,
    projections: w::Buffer,
    spans: w::Buffer,
    output: w::Buffer,
    sequences: w::Buffer,
    width: usize,
    steps_per_frame: usize,
}

fn storage(device: &w::Device, name: &str, size: usize, usage: Usage) -> w::Buffer {
    make_buffer(device, name, size as u64, Usage::STORAGE | usage)
}

impl Search {
    fn new(gpu: &Gpu, decoder: &Decoder, width: usize) -> Result<Self, String> {
        let device = &gpu.device;
        let queue = &gpu.queue;
        let tables = decoder.tables();
        let vocab = tables.offsets[0] as usize;
        let kind = tables.offsets[15];
        let params = make_buffer(
            device,
            "Token model layout",
            96,
            Usage::UNIFORM | Usage::COPY_DST,
        );
        queue.write_buffer(&params, 0, bytemuck::cast_slice(&tables.offsets));
        let bytes: &[u8] = bytemuck::cast_slice(&tables.data);
        let gates = if kind == 1 { vocab * 2048 * 4 } else { 4 };
        if bytes.len().max(gates) > device.limits().max_storage_buffer_binding_size as usize {
            return Err("GPU binding too small for token search".into());
        }
        let weights = storage(device, "Token model", bytes.len(), Usage::COPY_DST);
        for (i, src) in bytes.chunks(4 << 20).enumerate() {
            queue.write_buffer(&weights, (i * (4 << 20)) as u64, src);
        }
        let projections = storage(
            device,
            "Encoded windows",
            width * MAX_FRAMES * WIDTH * 4,
            Usage::COPY_DST,
        );
        let spans = storage(device, "Frame ranges", width * 8, Usage::COPY_DST);
        let output = storage(
            device,
            "Token and frame",
            width * TOKEN_STRIDE * 4,
            Usage::COPY_SRC,
        );
        let initial = storage(device, "Token gates", gates, Usage::empty());
        let sequences = storage(
            device,
            "Decoder state",
            width * STATE_BYTES,
            Usage::COPY_DST,
        );
        let shader = device.create_shader_module(w::ShaderModuleDescriptor {
            label: Some("TinyASR token search"),
            source: w::ShaderSource::Wgsl(include_str!("../decoder.wgsl").into()),
        });
        let pipeline_for = |name| {
            device.create_compute_pipeline(&w::ComputePipelineDescriptor {
                label: Some(name),
                layout: None,
                module: &shader,
                entry_point: Some(name),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        let buffers = [
            &weights,
            &projections,
            &spans,
            &output,
            &initial,
            &params,
            &sequences,
        ];
        let group = |pipeline: &w::ComputePipeline, slots: &[u32]| {
            let entries: Vec<_> = slots
                .iter()
                .map(|&binding| w::BindGroupEntry {
                    binding,
                    resource: buffers[binding as usize].as_entire_binding(),
                })
                .collect();
            device.create_bind_group(&w::BindGroupDescriptor {
                label: None,
                layout: &pipeline.get_bind_group_layout(0),
                entries: &entries,
            })
        };
        let pipeline = pipeline_for("search");
        let binding = group(&pipeline, &[0, 1, 2, 3, 4, 5, 6]);
        if kind == 1 {
            let prepare = pipeline_for("prepare");
            let bind = group(&prepare, &[0, 4, 5]);
            let mut commands = device.create_command_encoder(&Default::default());
            {
                let mut pass = commands.begin_compute_pass(&Default::default());
                pass.set_pipeline(&prepare);
                pass.set_bind_group(0, &bind, &[]);
                pass.dispatch_workgroups(8, vocab as u32, 1);
            }
            queue.submit([commands.finish()]);
        } else {
            queue.submit([]);
        }
        Ok(Self {
            pipeline,
            binding,
            projections,
            spans,
            output,
            sequences,
            width,
            steps_per_frame: if kind == 0 { 3 } else { 5 },
        })
    }

    fn run(&self, gpu: &Gpu, spans: &[[u32; 2]], trial: Option<&tune::Trial>) -> u64 {
        let n = spans.len();
        let longest = spans.iter().map(|s| s[1]).max().unwrap() as usize;
        let blocks = (longest * self.steps_per_frame).div_ceil(SEARCH_STEPS);
        let bytes = (n * TOKEN_STRIDE * 4) as u64;
        gpu.queue
            .write_buffer(&self.spans, 0, bytemuck::cast_slice(spans));
        let mut commands = gpu.device.create_command_encoder(&Default::default());
        commands.clear_buffer(&self.sequences, 0, Some((n * STATE_BYTES) as u64));
        {
            let mut pass = commands.begin_compute_pass(&Default::default());
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.binding, &[]);
            for _ in 0..blocks {
                pass.dispatch_workgroups(n as u32, 1, 1);
            }
        }
        commands.copy_buffer_to_buffer(&self.output, 0, &gpu.readback, 0, bytes);
        if let Some(trial) = trial {
            trial.resolve(&mut commands, &gpu.readback, bytes);
        }
        gpu.queue.submit([commands.finish()]);
        bytes
    }
}

impl Gpu {
    pub async fn prepare_search(
        &mut self,
        decoder: &Decoder,
        limit: usize,
    ) -> Result<usize, String> {
        if let Some(search) = &self.search {
            return Ok(search.width);
        }
        let scopes = error_scopes(&self.device);
        // Restrict the activation arena as well as the token queue.
        self.capacity = self.capacity.min(limit.clamp(8, MAX_WINDOWS) / 8);
        let width = self.capacity * 8;
        let search = Search::new(self, decoder, width)?;
        check(scopes).await?;
        super::ready(&self.queue).await?;
        if let Some(e) = self.fault.lock().unwrap().clone() {
            return Err(e);
        }
        self.search = Some(search);
        Ok(width)
    }

    pub async fn recognize(
        &mut self,
        template: &Plan,
        decoder: &Decoder,
        features: &[&[f32]],
    ) -> Result<Vec<Decoded>, String> {
        let search = self.search.as_ref().ok_or("Token search not initialized")?;
        if features.is_empty() || features.len() > search.width {
            return Err("Invalid search batch".into());
        }
        let dst = search.projections.clone();
        let scopes = error_scopes(&self.device);
        // Similar lengths keep the workgroups busy. The search reads the
        // compact projections in the original order via this offset table.
        let mut spans = vec![[0u32; 2]; features.len()];
        let mut sorted: Vec<_> = (0..features.len()).collect();
        sorted.sort_unstable_by_key(|&i| features[i].len());
        let trial = (self.pipelines.contains_key("staged")
            && sorted.len() >= self.capacity * tune::GROUPS)
            .then(|| {
                tune::balance(&mut sorted, self.capacity);
                tune::Trial::new(&self.device)
            });
        // Plan before allocating. Resizing after each submit could keep
        // several large workspaces alive while the GPU drains its queue.
        let mut largest = 0;
        let mut offset = 0;
        let mut groups = Vec::with_capacity(sorted.len().div_ceil(self.capacity));
        for group in sorted.chunks(self.capacity) {
            let inputs: Vec<_> = group.iter().map(|&i| features[i]).collect();
            let plans: Vec<_> = inputs
                .iter()
                .map(|x| template.window(x.len() / fbank::BINS))
                .collect();
            let batch = Batch::new(&plans);
            let start = offset;
            for (&i, &(_, len)) in group.iter().zip(&batch.outputs) {
                spans[i] = [offset as u32, (len / WIDTH) as u32];
                offset += len;
            }
            largest = largest.max(batch.size);
            groups.push((batch, inputs, (start * 4) as u64));
        }
        self.workspace(largest)?;
        for (i, (batch, inputs, start)) in groups.into_iter().enumerate() {
            let sample = trial
                .as_ref()
                .filter(|_| i < tune::GROUPS)
                .map(|t| (&t.queries, i as u32));
            self.submit(&batch, &inputs, &dst, start, sample)?;
        }
        let len = self
            .search
            .as_ref()
            .unwrap()
            .run(self, &spans, trial.as_ref());
        let bytes = if trial.is_some() {
            len + tune::BYTES
        } else {
            len
        };
        let result = self.download::<u32>(bytes, scopes).await?;
        let (result, times) = result.split_at(len as usize / 4);
        if trial.is_some() {
            let variant = self.pipelines.remove("staged").unwrap();
            if tune::prefer_staged(times) {
                self.pipelines.insert("linear", variant);
            }
        }
        spans
            .iter()
            .zip(result.as_chunks::<TOKEN_STRIDE>().0)
            .map(|(span, tokens)| decoder.render(tokens, span[1] as usize))
            .collect()
    }
}
