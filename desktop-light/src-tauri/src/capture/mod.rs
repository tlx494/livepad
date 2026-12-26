//! What is under the overlay, as a PNG of one rectangle. The picture exists
//! only in memory here: nothing is written and nothing but its size is logged.

#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod win;

#[cfg(target_os = "macos")]
pub use mac::{access, request_access};

use crate::geometry::{crop_rect, rect, size, Rect};
use crate::overlay::Display;
use crate::settings::CaptureMode;
use std::time::Duration;

#[derive(Clone, Debug, PartialEq)]
pub struct Job {
    /// the part wanted, in the overlay's CSS px
    pub rect: Rect,
    pub win: Rect,
    pub display: Display,
    /// the overlay's window: its window number on the Mac, its handle on Windows
    pub window: i64,
    pub mode: CaptureMode,
}

/// Pixels, 4 bytes each, red first, no gaps between the rows.
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// How long the screen needs to be drawn again without the overlay.
#[cfg(windows)]
pub const PROTECT_WAIT: Duration = Duration::from_millis(80);
pub const HIDE_WAIT: Duration = Duration::from_millis(150);

/// The wanted part in whole physical pixels of the display's own frame; None when nothing is left of it.
pub fn crop(job: &Job) -> Option<Rect> {
    let d = &job.display;
    let c = crop_rect(
        job.rect,
        job.win,
        d.bounds,
        d.scale,
        size(
            (d.bounds.width * d.scale).round(),
            (d.bounds.height * d.scale).round(),
        ),
    );
    (c.width >= 1.0 && c.height >= 1.0).then_some(c)
}

/// The same part in the screen's own coordinates: points on the Mac, physical pixels on Windows.
pub fn on_screen(job: &Job, crop: Rect, mac: bool) -> Rect {
    let (d, s) = (&job.display, job.display.scale);
    if mac {
        rect(
            d.bounds.x + crop.x / s,
            d.bounds.y + crop.y / s,
            crop.width / s,
            crop.height / s,
        )
    } else {
        rect(
            (d.bounds.x * s).round() + crop.x,
            (d.bounds.y * s).round() + crop.y,
            crop.width,
            crop.height,
        )
    }
}

pub fn png(p: &Picture) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut e = png::Encoder::new(&mut out, p.width, p.height);
    e.set_color(png::ColorType::Rgba);
    e.set_depth(png::BitDepth::Eight);
    e.set_compression(png::Compression::Fast);
    let mut w = e.write_header().ok()?;
    w.write_image_data(&p.rgba).ok()?;
    w.finish().ok()?;
    Some(out)
}

/// Takes the picture. `veil(true)` makes the overlay invisible for the way
/// that needs it, `veil(false)` brings it back. Not on the main thread.
pub fn take(job: &Job, veil: &dyn Fn(bool)) -> Option<Picture> {
    let c = crop(job)?;
    #[cfg(target_os = "macos")]
    return mac::take(job, c, veil);
    #[cfg(windows)]
    return win::take(job, c, veil);
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (c, veil);
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(scale: f64, x: f64) -> Job {
        Job {
            rect: rect(10.0, 20.0, 100.0, 50.0),
            win: rect(x + 200.0, 300.0, 480.0, 360.0),
            display: Display {
                id: "d".into(),
                work: rect(x, 25.0, 1440.0, 875.0),
                bounds: rect(x, 0.0, 1440.0, 900.0),
                scale,
            },
            window: 1,
            mode: CaptureMode::Protect,
        }
    }

    #[test]
    fn the_part_under_the_rectangle_at_every_scale() {
        for s in [1.0, 1.5, 2.0] {
            let j = job(s, 0.0);
            let c = crop(&j).unwrap();
            assert_eq!(
                c,
                rect(210.0 * s, 320.0 * s, 100.0 * s, 50.0 * s),
                "scale {s}"
            );
            assert_eq!(on_screen(&j, c, true), rect(210.0, 320.0, 100.0, 50.0));
            assert_eq!(on_screen(&j, c, false), c);
        }
    }

    #[test]
    fn on_a_second_display_the_frame_starts_at_that_display() {
        let j = job(2.0, 1440.0);
        let c = crop(&j).unwrap();
        assert_eq!((c.x, c.y), (420.0, 640.0));
        assert_eq!(on_screen(&j, c, true).x, 1650.0);
        assert_eq!(on_screen(&j, c, false).x, 2880.0 + 420.0);
    }

    #[test]
    fn nothing_left_of_it_is_no_picture() {
        let mut j = job(2.0, 0.0);
        j.rect = rect(0.0, 0.0, 0.0, 10.0);
        assert_eq!(crop(&j), None);
        j.rect = rect(5000.0, 0.0, 10.0, 10.0);
        assert_eq!(crop(&j), None);
    }

    #[test]
    fn png_bytes_hold_the_pixels() {
        let p = Picture {
            width: 2,
            height: 1,
            rgba: vec![255, 0, 0, 255, 0, 0, 255, 255],
        };
        let bytes = png(&p).unwrap();
        let mut r = png::Decoder::new(std::io::Cursor::new(&bytes))
            .read_info()
            .unwrap();
        let mut buf = vec![0; r.output_buffer_size().unwrap()];
        let i = r.next_frame(&mut buf).unwrap();
        assert_eq!((i.width, i.height, &buf[..8]), (2, 1, &p.rgba[..]));
    }
}
