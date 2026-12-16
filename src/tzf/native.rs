//! On-demand native installer. Never overwrite a local file. The cache
//! becomes visible only after both checksums and lengths have been verified.
use super::{Checkpoint, MODELS, checkpoint};
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

pub fn packages() -> impl Iterator<Item = (&'static str, &'static [&'static str])> {
    MODELS.iter().map(|m| (m.name, m.codes))
}

fn checked(src: impl Read, size: usize, digest: &[u8; 32]) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::with_capacity(size);
    src.take(size as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() != size || Sha256::digest(&bytes).as_slice() != digest {
        return Err("TinyASR model size or SHA-256 mismatch".into());
    }
    Ok(bytes)
}

fn fetch(spec: &Checkpoint) -> Result<Vec<u8>, String> {
    let gz = &spec.archive;
    eprintln!("Downloading {}.gz ({} bytes)…", spec.name, gz.size);
    let client: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(180)))
        .max_redirects(0)
        .build()
        .into();
    let mut response = client.get(gz.url).call().map_err(|e| e.to_string())?;
    if response.status() != 200 {
        return Err(format!("Model download failed: {}", response.status()));
    }
    let archive = checked(response.body_mut().as_reader(), gz.size, &gz.digest)?;
    checked(GzDecoder::new(archive.as_slice()), spec.size, &spec.digest)
}

pub fn read_local(language: &str, path: &Path) -> Result<Vec<u8>, String> {
    let (model, _) = checkpoint(language)?;
    let file = File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    checked(file, model.size, &model.digest).map_err(|e| format!("{}: {e}", path.display()))
}

pub fn prepare(language: &str, cache: &Path) -> Result<(PathBuf, Vec<u8>), String> {
    let (model, _) = checkpoint(language)?;
    let path = cache.join(model.name);
    match File::open(&path) {
        Ok(f) => {
            let data = checked(f, model.size, &model.digest)
                .map_err(|e| format!("{}: {e}", path.display()))?;
            return Ok((path, data));
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{}: {e}", path.display())),
    }
    fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    let data = fetch(model)?;
    let mut temp = tempfile::NamedTempFile::new_in(cache).map_err(|e| e.to_string())?;
    temp.write_all(&data).map_err(|e| e.to_string())?;
    temp.persist_noclobber(&path).map_err(|e| e.to_string())?;
    Ok((path, data))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_download_rejects_wrong_size_and_digest() {
        let hash = Sha256::digest(b"abc").into();
        assert_eq!(checked(&b"abc"[..], 3, &hash).unwrap(), b"abc");
        for src in [b"ab".as_slice(), b"abcde", b"xyz"] {
            assert!(checked(src, 3, &hash).is_err());
        }
    }
}
