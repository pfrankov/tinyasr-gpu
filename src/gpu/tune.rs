//! Compare memory access patterns using the first four comparable groups
//! of real windows. Each recording is computed exactly once. The query set
//! is local to this batch and the timestamps share its result readback.
#[cfg(target_arch = "wasm32")]
use super::{Usage, make_buffer, w};

pub(super) const GROUPS: usize = 4;
#[cfg(target_arch = "wasm32")]
const COUNT: u32 = GROUPS as u32 * 2;
#[cfg(target_arch = "wasm32")]
pub(super) const BYTES: u64 = COUNT as u64 * 8;

#[cfg(target_arch = "wasm32")]
pub(super) struct Trial {
    pub queries: w::QuerySet,
    resolved: w::Buffer,
}

#[cfg(target_arch = "wasm32")]
impl Trial {
    pub fn new(device: &w::Device) -> Self {
        let queries = device.create_query_set(&w::QuerySetDescriptor {
            label: Some("Projection comparison"),
            ty: w::QueryType::Timestamp,
            count: COUNT,
        });
        let resolved = make_buffer(
            device,
            "Projection timings",
            BYTES,
            Usage::QUERY_RESOLVE | Usage::COPY_SRC,
        );
        Self { queries, resolved }
    }

    pub fn resolve(&self, commands: &mut w::CommandEncoder, dst: &w::Buffer, offset: u64) {
        commands.resolve_query_set(&self.queries, 0..COUNT, &self.resolved, 0);
        commands.copy_buffer_to_buffer(&self.resolved, 0, dst, offset, BYTES);
    }
}

// Interleave nearby lengths so the four groups have comparable longest
// windows and similar attention costs, including in a file with a short tail.
pub(super) fn balance(order: &mut [usize], width: usize) {
    let count = width * GROUPS;
    let src = order[..count].to_vec();
    for i in 0..width {
        for lane in 0..GROUPS {
            order[lane * width + i] =
                src[i * GROUPS + if i % 2 == 0 { lane } else { GROUPS - 1 - lane }];
        }
    }
}
pub(super) fn prefer_staged(raw: &[u32]) -> bool {
    let mut span = [0u64; GROUPS];
    for (time, words) in span.iter_mut().zip(raw.as_chunks::<4>().0) {
        let ticks = |lo: u32, hi: u32| (hi as u64) << 32 | lo as u64;
        *time = ticks(words[2], words[3]).saturating_sub(ticks(words[0], words[1]));
    }
    // Direct, staged, staged, direct. Ignore a missing/non-monotonic
    // timestamp and require a measurable win over the default path.
    let direct = span[0].min(span[3]);
    let staged = span[1].min(span[2]);
    staged > 0 && (staged as f64) < 0.97 * direct as f64
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn comparison_balances_lengths_and_preserves_the_tail() {
        let mut order: Vec<_> = (0..53).collect();
        balance(&mut order, 12);
        assert_eq!(&order[48..], &[48, 49, 50, 51, 52]);
        for group in order[..48].as_chunks::<12>().0 {
            assert_eq!(group.iter().sum::<usize>(), 282);
        }
        order.sort_unstable();
        assert_eq!(order, (0..53).collect::<Vec<_>>());
    }
    #[test]
    fn timestamps_require_valid_pairs_and_a_clear_improvement() {
        fn votes(durations: [u64; GROUPS]) -> bool {
            let mut raw = [0u32; GROUPS * 4];
            for (i, d) in durations.iter().enumerate() {
                let start = (1u64 << 32) - 20;
                let end = start + d;
                raw[i * 4..i * 4 + 4].copy_from_slice(&[
                    start as u32,
                    (start >> 32) as u32,
                    end as u32,
                    (end >> 32) as u32,
                ]);
            }
            prefer_staged(&raw)
        }
        assert!(votes([110, 90, 92, 100]));
        assert!(!votes([80, 95, 90, 85]));
        assert!(!votes([101, 98, 99, 100]));
        assert!(!votes([0, 10, 5, 100]));
        assert!(!votes([100, 0, 20, 100]));
        assert!(!prefer_staged(&[]));
    }
}
