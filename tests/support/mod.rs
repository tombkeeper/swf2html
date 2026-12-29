//! Small deterministic inputs for the two CLIs. No player or executable code.
use swf::{AudioCompression, Compression, Header, Sound, SoundFormat, SoundStreamHead, Tag, Twips};

// Read the actual embedded data instead of searching only the outer HTML.
#[allow(dead_code)]
pub fn scene_json(page: &str) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::Read;

    let (head, tail) = page.split_once(r#" id="movie">"#).unwrap();
    let data = tail.split_once("</script>").unwrap().0;
    if head.ends_with(r#"<script type="application/json""#) {
        return data.to_owned();
    }
    assert!(head.ends_with(r#"<script type="application/gzip""#));
    let bytes = STANDARD.decode(data).unwrap();
    let mut json = String::new();
    flate2::read::GzDecoder::new(&bytes[..])
        .read_to_string(&mut json)
        .unwrap();
    json
}

pub fn projector(movie: &[u8]) -> Vec<u8> {
    // Minimal PE markers. A stray SWF signature in the stub must be ignored.
    let mut bytes = vec![0; 256];
    bytes[..2].copy_from_slice(b"MZ");
    bytes[60..64].copy_from_slice(&64u32.to_le_bytes());
    bytes[64..68].copy_from_slice(b"PE\0\0");
    bytes[144..147].copy_from_slice(b"FWS");
    bytes.extend_from_slice(movie);
    bytes.extend_from_slice(&[0x56, 0x34, 0x12, 0xfa]);
    bytes.extend_from_slice(&(movie.len() as u32).to_le_bytes());
    bytes
}

// Synthetic MPEG frame with zeroed side information. This tests byte transport,
// not decoding. The two stream blocks are separated by a silent frame.
pub fn audio_frame() -> [u8; 104] {
    let mut frame = [0; 104];
    frame[..4].copy_from_slice(&[0xff, 0xe3, 0x20, 0xc0]);
    frame
}

pub fn movie(compression: Compression) -> Vec<u8> {
    let mut header = Header::default_with_swf_version(13);
    header.compression = compression;
    header.stage_size = swf::Rectangle::ZERO;
    header.frame_rate = swf::Fixed8::from_f32(11025.0 / 576.0);
    header.stage_size.x_max = Twips::from_pixels(320.0);
    header.stage_size.y_max = Twips::from_pixels(180.0);
    header.num_frames = 3;
    let format = SoundFormat {
        compression: AudioCompression::Mp3,
        sample_rate: 11025,
        is_16_bit: true,
        is_stereo: false,
    };
    let mut block = 576u16.to_le_bytes().to_vec();
    block.extend_from_slice(&0i16.to_le_bytes());
    block.extend_from_slice(&audio_frame());
    let tags = [
        Tag::DefineSound(Box::new(Sound {
            id: 1,
            format: format.clone(),
            num_samples: 576,
            data: &block[2..],
        })),
        Tag::SoundStreamHead(Box::new(SoundStreamHead {
            playback_format: format.clone(),
            stream_format: format,
            num_samples_per_block: 576,
            latency_seek: 0,
        })),
        Tag::SoundStreamBlock(&block),
        Tag::ShowFrame,
        Tag::ShowFrame,
        Tag::SoundStreamBlock(&block),
        Tag::ShowFrame,
    ];
    let mut bytes = Vec::new();
    swf::write_swf(&header, &tags, &mut bytes).unwrap();
    bytes
}
