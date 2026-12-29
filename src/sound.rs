use anyhow::{ensure, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use swf::{AudioCompression, Sound, SoundFormat, SoundInfo};

pub fn cue(id: u16, info: &SoundInfo) -> Value {
    // SWF envelope positions and loop bounds are always in 44.1 kHz units.
    let env: Vec<_> = info
        .envelope
        .iter()
        .flatten()
        .map(|p| json!([p.sample, p.left_volume, p.right_volume]))
        .collect();
    json!({"id":id,"kind":info.event as u8,"start":info.in_sample.unwrap_or(0),
        "end":info.out_sample,"loops":info.num_loops,"env":env})
}

fn mp3_format(f: &SoundFormat) -> Result<u16> {
    ensure!(
        f.compression == AudioCompression::Mp3 && f.sample_rate > 0,
        "only MP3 is supported"
    );
    Ok(f.sample_rate)
}

fn encode(bytes: &[u8]) -> Result<String> {
    ensure!(
        bytes.len() > 3 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0,
        "invalid MP3 data"
    );
    Ok(STANDARD.encode(bytes))
}

pub fn sample(s: &Sound) -> Result<Value> {
    let rate = mp3_format(&s.format)?;
    ensure!(s.data.len() > 2, "truncated MP3");
    let seek = i16::from_le_bytes(s.data[..2].try_into()?);
    Ok(json!({"rate":rate, "seek":seek, "count":s.num_samples, "mp3":encode(&s.data[2..])?}))
}

// Blocks share the MP3 bit reservoir. Decode as a single elementary stream, with
// independent playback windows for the non-contiguous parts of the timeline.
#[derive(Default)]
pub struct Track {
    format: Option<SoundFormat>,
    bytes: Vec<u8>,
    samples: i64,
    // [first frame, exclusive end, exclusive PCM end]. The last block can
    // carry zero samples. Never let its duration bleed into the next window.
    windows: Vec<[i64; 3]>,
    offsets: Vec<Option<i64>>,
}
impl Track {
    pub fn header(&mut self, format: SoundFormat) -> Result<()> {
        ensure!(
            self.bytes.is_empty(),
            "multiple sound streams in one timeline"
        );
        self.format = Some(format);
        Ok(())
    }

    pub fn block(&mut self, frame: usize, bytes: &[u8]) -> Result<()> {
        let rate = mp3_format(
            self.format
                .as_ref()
                .ok_or_else(|| anyhow::anyhow!("missing stream header"))?,
        )?;
        ensure!(bytes.len() >= 4, "truncated stream block");
        let count = u16::from_le_bytes(bytes[0..2].try_into()?) as i64;
        let seek = i16::from_le_bytes(bytes[2..4].try_into()?) as i64;
        self.offsets.resize(frame + 1, None);
        if count > 0 {
            self.offsets[frame] = Some(self.samples + seek);
        }
        let frame = frame as i64;
        self.samples += count;
        if let Some(window) = self.windows.last_mut().filter(|w| w[1] == frame) {
            window[1] += 1;
            window[2] = self.samples;
        } else {
            self.windows.push([frame, frame + 1, self.samples]);
        }
        self.bytes.extend_from_slice(&bytes[4..]);
        ensure!(
            self.samples <= rate as i64 * 3600,
            "audio track exceeds one hour"
        );
        Ok(())
    }

    pub fn export(self) -> Result<Value> {
        if self.bytes.is_empty() {
            return Ok(Value::Null);
        }
        Ok(
            json!({"rate":self.format.unwrap().sample_rate, "windows":self.windows,
            "offsets":self.offsets, "mp3":encode(&self.bytes)?}),
        )
    }
}
