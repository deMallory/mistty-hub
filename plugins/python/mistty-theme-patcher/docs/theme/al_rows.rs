//! The mistty-al rows: two grounds at three colour depths (mistty-al.md 3.1, 3.2).

use ratatui::style::Color;

use super::registry::{rgb, Theme};
use crate::ui::al::depth::{self, Depth};

/// The virtual name; it picks a real row from the resolved auto theme.
const VIRTUAL: &str = "mistty-al";

struct Tones {
    ground: Color,
    ink: Color,
    you: Color,
    secondary: Color,
    selection: Color,
}

const fn row(name: &'static str, dark: bool, t: Tones) -> Theme {
    Theme {
        name,
        dark,
        mistty: true,
        gothic: false,
        grok: true,
        background: t.ground,
        foreground: t.ink,
        primary: t.ink,
        accent: t.ink,
        secondary: t.secondary,
        warning: t.ink,
        error: t.ink,
        success: t.ink,
        text_success: t.ink,
        text_error: t.ink,
        surface: t.ground,
        popup_border: t.ink,
        selection_bg: t.selection,
        input_selection_bg: t.selection,
        block_cursor_bg: t.ink,
        block_cursor_fg: t.ground,
        input_cursor_bg: t.you,
        scrollbar: t.ink,
        scrollbar_bg: t.ground,
        panel: t.ground,
        panel_lighten_1: t.ground,
    }
}

const fn indexed(ground: u8, ink: u8, you: u8, secondary: u8, selection: u8) -> Tones {
    Tones {
        ground: Color::Indexed(ground),
        ink: Color::Indexed(ink),
        you: Color::Indexed(you),
        secondary: Color::Indexed(secondary),
        selection: Color::Indexed(selection),
    }
}

const fn standard(secondary: Color) -> Tones {
    Tones {
        ground: Color::Reset,
        ink: Color::Reset,
        you: Color::Magenta,
        secondary,
        selection: Color::Reset,
    }
}

pub(super) const MISTTY_AL_PAPER: Theme = row(
    "mistty-al-paper",
    false,
    Tones {
        ground: rgb(0xEFE3C6),
        ink: rgb(0x110C14),
        you: rgb(0xAE2C68),
        secondary: rgb(0x5D535F),
        selection: rgb(0xCE8797),
    },
);
pub(super) const MISTTY_AL_PIT: Theme = row(
    "mistty-al-pit",
    true,
    Tones {
        ground: rgb(0x110C14),
        ink: rgb(0xEFE3C6),
        you: rgb(0xE8559A),
        secondary: rgb(0x948A9C),
        selection: rgb(0x7C3056),
    },
);
pub(super) const MISTTY_AL_PAPER_256: Theme = row(
    "mistty-al-paper-256",
    false,
    indexed(223, 233, 125, 240, 174),
);
pub(super) const MISTTY_AL_PAPER_16: Theme =
    row("mistty-al-paper-16", false, standard(Color::DarkGray));
pub(super) const MISTTY_AL_PIT_256: Theme =
    row("mistty-al-pit-256", true, indexed(233, 223, 168, 246, 95));
pub(super) const MISTTY_AL_PIT_16: Theme = row("mistty-al-pit-16", true, standard(Color::DarkGray));

/// True for the 256- and 16-colour rows, which the picker never lists.
pub fn is_variant(name: &str) -> bool {
    name.starts_with("mistty-al-") && (name.ends_with("-256") || name.ends_with("-16"))
}

/// The row name an al name activates at `depth`; `mistty-al` follows the auto theme's ground.
/// `None` for any other name.
pub fn resolve(name: &str, depth: Depth, auto_dark: bool) -> Option<&'static str> {
    let pit = match name {
        VIRTUAL => auto_dark,
        "mistty-al-paper" => false,
        "mistty-al-pit" => true,
        _ => return None,
    };
    Some(match (pit, depth) {
        (false, Depth::TrueColor) => "mistty-al-paper",
        (false, Depth::Indexed256) => "mistty-al-paper-256",
        (false, Depth::Standard) => "mistty-al-paper-16",
        (true, Depth::TrueColor) => "mistty-al-pit",
        (true, Depth::Indexed256) => "mistty-al-pit-256",
        (true, Depth::Standard) => "mistty-al-pit-16",
    })
}

/// The picker row for `name`: `mistty-al` is the true-colour row of the auto theme's ground,
/// since the picker lists no virtual name. Any other name is its own row.
pub fn picker_row(name: &str) -> &str {
    resolve(name, Depth::TrueColor, super::registry::auto_dark()).unwrap_or(name)
}

/// The name to look up in `ALL` for `name`, with al names resolved at the process depth.
pub(super) fn activate(name: &str) -> &str {
    if !name.starts_with(VIRTUAL) {
        return name;
    }
    resolve(name, depth::current(), super::registry::auto_dark()).unwrap_or(name)
}

fn depth_of_active() -> Depth {
    let name = super::active().name;
    if name.ends_with("-256") {
        Depth::Indexed256
    } else if name.ends_with("-16") {
        Depth::Standard
    } else {
        Depth::TrueColor
    }
}

/// Mist (R2): pink on both grounds, `Theme` has no field for it. Referent: mistty-al.md 3.
pub fn mist() -> Color {
    match depth_of_active() {
        Depth::TrueColor => rgb(0xE8559A),
        Depth::Indexed256 => Color::Indexed(168),
        Depth::Standard => Color::Magenta,
    }
}

/// The Mistral M (R1): brand white on both grounds. Referent: mistty-al.md 3.
pub fn brand() -> Color {
    match depth_of_active() {
        Depth::TrueColor => rgb(0xFFFFFF),
        Depth::Indexed256 => Color::Indexed(231),
        Depth::Standard => Color::White,
    }
}

/// The hover step: how far the ground moves toward ink on hover (mistty-al.md 3).
const HOVER_STEP: f32 = 0.12;

/// The panel step: how far the work log's ground moves toward ink — heavier
/// than the hover's 12, per the owner's strong-ground ruling (al-navigation.md 7.4).
pub const PANEL_STEP: f32 = 0.24;

/// The hover ground: the ground stepped a little toward ink, so an interactive
/// element reads as lit without taking on a hue. Derived from the row's own
/// materials, so it stays harmonious at every depth (mistty-al.md 3).
pub fn hover() -> Color {
    let t = super::active();
    match depth_of_active() {
        Depth::TrueColor => super::blend(t.background, t.foreground, HOVER_STEP),
        Depth::Indexed256 => {
            let (Some(ground), Some(ink)) = (as_rgb(t.background), as_rgb(t.foreground)) else {
                return t.background;
            };
            let Color::Rgb(r, g, b) = super::blend(ground, ink, HOVER_STEP) else {
                return t.background;
            };
            Color::Indexed(crate::ui::al::palette::index256((r, g, b)))
        }
        // The 16-colour rows keep the terminal default for both grounds, so the
        // step toward ink is a fixed ANSI grey instead.
        Depth::Standard => {
            if t.dark {
                Color::DarkGray
            } else {
                Color::Gray
            }
        }
    }
}

/// The panel ground: the ground stepped a quarter toward ink, the strong
/// ground the work log's rows stand on (al-navigation.md 7.2). Derived from
/// the row's own materials like the hover, so it stays harmonious at every
/// depth; the 16-colour rows keep `Reset` for both materials, so the panel
/// is a fixed `DarkGray` ground with ink type.
pub fn panel() -> Color {
    let t = super::active();
    match depth_of_active() {
        Depth::TrueColor => super::blend(t.background, t.foreground, PANEL_STEP),
        Depth::Indexed256 => {
            let (Some(ground), Some(ink)) = (as_rgb(t.background), as_rgb(t.foreground)) else {
                return t.background;
            };
            let Color::Rgb(r, g, b) = super::blend(ground, ink, PANEL_STEP) else {
                return t.background;
            };
            Color::Indexed(crate::ui::al::palette::index256((r, g, b)))
        }
        Depth::Standard => Color::DarkGray,
    }
}

/// The RGB behind an indexed colour, so the 256-depth rows can blend (the
/// 16-depth rows keep `Reset`, which has no RGB to blend).
fn as_rgb(color: Color) -> Option<Color> {
    match color {
        Color::Rgb(..) => Some(color),
        Color::Indexed(index) => {
            let (r, g, b) = crate::ui::al::palette::xterm_rgb(index);
            Some(Color::Rgb(r, g, b))
        }
        _ => None,
    }
}

/// The row the chat blocks stand on: the other ground at the active row's depth, so a block
/// is pit on paper and bone on pit (the owner's picks 2026-10-17).
pub fn block_twin() -> &'static Theme {
    match (super::active().dark, depth_of_active()) {
        (false, Depth::TrueColor) => &MISTTY_AL_PIT,
        (false, Depth::Indexed256) => &MISTTY_AL_PIT_256,
        (false, Depth::Standard) => &MISTTY_AL_PIT_16,
        (true, Depth::TrueColor) => &MISTTY_AL_PAPER,
        (true, Depth::Indexed256) => &MISTTY_AL_PAPER_256,
        (true, Depth::Standard) => &MISTTY_AL_PAPER_16,
    }
}
