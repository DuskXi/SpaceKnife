//! A plugin's icon is drawn in the window's own page, in the title bar as soon as the program is up:
//! nothing keeps in there what it takes, as a process of its own does for the plugin's page. An SVG
//! file of 1 KB can refer to its own parts over and over until they are millions, so what is drawn
//! is only what a few plain shapes are made of. Looked at whenever a plugin is read, not only when
//! it is installed (docs/plugins.md, section 5.3).

use crate::tr;

const SVG: &str = "http://www.w3.org/2000/svg";
/// Bytes of an SVG file, and how much is in it.
const SVG_BYTES: usize = 16 << 10;
const ELEMENTS: usize = 100;
/// Width and height, in pixels.
const SIDE: u32 = 512;

const SHAPES: [&str; 10] = [
    "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "title", "desc",
];
/// Nothing that refers to anything (`href`, `filter`, `mask`, `style`) or makes many pieces of one
/// line (`stroke-dasharray`).
const ATTRIBUTES: [&str; 34] = [
    "width",
    "height",
    "viewBox",
    "version",
    "id",
    "role",
    "color",
    "fill",
    "fill-rule",
    "fill-opacity",
    "clip-rule",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit",
    "stroke-opacity",
    "opacity",
    "transform",
    "preserveAspectRatio",
    "d",
    "points",
    "x",
    "y",
    "rx",
    "ry",
    "r",
    "cx",
    "cy",
    "x1",
    "x2",
    "y1",
    "y2",
    "space",
];

/// Why this is no icon; the file's name says which kind it is.
pub fn check(name: &str, bytes: &[u8]) -> Result<(), String> {
    if name.to_ascii_lowercase().ends_with(".png") {
        png(bytes)
    } else {
        svg(bytes)
    }
}

fn png(bytes: &[u8]) -> Result<(), String> {
    let number = |at: usize| {
        let four = bytes.get(at..at + 4)?.try_into().ok()?;
        Some(u32::from_be_bytes(four))
    };
    let whole = bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16) == Some(b"IHDR");
    let (Some(w), Some(h), true) = (number(16), number(20), whole) else {
        return Err(tr!("图标不是 PNG 文件"));
    };
    if w == 0 || h == 0 || w > SIDE || h > SIDE {
        return Err(tr!(
            "PNG 图标的宽和高最多 {max} 像素，这个是 {w} × {h}",
            max = SIDE,
            w = w,
            h = h
        ));
    }
    Ok(())
}

fn svg(bytes: &[u8]) -> Result<(), String> {
    let unfit = |what: &str| {
        Err(tr!(
            "SVG 图标里不能有 {what}：只收 {shapes} 这些简单的图形",
            what = super::manifest::visible(what),
            shapes = SHAPES[..8].join(crate::i18n::t("、"))
        ))
    };
    if bytes.len() > SVG_BYTES {
        return Err(tr!("SVG 图标不能超过 {max} KB", max = SVG_BYTES >> 10));
    }
    let options = roxmltree::ParsingOptions {
        allow_dtd: false,
        nodes_limit: 4 * ELEMENTS as u32,
    };
    let text = std::str::from_utf8(bytes).map_err(|_| tr!("SVG 图标不是 UTF-8 文字"))?;
    let doc = roxmltree::Document::parse_with_options(text, options)
        .map_err(|e| tr!("SVG 图标读不懂：{reason}", reason = e.to_string()))?;
    let root = doc.root_element();
    if root.tag_name().name() != "svg" {
        return unfit(root.tag_name().name());
    }
    for (n, e) in doc.descendants().filter(|e| e.is_element()).enumerate() {
        let name = e.tag_name().name();
        if e.tag_name().namespace() != Some(SVG) || (e != root && !SHAPES.contains(&name)) {
            return unfit(&format!("<{name}>"));
        }
        if n >= ELEMENTS || e.ancestors().count() > 12 {
            return Err(tr!("SVG 图标太复杂：最多 {max} 个图形", max = ELEMENTS));
        }
        for a in e.attributes() {
            if !ATTRIBUTES.contains(&a.name()) || a.value().to_ascii_lowercase().contains("url") {
                return unfit(&format!("{}=\"…\"", a.name()));
            }
            let side = matches!(a.name(), "width" | "height") && e == root;
            let number = a.value().trim().trim_end_matches("px").parse::<f64>();
            if side && !number.is_ok_and(|n| n > 0.0 && n <= f64::from(SIDE)) {
                return unfit(&format!("{}=\"{}\"", a.name(), a.value()));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(inside: &str) -> Result<(), String> {
        let text = format!(r#"<svg xmlns="{SVG}" viewBox="0 0 16 16">{inside}</svg>"#);
        check("icon.svg", text.as_bytes())
    }

    #[test]
    fn plain_shapes_and_nothing_that_grows() {
        of(r##"<g fill="none" stroke-width="1.5"><path d="M3 2h9" stroke="#6C7BE8"/><circle cx="4" cy="4" r="2" fill="rgb(1,2,3)"/></g><title>x</title>"##).unwrap();
        for bad in [
            r##"<g id="a"/><use href="#a"/>"##,
            r##"<defs><pattern id="p"/></defs>"##,
            r##"<rect fill="url(#p)"/>"##,
            r##"<rect fill="URL(#p)"/>"##,
            r##"<rect style="fill:url(#p)"/>"##,
            r##"<rect filter="x"/>"##,
            r##"<path d="M0 0h9" stroke-dasharray="0.001"/>"##,
            r##"<image href="data:,"/>"##,
            "<foreignObject/>",
            "<animate/>",
            "<script/>",
            "<style/>",
            "<text>x</text>",
            r##"<svg/>"##,
            r##"<x:g xmlns:x="urn:x"/>"##,
            r##"<rect onload="x"/>"##,
            "<g>",
        ] {
            assert!(of(bad).is_err(), "{bad}");
        }
        assert!(of(&"<g/>".repeat(99)).is_ok());
        assert!(of(&"<g/>".repeat(100)).is_err());
        assert!(of(&"<g/>".repeat(1000)).is_err());
        assert!(of(&format!("{}{}", "<g>".repeat(40), "</g>".repeat(40))).is_err());
        let doctype = r#"<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>"#;
        assert!(check("a.svg", doctype.as_bytes()).is_err());
        let wide = format!(r#"<svg xmlns="{SVG}" width="90000" height="16"/>"#);
        assert!(check("a.svg", wide.as_bytes()).is_err());
        assert!(check("a.svg", &vec![b' '; SVG_BYTES + 1]).is_err());
        assert!(check("a.svg", b"\xff\xfe").is_err());
    }

    #[test]
    fn a_png_says_how_large_it_is() {
        let of = |w: u32, h: u32| {
            let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
            b.extend(w.to_be_bytes());
            b.extend(h.to_be_bytes());
            check("Icon.PNG", &b)
        };
        assert!(of(64, 64).is_ok() && of(512, 512).is_ok());
        assert!(of(12_000, 12_000).is_err() && of(0, 1).is_err() && of(1, u32::MAX).is_err());
        assert!(check("a.png", b"<svg/>").is_err() && check("a.png", b"").is_err());
    }
}
