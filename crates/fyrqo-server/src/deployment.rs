//! Bounded application checkpoints between authenticated peers. The caller owns fencing,
//! durable staging and transport authentication. An incomplete copy must be discarded.
use std::io::{self, Read, Write};

/// Wire metadata shared with the TypeScript deployment state helper.
#[derive(serde::Deserialize, serde::Serialize)]
pub struct Checkpoint {
    pub version: String,
    pub generation: u64,
    pub base: Option<u64>,
    pub sequence: u64,
    pub bytes: u64,
}

impl Checkpoint {
    /// Copy to private staging storage, never directly over live data. Call from a blocking worker.
    pub fn restore(
        &self,
        version: &str,
        generation: u64,
        previous: Option<u64>,
        max_bytes: u64,
        input: impl Read,
        stage: &mut impl Write,
    ) -> io::Result<()> {
        const MAX_SAFE: u64 = (1 << 53) - 1;
        if version.is_empty()
            || version != self.version
            || generation == 0
            || generation > MAX_SAFE
            || self.generation != generation
            || self.base != previous
            || self.sequence > MAX_SAFE
            || previous.is_some_and(|base| self.sequence < base)
            || max_bytes == 0
            || max_bytes > MAX_SAFE
            || self.bytes > max_bytes
        {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "incompatible deployment checkpoint"));
        }
        let mut limited = input.take(self.bytes);
        if io::copy(&mut limited, stage)? != self.bytes || limited.into_inner().read(&mut [0u8])? != 0 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "deployment checkpoint size mismatch"));
        }
        stage.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_length_and_continuity() {
        let frame = Checkpoint { version: "v1".into(), generation: 4, base: Some(5), sequence: 6, bytes: 2 };
        let mut private = Vec::new();
        frame.restore("v1", 4, Some(5), 5, &b"ab"[..], &mut private).unwrap();
        assert_eq!(private, b"ab");
        for invalid in [&b"a"[..], &b"aaa"[..]] {
            assert!(frame.restore("v1", 4, Some(5), 5, invalid, &mut io::sink()).is_err());
        }
        assert!(frame.restore("v1", 3, Some(5), 5, &b"ab"[..], &mut io::sink()).is_err());
    }
}
