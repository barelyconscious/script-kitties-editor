//! Saves through a real `Dal` on a temp install, for every domain the editor writes.
//!
//! The shipped-file test copies the game's Data files, found at `SK_GAME_DATA_DIR` or
//! in the sibling `worlds-cpp` checkout, and is skipped when neither exists.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde_json::{json, Value};

use crate::{config::EditorConfig, dal::Dal};

struct TempInstall {
    root: PathBuf,
}

impl TempInstall {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!("skp-save-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("Data")).unwrap();
        fs::write(root.join("assets.json"), "{}").unwrap();
        Self { root }
    }

    fn dal(&self) -> Dal {
        Dal::new(EditorConfig {
            game_install_path: self.root.to_string_lossy().into_owned(),
        })
        .unwrap()
    }

    fn data_file(&self, file: &str) -> PathBuf {
        self.root.join("Data").join(file)
    }
}

impl Drop for TempInstall {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct Domain {
    file: &'static str,
    load: fn(&Dal) -> Value,
    save: fn(&Dal, Value) -> Result<(), String>,
}

macro_rules! domain {
    ($file:literal, $get:ident, $save:ident) => {
        Domain {
            file: $file,
            load: |dal| serde_json::to_value(&*dal.$get().unwrap()).unwrap(),
            save: |dal, record| dal.$save(serde_json::from_value(record).unwrap()),
        }
    };
}

const DOMAINS: [Domain; 11] = [
    domain!("abilities.json", get_abilities, save_ability),
    domain!("arena_surfaces.json", get_arena_surfaces, save_arena_surface),
    domain!("biograms.json", get_biograms, save_biogram),
    domain!("charms.json", get_charms, save_charm),
    domain!("creatures.json", get_creatures, save_creature),
    domain!("dlc.json", get_dlcs, save_dlc),
    domain!("effects.json", get_effects, save_effect),
    domain!("itemDropTable.json", get_item_drops, save_item_drop),
    domain!("items.json", get_items, save_item),
    domain!("packs.json", get_packs, save_pack),
    domain!("seasons.json", get_seasons, save_season),
];

/// `value` as the frontend sends it back: JavaScript writes the number 1.0 as `1`.
fn through_javascript(value: Value) -> Value {
    match value {
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 => json!(f as i64),
            _ => Value::Number(n),
        },
        Value::Array(items) => items.into_iter().map(through_javascript).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(k, v)| (k, through_javascript(v)))
            .collect(),
        other => other,
    }
}

/// The watcher reports an edit only some time after the file's new time can be read.
#[test]
fn an_unreported_edit_to_the_creatures_is_read() {
    let install = TempInstall::new("unreported");
    let path = install.data_file("creatures.json");
    let write = |name: &str, seconds: u64| {
        let mut record = record_with_unknown_fields("creatures.json");
        record["name"] = json!(name);
        fs::write(&path, json!([record]).to_string()).unwrap();
        let time = std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds);
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(time).unwrap();
    };
    write("Before", 1_000);
    let dal = install.dal();
    *dal.watcher.lock().unwrap() = notify::recommended_watcher(|_| {}).unwrap();
    assert_eq!(dal.get_creatures().unwrap()[0].name, "Before");
    write("After", 2_000);
    assert_eq!(dal.get_creatures().unwrap()[0].name, "After");
}

fn save_every_record(dal: &Dal, domain: &Domain) {
    let records = (domain.load)(dal);
    for record in records.as_array().unwrap() {
        (domain.save)(dal, through_javascript(record.clone())).unwrap();
    }
}

/// One record for `file`, with a field the editor doesn't model at every level.
fn record_with_unknown_fields(file: &str) -> Value {
    let mut record = json!({
        "id": "a", "name": "A", "sprite": "s", "script": "s.lua", "description": "d",
    });
    let fields = match file {
        "abilities.json" => json!({
            "shape": "SINGLE", "tags": [], "range": 1, "radius": 0, "maxNumTargets": 1, "cost": 1.0
        }),
        "arena_surfaces.json" => json!({ "kind": "FROZEN", "tags": [] }),
        "biograms.json" | "effects.json" => json!({ "tags": [] }),
        "charms.json" => json!({ "stats": { "luck": 1 } }),
        "creatures.json" => json!({
            "aiController": "ai.lua", "baseStats": { "health": 1 }, "baseAbilities": [],
            "statGainsPerLevel": { "health": 0.5 },
            "abilitiesByLevel": [{ "level": 2, "abilitiesGained": [], "mystery": 1.0 }]
        }),
        "dlc.json" => json!({ "creatures": [], "abilities": [], "dungeons": [] }),
        "itemDropTable.json" => json!({ "rarity": "COMMON", "value": 1, "biomes": [] }),
        "items.json" => json!({ "itemTags": [] }),
        "packs.json" => json!({
            "cost": 0,
            "slots": [{
                "drawRules": { "seasons": { "s": 1.0 }, "mystery": 1.0 },
                "mystery": [null]
            }]
        }),
        "seasons.json" => json!({
            "creatures": [{ "id": "c", "mystery": 1.0 }],
            "abilities": [{ "id": "a", "mystery": 1.0 }],
            "biograms": [{ "id": "b", "mystery": 1.0 }]
        }),
        other => panic!("no sample record for {other}"),
    };
    let unknown = json!({
        "castAnimation": { "zeta": 1.0, "alpha": [0.25, null, { "deep": true }] },
        "mystery": null
    });
    for extra in [fields, unknown] {
        record.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    }
    record
}

#[test]
fn unknown_fields_survive_a_save_in_every_domain() {
    let install = TempInstall::new("unknown");
    for domain in &DOMAINS {
        let text = serde_json::to_string(&json!([record_with_unknown_fields(domain.file)])).unwrap();
        fs::write(install.data_file(domain.file), text).unwrap();
    }
    let dal = install.dal();
    for domain in &DOMAINS {
        let expected = record_with_unknown_fields(domain.file);
        // An edit rewrites the record, so this doesn't pass by copying its old text.
        let mut edited = through_javascript((domain.load)(&dal)[0].clone());
        edited["name"] = json!("Edited");
        (domain.save)(&dal, edited).unwrap();

        let text = fs::read_to_string(install.data_file(domain.file)).unwrap();
        let mut saved: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(saved[0]["name"], "Edited", "{}", domain.file);
        saved[0]["name"] = json!("A");
        // Compared as text so key order and `1.0` count too.
        assert_eq!(saved[0].to_string(), expected.to_string(), "{}", domain.file);
    }
}

#[test]
fn a_creature_save_writes_its_rarity_as_sent() {
    let install = TempInstall::new("rarity");
    let path = install.data_file("creatures.json");
    let dal = install.dal();
    for rarity in [None, Some(""), Some("COMMON"), Some("EPIC"), Some("LEGENDARY")] {
        fs::write(&path, "[]").unwrap();
        let mut creature = record_with_unknown_fields("creatures.json");
        if let Some(rarity) = rarity {
            creature["rarity"] = json!(rarity);
        }
        dal.save_creature(serde_json::from_value(creature).unwrap()).unwrap();

        let saved: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved[0].get("rarity").cloned(), rarity.map(|r| json!(r)));
    }
}

/// A pack as an older editor wrote a free one: with no cost.
const PACK_WITHOUT_COST: &str =
    r#"[{ "id": "old", "name": "Old", "description": "", "sprite": "s.png", "slots": [] }]"#;

#[test]
fn a_pack_without_a_cost_loads_as_free() {
    let install = TempInstall::new("pack-load");
    fs::write(install.data_file("packs.json"), PACK_WITHOUT_COST).unwrap();
    let packs = install.dal().get_packs().unwrap();
    assert_eq!(packs.len(), 1);
    assert_eq!(packs[0].cost, 0);
}

#[test]
fn a_free_pack_is_saved_with_its_cost() {
    let install = TempInstall::new("pack-save");
    let path = install.data_file("packs.json");
    fs::write(&path, PACK_WITHOUT_COST).unwrap();
    let dal = install.dal();
    let new = json!({ "id": "new", "name": "New", "description": "", "cost": 0, "slots": [] });
    let old = serde_json::to_value(&dal.get_packs().unwrap()[0]).unwrap();
    for pack in [new, old] {
        dal.save_pack(serde_json::from_value(pack).unwrap()).unwrap();
    }

    let text = fs::read_to_string(&path).unwrap();
    assert_eq!(text.matches("\"cost\": 0").count(), 2, "{text}");
}

/// Truncated JSON, and valid JSON whose record lacks the fields every struct requires.
const MALFORMED: [&str; 2] = ["[\n    { \"id\": \"keep\"", "[{ \"mystery\": 1 }]\n"];

#[test]
fn a_malformed_file_is_refused_and_left_alone_in_every_domain() {
    let install = TempInstall::new("malformed");
    let dal = install.dal();
    for malformed in MALFORMED {
        for domain in &DOMAINS {
            let path = install.data_file(domain.file);
            fs::write(&path, malformed).unwrap();
            let result = (domain.save)(&dal, record_with_unknown_fields(domain.file));
            assert!(result.is_err(), "{} accepted {malformed}", domain.file);
            assert_eq!(fs::read_to_string(&path).unwrap(), malformed, "{}", domain.file);
        }

        let path = install.data_file("palette.json");
        fs::write(&path, malformed).unwrap();
        let palette = [("Red".to_string(), "1,2,3,255".to_string())].into();
        assert!(dal.save_palette(palette).is_err(), "palette accepted {malformed}");
        assert_eq!(fs::read_to_string(&path).unwrap(), malformed);
    }
}

#[test]
fn a_write_that_fails_partway_leaves_the_file_alone() {
    let install = TempInstall::new("atomic");
    let path = install.data_file("items.json");
    fs::write(&path, "[]").unwrap();
    // A directory in the staging file's place makes the staging write fail.
    fs::create_dir(install.data_file("items.json.tmp")).unwrap();

    let item = serde_json::from_value(record_with_unknown_fields("items.json")).unwrap();
    assert!(install.dal().save_item(item).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "[]");
}

#[test]
fn unknown_palette_fields_survive_a_save() {
    let install = TempInstall::new("palette");
    let text = "[\n  { \"name\": \"Red\", \"r\": 200, \"g\": 0, \"b\": 0, \"a\": 255, \"group\": \"UI\" }\n]\n";
    fs::write(install.data_file("palette.json"), text).unwrap();
    let dal = install.dal();

    let mut palette = (*dal.get_palette().unwrap()).clone();
    dal.save_palette(palette.clone()).unwrap();
    assert_eq!(fs::read_to_string(install.data_file("palette.json")).unwrap(), text);

    palette.insert("Red".to_string(), "10,0,0,255".to_string());
    dal.save_palette(palette).unwrap();
    assert_eq!(
        fs::read_to_string(install.data_file("palette.json")).unwrap(),
        text.replace("200", "10")
    );
}

#[test]
fn a_manifest_rescan_keeps_unknown_entry_fields() {
    let install = TempInstall::new("manifest");
    fs::write(install.data_file("items.json"), "[]").unwrap();
    fs::write(
        install.root.join("assets.json"),
        r#"{ "items.json": { "filepath": "old", "mystery": 1 } }"#,
    )
    .unwrap();
    install.dal().update_asset_manifest().unwrap();

    let text = fs::read_to_string(install.root.join("assets.json")).unwrap();
    let manifest: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
        manifest["items.json"],
        json!({ "filepath": "Data\\items.json", "mystery": 1 })
    );
}

fn find_game_data_dir() -> Option<PathBuf> {
    let sibling = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../worlds-cpp/worlds-cpp/Data");
    std::env::var_os("SK_GAME_DATA_DIR")
        .map(PathBuf::from)
        .into_iter()
        .chain([sibling])
        .find(|dir| dir.is_dir())
}

#[test]
fn saving_every_shipped_record_changes_no_file() {
    let Some(game_data) = find_game_data_dir() else {
        eprintln!("skipped: no game Data folder");
        return;
    };
    let install = TempInstall::new("shipped");
    let files: Vec<&str> = DOMAINS
        .iter()
        .map(|d| d.file)
        .chain(["palette.json"])
        .filter(|file| game_data.join(file).is_file())
        .collect();
    for file in &files {
        fs::copy(game_data.join(file), install.data_file(file)).unwrap();
    }

    let dal = install.dal();
    for domain in DOMAINS.iter().filter(|d| files.contains(&d.file)) {
        save_every_record(&dal, domain);
    }
    dal.save_palette((*dal.get_palette().unwrap()).clone()).unwrap();

    for file in files {
        let before = fs::read_to_string(game_data.join(file)).unwrap();
        let after = fs::read_to_string(install.data_file(file)).unwrap();
        assert!(before == after, "{file} changed on save");
    }
}
