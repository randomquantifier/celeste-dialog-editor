use quick_xml::{
    events::{BytesStart, Event},
    Reader, Writer, XmlVersion,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

type Result<T> = std::result::Result<T, String>;
const UNSAFE_XML: &str =
    "The existing bitmap font could not be safely merged. Export a ZIP instead.";

struct Tag<'a> {
    node: BytesStart<'a>,
    range: Range<usize>,
    end: Option<usize>,
}

#[derive(Default)]
struct Descriptor<'a> {
    info: Option<Tag<'a>>,
    common: Option<Tag<'a>>,
    pages: Option<Tag<'a>>,
    chars: Option<Tag<'a>>,
    kernings: Option<Tag<'a>>,
    page: Vec<BytesStart<'a>>,
    glyph: Vec<BytesStart<'a>>,
    kerning: Vec<BytesStart<'a>>,
    root_end: Option<usize>,
}

fn invalid<T>() -> Result<T> {
    Err(UNSAFE_XML.into())
}

fn parse(xml: &str) -> Result<Descriptor<'_>> {
    let mut font = Descriptor::default();
    let source = xml.strip_prefix('\u{feff}').unwrap_or(xml);
    let offset = xml.len() - source.len();
    let mut reader = Reader::from_str(source);
    let mut stack = Vec::new();
    loop {
        let start = offset + reader.buffer_position() as usize;
        let event = reader.read_event().map_err(|_| UNSAFE_XML)?;
        let range = start..offset + reader.buffer_position() as usize;
        match event {
            event @ (Event::Start(_) | Event::Empty(_)) => {
                let opened = matches!(event, Event::Start(_));
                let (Event::Start(node) | Event::Empty(node)) = event else {
                    unreachable!()
                };
                let name = node.name().into_inner();
                match (stack.len(), stack.last().map(String::as_str)) {
                    (0, _) if name != "font" || !opened || font.root_end.is_some() => {
                        return invalid()
                    }
                    (1, Some("font")) => {
                        let slot = match name {
                            "info" if !opened => Some(&mut font.info),
                            "common" if !opened => Some(&mut font.common),
                            "pages" if opened => Some(&mut font.pages),
                            "chars" if opened => Some(&mut font.chars),
                            "kernings" => Some(&mut font.kernings),
                            "info" | "common" | "pages" | "chars" => return invalid(),
                            _ => None,
                        };
                        if let Some(slot) = slot {
                            if slot
                                .replace(Tag {
                                    node: node.clone(),
                                    range,
                                    end: None,
                                })
                                .is_some()
                            {
                                return invalid();
                            }
                        }
                    }
                    (2, Some("pages")) if name == "page" && !opened => font.page.push(node.clone()),
                    (2, Some("chars")) if name == "char" && !opened => {
                        font.glyph.push(node.clone())
                    }
                    (2, Some("kernings")) if name == "kerning" && !opened => {
                        font.kerning.push(node.clone())
                    }
                    (2, Some("pages" | "chars" | "kernings")) => return invalid(),
                    _ => {}
                }
                if opened {
                    stack.push(name.to_owned());
                }
            }
            Event::End(_) => {
                match (stack.len(), stack.last().map(String::as_str)) {
                    (1, Some("font")) => font.root_end = Some(start),
                    (2, Some("pages")) => font.pages.as_mut().unwrap().end = Some(start),
                    (2, Some("chars")) => font.chars.as_mut().unwrap().end = Some(start),
                    (2, Some("kernings")) => font.kernings.as_mut().unwrap().end = Some(start),
                    _ => {}
                }
                stack.pop();
            }
            Event::DocType(_) => return invalid(),
            Event::Text(text) if stack.is_empty() && !text.trim().is_empty() => return invalid(),
            Event::Eof => break,
            _ => {}
        }
    }
    if font.root_end.is_none()
        || font.info.is_none()
        || font.common.is_none()
        || font.pages.as_ref().and_then(|tag| tag.end).is_none()
        || font.chars.as_ref().and_then(|tag| tag.end).is_none()
    {
        return invalid();
    }
    Ok(font)
}

fn attribute(node: &BytesStart<'_>, key: &str) -> Result<Option<String>> {
    node.try_get_attribute(key)
        .map_err(|_| UNSAFE_XML)?
        .map(|attribute| {
            attribute
                .normalized_value(XmlVersion::Implicit1_0)
                .map(|value| value.into_owned())
                .map_err(|_| UNSAFE_XML.into())
        })
        .transpose()
}

fn number(node: &BytesStart<'_>, key: &str) -> Result<u32> {
    attribute(node, key)?
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| UNSAFE_XML.into())
}

fn replace_attribute(node: &BytesStart<'_>, key: &str, value: usize, open: bool) -> Result<String> {
    let mut replacement = node.borrow();
    replacement.clear_attributes();
    for attribute in node.attributes() {
        let attribute = attribute.map_err(|_| UNSAFE_XML)?;
        if attribute.key.into_inner() != key {
            let value = attribute
                .normalized_value(XmlVersion::Implicit1_0)
                .map_err(|_| UNSAFE_XML)?;
            replacement.push_attribute((attribute.key.into_inner(), value.as_ref()));
        }
    }
    let value = value.to_string();
    replacement.push_attribute((key, value.as_str()));
    let mut writer = Writer::new(Vec::new());
    let event = if open {
        Event::Start(replacement)
    } else {
        Event::Empty(replacement)
    };
    writer.write_event(event).map_err(|_| UNSAFE_XML)?;
    String::from_utf8(writer.into_inner()).map_err(|_| UNSAFE_XML.into())
}

fn append_rows(
    edits: &mut Vec<(Range<usize>, String)>,
    tag: Tag<'_>,
    key: &str,
    count: usize,
    rows: String,
) -> Result<()> {
    let mut opening =
        replace_attribute(&tag.node, key, count, tag.end.is_some() || !rows.is_empty())?;
    if let Some(end) = tag.end {
        edits.push((end..end, rows));
    } else if !rows.is_empty() {
        opening.push_str(&rows);
        opening.push_str("</");
        opening.push_str(tag.node.name().into_inner());
        opening.push('>');
    }
    edits.push((tag.range, opening));
    Ok(())
}

pub(super) fn merge(existing: &str, staged: &str) -> Result<Vec<u8>> {
    let old = parse(existing)?;
    let new = parse(staged)?;
    let info = &old.info.as_ref().unwrap().node;
    let new_info = &new.info.as_ref().unwrap().node;
    let common = old.common.unwrap();
    let new_common = &new.common.as_ref().unwrap().node;
    let logical_size = |info| -> Result<Option<f32>> {
        Ok(attribute(info, "size")?
            .and_then(|value| value.parse::<f32>().ok())
            .filter(|value| value.is_finite() && *value > 0.0))
    };
    let old_base = attribute(&common.node, "base")?;
    if attribute(info, "face")? != attribute(new_info, "face")?
        || logical_size(info)? != logical_size(new_info)?
        || number(&common.node, "lineHeight")? != number(new_common, "lineHeight")?
        || (old_base.is_some() && old_base != attribute(new_common, "base")?)
    {
        return invalid();
    }
    let mut pages = BTreeSet::new();
    for page in &old.page {
        if !pages.insert(number(page, "id")?) {
            return invalid();
        }
    }
    let mut next_page = match pages.last() {
        Some(id) => id.checked_add(1).ok_or(UNSAFE_XML)?,
        None => 0,
    };
    let mut page_map = BTreeMap::new();
    let mut page_rows = String::new();
    for page in &new.page {
        if page_map.insert(number(page, "id")?, next_page).is_some() {
            return invalid();
        }
        page_rows.push_str(&replace_attribute(page, "id", next_page as usize, false)?);
        page_rows.push('\n');
        next_page = next_page.checked_add(1).ok_or(UNSAFE_XML)?;
    }
    let mut glyphs = BTreeSet::new();
    for glyph in &old.glyph {
        if !glyphs.insert(number(glyph, "id")?) {
            return invalid();
        }
    }
    let mut glyph_rows = String::new();
    for glyph in &new.glyph {
        if !glyphs.insert(number(glyph, "id")?) {
            return Err(
                "A staged character already exists in the current mod font. Generate again.".into(),
            );
        }
        let page = page_map.get(&number(glyph, "page")?).ok_or(UNSAFE_XML)?;
        glyph_rows.push_str(&replace_attribute(glyph, "page", *page as usize, false)?);
        glyph_rows.push('\n');
    }
    let mut kerning = BTreeSet::new();
    for pair in &old.kerning {
        kerning.insert((number(pair, "first")?, number(pair, "second")?));
    }
    let mut kerning_rows = String::new();
    let mut kerning_count = old.kerning.len();
    for pair in &new.kerning {
        if kerning.insert((number(pair, "first")?, number(pair, "second")?)) {
            kerning_rows.push('<');
            kerning_rows.push_str(pair);
            kerning_rows.push_str("/>\n");
            kerning_count += 1;
        }
    }
    let common_text =
        replace_attribute(&common.node, "pages", pages.len() + page_map.len(), false)?;
    let mut edits = vec![(common.range, common_text)];
    append_rows(
        &mut edits,
        old.pages.unwrap(),
        "count",
        pages.len() + page_map.len(),
        page_rows,
    )?;
    append_rows(
        &mut edits,
        old.chars.unwrap(),
        "count",
        glyphs.len(),
        glyph_rows,
    )?;
    if !kerning_rows.is_empty() {
        if let Some(tag) = old.kernings {
            append_rows(&mut edits, tag, "count", kerning_count, kerning_rows)?;
        } else {
            let end = old.root_end.unwrap();
            edits.push((
                end..end,
                format!("<kernings count=\"{kerning_count}\">\n{kerning_rows}</kernings>\n"),
            ));
        }
    }
    edits.sort_by_key(|(range, _)| (range.start, range.end));
    let mut merged = Vec::new();
    let mut cursor = 0;
    for (range, text) in edits {
        merged.extend_from_slice(&existing.as_bytes()[cursor..range.start]);
        merged.extend_from_slice(text.as_bytes());
        cursor = range.end;
    }
    merged.extend_from_slice(&existing.as_bytes()[cursor..]);
    Ok(merged)
}
