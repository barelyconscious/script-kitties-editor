use std::path::Path;

use indexmap::IndexMap;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{value::RawValue, Map, Value};

use crate::dal::{atomic_write, serialize_pretty};

const INDENT: &str = "    ";

/// Insert `record` into the JSON array `contents` (the text of the file at `path`),
/// replacing the record with the same key, and write the array back sorted by key.
/// Returns the written list.
///
/// Records other than `record` are copied as text, so a save can't change them.
/// Within `record`, fields whose value didn't change are copied the same way.
pub(crate) fn save_record<T: Serialize + DeserializeOwned>(
    path: &Path,
    contents: &str,
    record: T,
    key: fn(&T) -> &str,
) -> Result<Vec<T>, String> {
    let (text, list) = upsert_record(contents, record, key)
        .map_err(|e| format!("failed to update {}: {}", path.display(), e))?;
    atomic_write(path, text.as_bytes())?;
    Ok(list)
}

fn upsert_record<T: Serialize + DeserializeOwned>(
    contents: &str,
    record: T,
    key: fn(&T) -> &str,
) -> Result<(String, Vec<T>), String> {
    let parse_error = |e: serde_json::Error| format!("failed to parse: {}", e);
    let records: Vec<T> = serde_json::from_str(contents).map_err(parse_error)?;
    let texts: Vec<&RawValue> = serde_json::from_str(contents).map_err(parse_error)?;
    let eol = line_ending(contents);

    let mut entries: Vec<(T, String)> = records
        .into_iter()
        .zip(texts.iter().map(|t| t.get().to_string()))
        .collect();
    let new_value =
        serde_json::to_value(&record).map_err(|e| format!("failed to serialize: {}", e))?;
    match entries.iter_mut().find(|(r, _)| key(r) == key(&record)) {
        Some(entry) => {
            let text = merge_record_text(&entry.1, new_value, eol)?;
            *entry = (record, text);
        }
        None => entries.push((record, pretty(&new_value, 1, eol)?)),
    }
    entries.sort_by(|(a, _), (b, _)| key(a).cmp(key(b)));

    let (list, texts): (Vec<T>, Vec<String>) = entries.into_iter().unzip();
    let body = texts.join(&format!(",{eol}{INDENT}"));
    Ok((format!("[{eol}{INDENT}{body}{eol}]{eol}"), list))
}

/// The text of a record whose on-disk text is `old_text` and whose value is now `new`.
fn merge_record_text(old_text: &str, new: Value, eol: &str) -> Result<String, String> {
    let parse_error = |e: serde_json::Error| format!("failed to parse record: {}", e);
    let old: Value = serde_json::from_str(old_text).map_err(parse_error)?;
    let merged = keep_old_layout(&old, new);
    if merged == old {
        return Ok(old_text.to_string());
    }
    let Value::Object(fields) = &merged else {
        return pretty(&merged, 1, eol);
    };
    let old_fields: IndexMap<String, &RawValue> =
        serde_json::from_str(old_text).map_err(parse_error)?;
    let mut lines = Vec::with_capacity(fields.len());
    for (name, value) in fields {
        let text = match old_fields.get(name) {
            Some(raw) if old.get(name) == Some(value) => raw.get().to_string(),
            _ => pretty(value, 2, eol)?,
        };
        lines.push(format!("{INDENT}{INDENT}{}: {text}", Value::from(name.as_str())));
    }
    Ok(format!("{{{eol}{}{eol}{INDENT}}}", lines.join(&format!(",{eol}"))))
}

/// `new` with its keys in `old`'s order and with `old`'s spelling of equal numbers.
/// A number that has been through the frontend comes back as `1` where the file has
/// `1.0`, and rounded to the nearest f64 where the file has an integer past 2^53, so
/// numbers are compared as f64. A key that `old` lacks goes after the key it follows in `new`.
fn keep_old_layout(old: &Value, new: Value) -> Value {
    match (old, new) {
        (Value::Object(old), Value::Object(new)) => {
            let mut names: Vec<&String> = old.keys().filter(|k| new.contains_key(*k)).collect();
            let mut next = 0;
            for name in new.keys() {
                match names.iter().position(|n| *n == name) {
                    Some(at) => next = at + 1,
                    None => {
                        names.insert(next, name);
                        next += 1;
                    }
                }
            }
            let merged: Map<String, Value> = names
                .into_iter()
                .map(|name| {
                    let value = new[name].clone();
                    let value = match old.get(name) {
                        Some(old) => keep_old_layout(old, value),
                        None => value,
                    };
                    (name.clone(), value)
                })
                .collect();
            Value::Object(merged)
        }
        (Value::Array(old), Value::Array(new)) => Value::Array(
            new.into_iter()
                .enumerate()
                .map(|(i, value)| match old.get(i) {
                    Some(old) => keep_old_layout(old, value),
                    None => value,
                })
                .collect(),
        ),
        (Value::Number(old), Value::Number(new)) if old.as_f64() == new.as_f64() => {
            Value::Number(old.clone())
        }
        (_, new) => new,
    }
}

/// Pretty-print `value` for a position `depth` levels deep in the file.
fn pretty(value: &Value, depth: usize, eol: &str) -> Result<String, String> {
    let text = String::from_utf8(serialize_pretty(value)?).map_err(|e| e.to_string())?;
    Ok(text
        .trim_end()
        .replace('\n', &format!("{eol}{}", INDENT.repeat(depth))))
}

pub(crate) fn line_ending(contents: &str) -> &'static str {
    if contents.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn upsert(contents: &str, record: Value) -> String {
        upsert_record(contents, record, |r| r["id"].as_str().unwrap())
            .unwrap()
            .0
    }

    const FILE: &str = "[\n    {\n        \"id\": \"b\",\n        \"cost\": 1.0,\n        \"sounds\": { \"cast\": \"x\" }\n    },\n    { \"id\": \"c\", \"tags\": [\"A\"] }\n]\n";

    #[test]
    fn unchanged_record_leaves_the_file_unchanged() {
        // Key order and number spelling as the frontend may send them.
        let record = json!({ "sounds": { "cast": "x" }, "cost": 1, "id": "b" });
        assert_eq!(upsert(FILE, record), FILE);
    }

    #[test]
    fn an_edit_changes_only_the_edited_field() {
        let record = json!({ "id": "b", "cost": 2.5, "sounds": { "cast": "x" } });
        assert_eq!(upsert(FILE, record), FILE.replace("1.0", "2.5"));
    }

    #[test]
    fn a_large_integer_survives_javascript_rounding() {
        let file = "[\n    {\n        \"id\": \"a\",\n        \"seed\": 9007199254740993\n    }\n]\n";
        let rounded = json!({ "id": "a", "seed": 9007199254740992u64 });
        assert_eq!(upsert(file, rounded), file);
        let edited = json!({ "id": "a", "seed": 9007199254740996u64 });
        assert_eq!(upsert(file, edited), file.replace("0993", "0996"));
    }

    #[test]
    fn crlf_files_stay_crlf() {
        let crlf = FILE.replace('\n', "\r\n");
        let record = json!({ "id": "b", "cost": 2.5, "sounds": { "cast": "y" } });
        let saved = upsert(&crlf, record);
        assert_eq!(saved.matches('\n').count(), saved.matches("\r\n").count());
    }

    #[test]
    fn new_record_is_inserted_in_key_order() {
        let saved = upsert(FILE, json!({ "id": "a" }));
        let expected = FILE.replacen("[\n", "[\n    {\n        \"id\": \"a\"\n    },\n", 1);
        assert_eq!(saved, expected);
        assert_eq!(upsert("[]", json!({ "id": "a" })), "[\n    {\n        \"id\": \"a\"\n    }\n]\n");
    }

    #[test]
    fn added_key_follows_its_neighbor_and_a_cleared_key_is_removed() {
        let record = json!({ "id": "b", "cost": 1, "range": 3 });
        let saved = upsert(FILE, record);
        assert!(saved.contains("\"cost\": 1.0,\n        \"range\": 3\n    }"));
        assert!(!saved.contains("sounds"));
    }
}
