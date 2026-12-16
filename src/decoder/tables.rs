//! Decoder parameters for the WebGPU token search. Keep input components
//! in groups of four in the same order as the SIMD dot products. Neighbouring
//! GPU lanes then read neighbouring output rows. No precision conversion.
use super::{D, Decoded, Decoder};

pub(crate) const MAX_FRAMES: usize = crate::weights::MAX_TIME / 2;
pub(crate) const TOKEN_STRIDE: usize = MAX_FRAMES * 5 + 1;

#[derive(Default)]
pub(crate) struct Tables {
    pub data: Vec<f32>,
    pub offsets: [u32; 24],
}

impl Tables {
    fn vector(&mut self, values: &[f32]) -> u32 {
        let start = self.data.len();
        self.data.extend_from_slice(values);
        self.data.resize(self.data.len().next_multiple_of(4), 0.);
        start as u32
    }

    fn matrix(&mut self, rows: &[f32], width: usize) -> u32 {
        let start = self.data.len();
        let height = rows.len() / width;
        self.data.resize(start + rows.len(), 0.);
        for (r, row) in rows.chunks_exact(width).enumerate() {
            for (i, block) in row.as_chunks::<4>().0.iter().enumerate() {
                let offset = start + 4 * (i * height + r);
                self.data[offset..offset + 4].copy_from_slice(block);
            }
        }
        start as u32
    }
}

impl Decoder {
    pub(crate) fn tables(&self) -> Tables {
        let mut table = Tables::default();
        let mut offsets = [0u32; 24];
        // See Layout in decoder.wgsl. All offsets are measured in f32.
        offsets[0] = self.ids.len() as u32;
        offsets[1] = table.matrix(&self.logits.rows, D);
        if let Some(d) = &self.durations {
            offsets[2] = table.matrix(&d.rows, D);
            offsets[7] = table.vector(&d.bias);
        }
        if let Some(rnn) = &self.lstm {
            offsets[3] = table.matrix(&rnn.recurrent, D);
            offsets[4] = table.matrix(&rnn.projection.rows, D);
            offsets[8] = table.vector(&rnn.projection.bias);
            offsets[13] = table.matrix(&rnn.input.rows, D);
            offsets[14] = table.vector(&rnn.input.bias);
            offsets[15] = 1;
        }
        offsets[5] = table.matrix(&self.decoder.rows, D);
        offsets[6] = table.vector(&self.logits.bias);
        offsets[9] = table.vector(&self.decoder.bias);
        offsets[10] = table.vector(&self.conv);
        offsets[11] = table.vector(self.language.as_deref().unwrap_or(&[0.; D]));
        offsets[12] = table.data.len() as u32;
        let embeddings = self.embedding.as_chunks::<D>().0;
        for &id in &self.ids {
            table.data.extend_from_slice(&embeddings[id]);
        }
        if let Some(conv) = &self.conv2 {
            offsets[15] = 2;
            offsets[16] = table.vector(&conv.weights);
            offsets[17] = table.vector(&conv.bias);
            offsets[18] = table.matrix(&conv.input.rows, D);
            offsets[19] = table.vector(&conv.input.bias);
            offsets[20] = table.matrix(&conv.output.rows, D / 2);
            offsets[21] = table.vector(&conv.output.bias);
            offsets[22] = table.vector(&[conv.gate]);
        }
        debug_assert_eq!(self.durations.is_some(), offsets[15] != 0);
        table.offsets = offsets;
        table
    }

    pub(crate) fn render(&self, records: &[u32], frames: usize) -> Result<Decoded, String> {
        let mut out = Decoded::default();
        let mut previous = 0;
        // A zero sentinel means the GPU did not finish. An empty, completely
        // processed recording has a one and emits no tokens.
        let used = records[0] as usize;
        if used == 0 || used > records.len() || used > frames * 5 + 1 {
            return Err("Incomplete GPU token search".into());
        }
        for &packed in &records[1..used] {
            let k = (packed & 0xffff) as usize;
            let t = (packed >> 16) as usize;
            if k == 0 || k >= self.ids.len() || t >= frames || t < previous {
                return Err("Invalid GPU token or time".into());
            }
            let id = self.ids[k];
            out.append(id, &self.pieces[id], t);
            previous = t;
        }
        Ok(out.finish())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::decoder::Matrix;

    fn model() -> Decoder {
        let mut pieces = vec![String::new(); 13];
        pieces[4] = "▁тест".into();
        pieces[8] = "🌙".into();
        let matrix = |rows: usize| Matrix {
            rows: (0..rows * D).map(|i| i as f32).collect(),
            bias: vec![0.; rows],
        };
        Decoder {
            pieces,
            ids: vec![0, 4, 8, 12],
            embedding: (0..13 * D).map(|i| i as f32).collect(),
            conv: vec![0.; D * 8],
            conv2: None,
            lstm: None,
            language: None,
            decoder: matrix(D),
            logits: matrix(4),
            durations: None,
        }
    }

    #[test]
    fn tables_keep_selected_embedding_ids_and_dot_product_order() {
        let d = model();
        let t = d.tables();
        assert_eq!(t.offsets[0], 4);
        assert_eq!(t.offsets[15], 0);
        for r in 0..4 {
            for k in 0..D {
                let loc = t.offsets[1] as usize + ((k / 4) * 4 + r) * 4 + k % 4;
                assert_eq!(t.data[loc], d.logits.rows[r * D + k]);
                let embed = t.offsets[12] as usize + r * D + k;
                assert_eq!(t.data[embed], d.embedding[d.ids[r] * D + k]);
            }
        }
    }
    #[test]
    fn token_readback_enforces_bounds_and_preserves_utf16_frames() {
        let d = model();
        let s = d.render(&[4, 1, (3 << 16) | 3, (4 << 16) | 2], 5).unwrap();
        assert_eq!(s.text, "тест🌙");
        assert_eq!(s.frames, [0, 0, 0, 0, 4, 4]);
        assert_eq!(d.render(&[1, 100], 1).unwrap().text, "");
        assert!(d.render(&[0; TOKEN_STRIDE], MAX_FRAMES).is_err());
        assert!(d.render(&[3, 1], 4).is_err());
        assert!(d.render(&[2, 0], 4).is_err());
        assert!(d.render(&[2, 4], 4).is_err());
        assert!(d.render(&[2, (4 << 16) | 2], 4).is_err());
        assert!(d.render(&[3, (2 << 16) | 1, 2], 4).is_err());
    }
}
