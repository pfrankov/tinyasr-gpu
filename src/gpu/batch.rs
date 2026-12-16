//! Pack independent, different-length sequences into one submission. The
//! convolutional front end has the largest activations but only 10–11 steps.
//! Run it once per input in shared scratch. Keep each embedding alive until
//! the much longer stack consumes it, in parallel across the Z dimension.
use super::{Dispatch, Plan};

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
        for (i, s) in plan.steps.iter().enumerate() {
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
        let n = template.steps.len() + (count - 1) * split;
        let mut batch = Self {
            program: Vec::with_capacity(n),
            uniforms: vec![0; n * STRIDE],
            size: 0,
            outputs: Vec::with_capacity(count),
        };
        let mut end = 0;
        let mut lanes: Vec<_> = plans.iter().map(|p| Lane::new(p, &mut end)).collect();
        // Upload all features contiguously, then reserve one slot per
        // sequence crossing the boundary between the two phases.
        for lane in &mut lanes {
            let span = lane.body[lane.link];
            lane.body[lane.link] = reserve(&mut end, span);
        }
        let shared = end;
        for lane in &mut lanes {
            let mut front_end = shared;
            place(&mut lane.front, &mut front_end);
            batch.size = batch.size.max(front_end);
            let mut body_end = end;
            for (slot, n) in lane.body.iter_mut().enumerate() {
                if slot != lane.link {
                    *n = reserve(&mut body_end, *n);
                }
            }
            end = body_end;
            for (i, step) in lane.plan.steps[..split].iter().enumerate() {
                let mut op = step.dispatch(&lane.front);
                if i == 0 {
                    op.params[0] = lane.input as u32;
                }
                if i + 1 == split {
                    op.params[3] = lane.body[lane.link] as u32;
                }
                batch.add(std::iter::once(op));
            }
            let output = lane.plan.output();
            batch.outputs.push((lane.body[output.id], output.len()));
        }
        batch.size = batch.size.max(end);
        for i in split..template.steps.len() {
            batch.add(
                lanes
                    .iter()
                    .map(|lane| lane.plan.steps[i].dispatch(&lane.body)),
            );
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
