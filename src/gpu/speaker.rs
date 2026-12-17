//! The same bounded upload, dynamic uniforms and readback as the ASR
//! encoder. A whole batch is a single flat input and a single GPU pass.
use super::{Batch, Gpu, Program, STRIDE, batch::Kernel, error_scopes};
use crate::{
    graph::Plan,
    speaker::{
        FRAMES,
        model::{Op, panel_width},
    },
};

pub(super) const KERNELS: [&str; 9] = [
    "project",
    "pool_norm",
    "recurrent",
    "depth",
    "average",
    "excite",
    "moments",
    "attention",
    "weighted",
];
const MAX_CLIPS: usize = 32;
const MAX_STEPS: usize = 64;

fn batch(plan: &Plan<Op>, count: usize) -> Batch {
    let mut size = 0;
    let offsets: Vec<usize> = plan
        .sizes
        .iter()
        .map(|&n| {
            let at = size;
            size += n * count;
            at
        })
        .collect();
    let mut program = Vec::with_capacity(plan.steps.len());
    let mut uniforms = vec![0; plan.steps.len() * STRIDE];
    for (i, s) in plan.steps.iter().enumerate() {
        let (m, n) = (s.out.rows, s.out.cols);
        let mut params = [0u32; 16];
        params[..8].copy_from_slice(
            &[
                offsets[s.x.id],
                offsets[s.y.id],
                offsets[s.z.id],
                offsets[s.out.id],
                m,
                n,
                s.x.rows,
                s.x.cols,
            ]
            .map(|v| v as u32),
        );
        let mut args = |a: &[usize]| {
            for (d, v) in params[8..].iter_mut().zip(a) {
                *d = *v as u32;
            }
        };
        let mut groups = [(m * n).div_ceil(256), count, 1];
        let name = match s.op {
            Op::Matrix {
                w,
                b,
                k,
                stride,
                act,
            } => {
                args(&[w, b, k, stride, act as usize, panel_width(n)]);
                groups = [n.div_ceil(32), (m * count).div_ceil(64), 1];
                "project"
            }
            Op::PoolNorm {
                gain,
                bias,
                absolute,
            } => {
                args(&[gain, bias, absolute as usize]);
                groups = [n / 4, count, 1];
                "pool_norm"
            }
            Op::Recurrent { w } => {
                args(&[w]);
                groups = [2, count, 1];
                "recurrent"
            }
            Op::Depth { w, taps } => {
                args(&[w, taps]);
                "depth"
            }
            Op::Excite => {
                args(&[s.z.rows]);
                "excite"
            }
            Op::Attention { gain, bias } => {
                args(&[gain, bias]);
                "attention"
            }
            Op::Average => "average",
            Op::Moments => "moments",
            Op::Weighted => "weighted",
        };
        params[15] = count as u32;
        uniforms[i * STRIDE..i * STRIDE + 64].copy_from_slice(bytemuck::cast_slice(&params));
        program.push(Kernel {
            name,
            groups: groups.map(|v| v as u32),
        });
    }
    let out = plan.output();
    Batch {
        program,
        uniforms,
        size,
        outputs: vec![(offsets[out.id], out.len() * count)],
    }
}

impl Gpu {
    pub async fn speaker(weights: &[f32], preference: &str) -> Result<Self, String> {
        Self::create(
            preference,
            "Speaker analysis",
            include_str!("../speaker.wgsl"),
            bytemuck::cast_slice(weights),
            |_| Program {
                capacity: 1,
                slots: MAX_STEPS,
                kernels: KERNELS.into_iter().collect(),
                output_bytes: MAX_CLIPS * FRAMES * 8 * 4,
            },
        )
        .await
    }
    pub fn speaker_limit(&self, plan: &Plan<Op>) -> usize {
        let bytes = self.device.limits().max_storage_buffer_binding_size as usize;
        MAX_CLIPS.min(bytes / (plan.sizes.iter().sum::<usize>() * 4))
    }
    pub async fn infer_speakers(
        &mut self,
        plan: &Plan<Op>,
        data: &[f32],
        count: usize,
    ) -> Result<Vec<f32>, String> {
        if count == 0
            || count > self.speaker_limit(plan)
            || plan.steps.len() > MAX_STEPS
            || plan.steps[0].x.len() * count != data.len()
        {
            return Err("Invalid speaker batch".into());
        }
        let scopes = error_scopes(&self.device);
        let batch = batch(plan, count);
        self.workspace(batch.size)?;
        let bytes = self.submit(&batch, &[data], &self.readback, 0, None)?;
        let out = self.download::<f32>(bytes, scopes).await?;
        if out.iter().any(|v| !v.is_finite()) || out.iter().all(|v| *v == 0.) {
            return Err("Invalid speaker scores from GPU".into());
        }
        Ok(out)
    }
}
