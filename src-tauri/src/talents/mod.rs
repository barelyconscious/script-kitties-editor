use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::dal::{atomic_write, serialize_pretty};

// Editor-owned talent-tree design data (trees, clusters, editor notes), committed
// alongside editor.registry.json. The game never reads this file; `export` writes
// the game-facing Data/talents.json, which the game doesn't load yet either (its
// loader is combat-v5 story E9-2). The frontend owns the schema
// (`src/lib/talentTree.ts` normalizes on load and canonicalizes on save), so the
// backend passes the document through as opaque JSON rather than mirroring it in
// Serde structs. See design/talent_tree.md.
const TALENTS_PATH: &str = "./editor.talents.json";

/// Load the talent document. A missing file is an empty document (it is created
/// on first save); a malformed one is an error so a hand-edit isn't clobbered.
pub fn read() -> Result<Value, String> {
    let path = Path::new(TALENTS_PATH);
    if !path.exists() {
        return Ok(serde_json::json!({ "version": 1, "seq": 0, "trees": [] }));
    }
    let contents = fs::read_to_string(path)
        .map_err(|e| format!("failed to read {}: {}", TALENTS_PATH, e))?;
    serde_json::from_str(&contents).map_err(|e| format!("failed to parse {}: {}", TALENTS_PATH, e))
}

/// Write the already-canonicalized document text atomically. Validates it is
/// JSON first so a frontend bug can never leave an unreadable file behind.
pub fn write(contents: &str) -> Result<(), String> {
    serde_json::from_str::<Value>(contents)
        .map_err(|e| format!("refusing to save invalid talent JSON: {}", e))?;
    atomic_write(Path::new(TALENTS_PATH), contents.as_bytes())
}

/// The game-facing export's file name, under `<gameInstallPath>/Data`.
pub const EXPORT_FILE: &str = "talents.json";

/// Write the talents.json export into `data_dir` and return its path.
/// `contents` is the export the frontend built (`src/lib/talentExport.ts`); it
/// is re-printed in the game's Data house style (4-space indent, trailing
/// newline) with its key order kept (serde_json `preserve_order`), so the same
/// export always produces the same bytes. A missing `data_dir` is an error
/// rather than created, since it means the game install path is wrong.
pub fn export(data_dir: &Path, contents: &str) -> Result<PathBuf, String> {
    let value: Value = serde_json::from_str(contents)
        .map_err(|e| format!("refusing to export invalid talent JSON: {}", e))?;
    if !data_dir.is_dir() {
        return Err(format!(
            "game Data folder not found at {} (check the game install path in Settings)",
            data_dir.display()
        ));
    }
    let path = data_dir.join(EXPORT_FILE);
    atomic_write(&path, &serialize_pretty(&value)?)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("skp-talents-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const SAMPLE: &str = r#"{"version":1,"tree":"T","nodes":[{"id":"n2","type":"notable","name":"Opportunist","description":"","x":0,"y":-20,"discipline":"ROGUE","outgoing":{"modifiers":[{"mod":"DAMAGE_DONE","scale":"INCREASED","value":0.2,"conditions":[{"kind":"DISCIPLINE","value":["ROGUE"]},{"kind":"HEALTH_BELOW","value":0.5,"subject":"TARGET"}]}]}}],"edges":[["n1","n2"]]}"#;

    #[test]
    fn export_writes_four_space_json_in_given_key_order() {
        let dir = temp_dir("format");
        let path = export(&dir, SAMPLE).unwrap();
        assert_eq!(path, dir.join("talents.json"));
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("{\n    \"version\": 1,\n    \"tree\": \"T\",\n    \"nodes\": ["));
        assert!(text.ends_with("}\n"));
        // Key order is the frontend's, not alphabetical: `type` before `name`,
        // `mod` before `scale` before `value`.
        let type_at = text.find("\"type\"").unwrap();
        assert!(type_at < text.find("\"name\"").unwrap());
        let mod_at = text.find("\"mod\"").unwrap();
        assert!(mod_at < text.find("\"scale\"").unwrap());
        assert!(text.find("\"scale\"").unwrap() < text.find("\"value\": 0.2").unwrap());
        // Round-trips to the same document.
        let a: Value = serde_json::from_str(SAMPLE).unwrap();
        let b: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(a, b);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn re_export_is_byte_identical() {
        let dir = temp_dir("stable");
        let first = fs::read(export(&dir, SAMPLE).unwrap()).unwrap();
        let second = fs::read(export(&dir, SAMPLE).unwrap()).unwrap();
        assert_eq!(first, second);
        assert!(!dir.join("talents.json.tmp").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_refuses_invalid_json_and_a_missing_data_dir() {
        let dir = temp_dir("refuse");
        assert!(export(&dir, "{not json").is_err());
        assert!(!dir.join("talents.json").exists());
        assert!(export(&dir.join("missing"), SAMPLE).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
