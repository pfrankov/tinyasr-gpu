//! Pack independent, different-length sequences into one submission. The
//! convolutional front end has the largest activations but only 10–11 steps.
//! Run it once per input in shared scratch. Keep each embedding alive until
//! the much longer stack consumes it. Store matching tensors back to back
//! so a single matrix multiply can use rows from several sequences.
use super::{Dispatch, Plan};
use crate::graph::Op;

pub(super) const LANES: usize = 12;
pub(super) const STRIDE: usize = 64 * LANES;
const _: () = assert!(STRIDE.is_multiple_of(256));

pub(super) struct Kernel {
    pub name: &'static str,
    pub groups: [u32; 3],
}

pub(super) struct Batch {
    pub program: Vec<Kernel>,
    pub uniforms: Vec<u8>,
    pub size: usize,
    pub outputs: Vec<(usize, usize)>,
}

struct Lane<'a> {
    plan: &'a Plan,
    input: usize,
    link: usize,
    front: Vec<usize>,
    body: Vec<usize>,
}

fn reserve(end: &mut usize, len: usize) -> usize {
    let offset = *end;
    *end += len;
    offset
}

fn place(slots: &mut [usize], end: &mut usize) {
    for n in slots {
        *n = reserve(end, *n);
    }
}

impl<'a> Lane<'a> {
    fn new(plan: &'a Plan, end: &mut usize) -> Self {
        let input = reserve(end, plan.steps[0].x.len());
        let mut front = vec![0; plan.sizes.len()];
        let mut body = front.clone();
        // The first convolution reads input directly. No im2col storage.
        for (i, s) in plan.steps.iter().enumerate().skip(1) {
            let slots = if i + 1 < plan.front_end {
                &mut front
            } else {
                &mut body
            };
            slots[s.out.id] = slots[s.out.id].max(s.out.len());
        }
        Self {
            plan,
            input,
            link: plan.steps[plan.front_end - 1].out.id,
            front,
            body,
        }
    }
}

impl Batch {
    // The first patch and projection are fused. Repeat the resulting
    // front end per sequence, then dispatch the shared stack once.
    pub fn slots(template: &Plan, count: usize) -> usize {
        (template.front_end - 1) * count + (template.steps.len() - template.front_end)
    }

    // Size the queue from an entire 16 s window, regardless of the first file.
    pub fn capacity(template: &Plan, bytes: u64) -> usize {
        let mut input = 0;
        let lane = Lane::new(template, &mut input);
        let link = lane.body[lane.link];
        let front: usize = lane.front.iter().sum();
        let body: usize = lane.body.iter().sum();
        let limit = (bytes / 4) as usize;
        (1..=LANES)
            .rev()
            .find(|&n| (input + link) * n + front.max((body - link) * n) <= limit)
            .unwrap_or(1)
    }

    pub fn new(plans: &[Plan]) -> Self {
        let count = plans.len();
        let template = &plans[0];
        let split = template.front_end;
        let n = Self::slots(template, count);
        let mut batch = Self {
            program: Vec::with_capacity(n),
            uniforms: vec![0; n * STRIDE],
            size: 0,
            outputs: Vec::with_capacity(count),
        };
        let mut end = 0;
        let mut lanes: Vec<_> = plans.iter().map(|p| Lane::new(p, &mut end)).collect();
        // Each slot has a fixed base and enough space for its largest use.
        // Give the front-end outputs their own space beside the shared
        // scratch, as they must all survive until the stack starts.
        let link = lanes[0].link;
        let mut bases = vec![0; template.sizes.len()];
        for lane in &lanes {
            for (size, &n) in bases.iter_mut().zip(&lane.body) {
                *size += n;
            }
        }
        let link_start = reserve(&mut end, bases[link]);
        bases[link] = 0;
        let shared = end;
        place(&mut bases, &mut end);
        bases[link] = link_start;
        let mut next = link_start;
        for lane in &mut lanes {
            lane.body[link] = reserve(&mut next, lane.plan.steps[split - 1].out.len());
            let mut front_end = shared;
            place(&mut lane.front, &mut front_end);
            batch.size = batch.size.max(front_end);
            for (i, step) in lane.plan.steps[..split].iter().enumerate().skip(1) {
                let mut op = step.dispatch(&lane.front);
                if i == 1 {
                    // One channel, 3×3 kernel, unit stride and a single
                    // frequency pad on each side in either architecture.
                    debug_assert!(matches!(
                        lane.plan.steps[0].op,
                        Op::Patches {
                            cin: 1,
                            step_t: 1,
                            step_f: 1,
                            pad: 1,
                            ..
                        }
                    ));
                    debug_assert!(matches!(step.op, Op::Linear { .. }));
                    op.name = "input_conv";
                    op.groups = (step.out.len().div_ceil(256) as u32, 1);
                    op.params[0] = lane.input as u32;
                    op.params[6] = lane.plan.steps[0].x.cols as u32;
                }
                if i + 1 == split {
                    op.params[3] = lane.body[lane.link] as u32;
                }
                batch.add(std::iter::once(op));
            }
        }
        batch.size = batch.size.max(end);
        for i in split..template.steps.len() {
            let mut step = template.steps[i];
            let mut next = bases[step.out.id];
            for lane in &mut lanes {
                let out = lane.plan.steps[i].out;
                lane.body[out.id] = reserve(&mut next, out.len());
            }
            if matches!(
                step.op,
                Op::Linear { .. }
                    | Op::Gate { .. }
                    | Op::Norm { .. }
                    | Op::Resize
                    | Op::Scaled { .. }
                    | Op::Energy
                    | Op::Rms {
                        trim_padding: false,
                        ..
                    }
                    | Op::Bypass { factor: 1, .. }
                    | Op::Concat
            ) {
                // Per-row operations see one contiguous input and output.
                // Keep independent bounds for any operation that may trim,
                // pad or read across time, including the final Zapformer RMS.
                step.out.rows = (next - bases[step.out.id]) / step.out.cols;
                step.x.rows = step.out.rows;
                batch.add(std::iter::once(step.dispatch(&bases)));
                continue;
            }
            batch.add(
                lanes
                    .iter()
                    .map(|lane| lane.plan.steps[i].dispatch(&lane.body)),
            );
        }
        for lane in &lanes {
            let output = lane.plan.output();
            batch.outputs.push((lane.body[output.id], output.len()));
        }
        batch
    }

    fn add(&mut self, ops: impl Iterator<Item = Dispatch>) {
        let mut kernel = Kernel {
            name: "",
            groups: [0; 3],
        };
        let base = self.program.len() * STRIDE;
        for (z, op) in ops.enumerate() {
            debug_assert!(z == 0 || kernel.name == op.name);
            let offset = base + z * 64;
            self.uniforms[offset..offset + 64].copy_from_slice(bytemuck::cast_slice(&op.params));
            kernel.name = op.name;
            kernel.groups[0] = kernel.groups[0].max(op.groups.0);
            kernel.groups[1] = kernel.groups[1].max(op.groups.1);
            kernel.groups[2] += 1;
        }
        self.program.push(kernel);
    }
}
