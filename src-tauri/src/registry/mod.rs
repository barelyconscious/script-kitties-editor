use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

// Editor-owned, user-tweakable enums (tags, ability shapes, rarities, biomes,
// elements). Persisted next to editor.conf.json so the values survive
// restarts. NOT (yet) read by the game — this is the editor's source of truth
// for the dropdowns; a later step can point the game's Lua at this file.
const REGISTRY_PATH: &str = "./editor.registry.json";

/// One enum value plus a human description. `value` is what gets written into
/// game data (a tag, a rarity, …); `description` is editor-only documentation.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryEntry {
    pub value: String,
    #[serde(default)]
    pub description: String,
}

/// The full set of editable enums. Each field carries a per-field serde default
/// so a registry file written by an older build (missing a newer enum) fills the
/// gap with sane defaults instead of an empty list.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Registry {
    /// Shared by abilities, biograms, and effects.
    #[serde(default = "default_combat_tags")]
    pub combat_tags: Vec<RegistryEntry>,
    #[serde(default = "default_item_tags")]
    pub item_tags: Vec<RegistryEntry>,
    #[serde(default = "default_ability_shapes")]
    pub ability_shapes: Vec<RegistryEntry>,
    #[serde(default = "default_rarities")]
    pub rarities: Vec<RegistryEntry>,
    #[serde(default = "default_biomes")]
    pub biomes: Vec<RegistryEntry>,
    /// The game's `Element` enum (damage elements). Files written before the
    /// game renamed SpellSchool to Element (DEC-104) carry this list as
    /// `spellSchools`; the alias reads them, and the next save writes `elements`.
    #[serde(default = "default_elements", alias = "spellSchools")]
    pub elements: Vec<RegistryEntry>,
    /// Card rarity tiers for gacha draws. Editor-tweakable (unlike `rarities`,
    /// the fixed item tiers) since the gacha tiers are a design knob.
    #[serde(default = "default_creature_rarities")]
    pub creature_rarities: Vec<RegistryEntry>,
    /// Arena-surface kinds (`FROZEN`, `BURNING`, …) — the uppercase tokens an
    /// `arena_surfaces.json` entry's `kind` is chosen from. These MUST match the
    /// engine's hardcoded `Surface.*` Lua enum (`CombatResolver.cpp`), so adding a
    /// new surface kind here is only half the job until the engine grows it too.
    #[serde(default = "default_surfaces")]
    pub surfaces: Vec<RegistryEntry>,
    // Talent modifier enums (Talent Trees inspector + talents.json export). Each
    // mirrors a Lua enum the game registers, so its values are the exact names
    // the game resolves. They are built in, not user data: never read from the
    // registry file (`skip_deserializing` takes the default) and stripped before
    // writing it (`BUILT_IN_KEYS`), so updating a list here after a game enum
    // changes can't be masked by an older saved file. They still serialize to
    // the frontend. The older read-only lists (shapes, rarities, biomes,
    // elements) predate this and are still persisted.
    /// `CombatMod` (worlds-cpp CombatLuaRegistration.cpp).
    #[serde(skip_deserializing, default = "default_combat_mods")]
    pub combat_mods: Vec<RegistryEntry>,
    /// `Scale`, without the deprecated PERCENT (the game converts it with a warning).
    #[serde(skip_deserializing, default = "default_mod_scales")]
    pub mod_scales: Vec<RegistryEntry>,
    /// `Cond`, limited to the kinds the game evaluates today; ORIGIN_IS,
    /// SOURCE_KIND, CASTER_VISIBLE_TO_TARGET and IN_STEALTH parse but always
    /// evaluate as unknown (TA §4.5 phases R2/Later).
    #[serde(skip_deserializing, default = "default_mod_conditions")]
    pub mod_conditions: Vec<RegistryEntry>,
    /// `Discipline`.
    #[serde(skip_deserializing, default = "default_disciplines")]
    pub disciplines: Vec<RegistryEntry>,
    /// `Stats` (ScriptLibraryDataTypes.cpp), for CREATURE_STAT modifiers.
    #[serde(skip_deserializing, default = "default_creature_stats")]
    pub creature_stats: Vec<RegistryEntry>,
    /// `Relation`, for TARGET_RELATION conditions.
    #[serde(skip_deserializing, default = "default_target_relations")]
    pub target_relations: Vec<RegistryEntry>,
    /// `Trigger`, for TRIGGER conditions.
    #[serde(skip_deserializing, default = "default_combat_triggers")]
    pub combat_triggers: Vec<RegistryEntry>,
    /// `Subject`, a condition's subject.
    #[serde(skip_deserializing, default = "default_cond_subjects")]
    pub cond_subjects: Vec<RegistryEntry>,
}

/// Load the registry, creating it with defaults on first run. A malformed file
/// falls back to defaults (without overwriting it, so a hand-edit can be fixed).
pub fn get_or_create_registry() -> Registry {
    let path = Path::new(REGISTRY_PATH);
    if !path.exists() {
        let registry = default_registry();
        if let Ok(json) = to_pretty(&registry) {
            let _ = fs::write(path, json);
        }
        return registry;
    }
    match fs::read_to_string(path) {
        Ok(contents) => serde_json::from_str(&contents).unwrap_or_else(|_| default_registry()),
        Err(_) => default_registry(),
    }
}

pub fn write_to_disk(registry: &Registry) -> Result<(), String> {
    let json = to_pretty(registry)?;
    fs::write(REGISTRY_PATH, json)
        .map_err(|e| format!("failed to write {}: {}", REGISTRY_PATH, e))
}

/// The camelCase keys of the built-in (game-mirroring) lists, left out of the
/// registry file.
const BUILT_IN_KEYS: [&str; 8] = [
    "combatMods",
    "modScales",
    "modConditions",
    "disciplines",
    "creatureStats",
    "targetRelations",
    "combatTriggers",
    "condSubjects",
];

fn to_pretty(registry: &Registry) -> Result<String, String> {
    let mut value = serde_json::to_value(registry)
        .map_err(|e| format!("failed to serialize registry: {}", e))?;
    if let Some(map) = value.as_object_mut() {
        for key in BUILT_IN_KEYS {
            map.remove(key);
        }
    }
    let mut json = serde_json::to_string_pretty(&value)
        .map_err(|e| format!("failed to serialize registry: {}", e))?;
    json.push('\n');
    Ok(json)
}

fn entry(value: &str, description: &str) -> RegistryEntry {
    RegistryEntry {
        value: value.to_string(),
        description: description.to_string(),
    }
}

fn default_registry() -> Registry {
    Registry {
        combat_tags: default_combat_tags(),
        item_tags: default_item_tags(),
        ability_shapes: default_ability_shapes(),
        rarities: default_rarities(),
        biomes: default_biomes(),
        elements: default_elements(),
        creature_rarities: default_creature_rarities(),
        surfaces: default_surfaces(),
        combat_mods: default_combat_mods(),
        mod_scales: default_mod_scales(),
        mod_conditions: default_mod_conditions(),
        disciplines: default_disciplines(),
        creature_stats: default_creature_stats(),
        target_relations: default_target_relations(),
        combat_triggers: default_combat_triggers(),
        cond_subjects: default_cond_subjects(),
    }
}

// Union of the old ability/biogram tags and effect tags, since combat tags are
// now one shared list across abilities, biograms, and effects.
fn default_combat_tags() -> Vec<RegistryEntry> {
    vec![
        entry("AREA", "Affects an area rather than a single target."),
        entry("AUTO_TARGET", "Picks its target automatically."),
        entry("BENEFICIAL", "A positive effect."),
        entry("BLEED", "Inflicts bleeding damage over time."),
        entry("BUFF", "Improves the target's stats."),
        entry("BURN", "Inflicts burning damage over time."),
        entry("CONJURE", "Summons or creates something."),
        entry("CONTACT", "Requires physical contact."),
        entry("DEBUFF", "Weakens the target's stats."),
        entry("ELECTRIFIED", "Applies an electric effect."),
        entry("HARMFUL", "Can hurt the target."),
        entry("HELPFUL", "Can help the target."),
        entry("PROJECTILE", "Fires a projectile."),
        entry("REQUIRES_TARGET", "Must be aimed at a target."),
        entry("SET_LOCATION", "Targets a chosen location."),
    ]
}

fn default_item_tags() -> Vec<RegistryEntry> {
    vec![
        entry("CONSUMABLE", "Used up when activated."),
        entry("HARMFUL", "Can hurt its target."),
        entry("HELPFUL", "Can help its target."),
        entry("REQUIRES_TARGET", "Must be used on a target."),
        entry("STACKABLE", "Multiple copies share one slot."),
        entry("USABLE_IN_COMBAT", "Can be used during combat."),
        entry("USABLE_OUTSIDE_COMBAT", "Can be used outside of combat."),
    ]
}

fn default_ability_shapes() -> Vec<RegistryEntry> {
    vec![
        entry("POINT", "A single point target."),
        entry("SPHERE", "A spherical area."),
        entry("CONE", "A cone-shaped area."),
        entry("SELF", "Targets the caster."),
    ]
}

// Ordered low → high; order drives the rarity dropdown.
fn default_rarities() -> Vec<RegistryEntry> {
    vec![
        entry("POOR", "The lowest rarity tier."),
        entry("COMMON", "A common item."),
        entry("UNCOMMON", "Less common than usual."),
        entry("RARE", "A rare find."),
        entry("EPIC", "A very rare, powerful item."),
        entry("UNIQUE", "One of a kind."),
    ]
}

fn default_biomes() -> Vec<RegistryEntry> {
    vec![
        entry("DESERT", "Arid, sandy biome."),
        entry("FOREST", "Wooded biome."),
        entry("MOUNTAINS", "High, rocky biome."),
        entry("PLAINS", "Open grassland biome."),
        entry("SWAMP", "Wet, marshy biome."),
    ]
}

fn default_elements() -> Vec<RegistryEntry> {
    vec![
        entry("PHYSICAL", "Physical damage."),
        entry("FIRE", "Fire damage."),
        entry("WATER", "Water damage."),
        entry("ELECTRIC", "Electric damage."),
        entry("POISON", "Poison damage."),
        entry("FROST", "Frost damage."),
        entry("SHADOW", "Shadow damage."),
    ]
}

// Ordered low → high; order drives the creature-rarity dropdown.
fn default_creature_rarities() -> Vec<RegistryEntry> {
    vec![
        entry("COMMON", "Common"),
        entry("UNCOMMON", "Uncommon"),
        entry("RARE", "Rare."),
        entry("EPIC", "Epic"),
        entry("MYTHIC", "Mythic"),
    ]
}

// The uppercase surface kinds the engine binds to Lua's `Surface` enum
// (CombatResolver.cpp). Mirror those exactly so the editor's picker never offers
// a kind the runtime can't resolve.
fn default_surfaces() -> Vec<RegistryEntry> {
    vec![
        entry("BURNING", "Fiery ground that burns creatures standing on it."),
        entry("WET", "Soaked ground; interacts with fire and electricity."),
        entry("ELECTRIFIED", "Charged ground that shocks creatures on it."),
        entry("POISONED", "Toxic ground that poisons creatures on it."),
        entry("FROZEN", "Icy ground that chills or freezes creatures on it."),
    ]
}

fn default_combat_mods() -> Vec<RegistryEntry> {
    vec![
        entry("ABILITY_AP_COST", "Ability AP cost (Preflight)."),
        entry("ABILITY_MAX_NUM_CREATURE_TARGETS", "Ability creature target cap (Preflight)."),
        entry("ABILITY_MAX_NUM_GROUND_TARGETS", "Ability ground target cap (Preflight)."),
        entry("ABILITY_RADIUS", "Ability area radius (Preflight)."),
        entry("ABILITY_RANGE", "Ability range (Preflight)."),
        entry("ABILITY_SHAPE", "Ability shape override; needs a shape, so script only."),
        entry("ABILITY_REPEAT_CAST", "Repeat casts; needs a target selector, so script only."),
        entry("ABILITY_AUTO_SELECT_ADDITIONAL_TARGETS", "Extra auto-targets; script only."),
        entry("CREATURE_MOVE_AP_COST", "AP cost of moving (Preflight)."),
        entry("CREATURE_STAT", "A creature stat; pick the stat (Preflight)."),
        entry("CREATURE_RESTRAINT_CAST_ABILITY", "Blocks matching abilities."),
        entry("CREATURE_RESTRAINT_MOVEMENT", "Blocks movement."),
        entry("ELEMENT_CONVERSION", "Element conversion; needs from/to, so script only."),
        entry("ELEMENT_CONVERSION_DROP_REMAINDER", "Element conversion; script only."),
        entry("DAMAGE_DONE", "Damage dealt (outgoing)."),
        entry("DAMAGE_TAKEN", "Damage taken (incoming)."),
        entry("HEALING_DONE", "Healing dealt (outgoing)."),
        entry("HEALING_TAKEN", "Healing received (incoming)."),
        entry("ABILITY_HP_COST", "Ability health cost (Preflight)."),
        entry("ABILITY_MIN_RANGE", "Ability minimum range (Preflight)."),
        entry("ABILITY_DISCIPLINE_OVERRIDE", "Ability counts as a discipline; script only."),
        entry("EFFECT_DURATION", "Duration of effects applied (outgoing)."),
        entry("EFFECT_STRENGTH", "Strength of effects applied (outgoing)."),
        entry("EFFECT_CHANCE", "Chance to apply effects (outgoing)."),
        entry("SURFACE_DURATION", "Duration of surfaces created (outgoing)."),
        entry("STATUS_RESIST", "Resistance to harmful effects (incoming)."),
        entry("SHIELD_ON_OVERHEAL", "Overhealing becomes a shield (outgoing)."),
        entry("CREATURE_MAX_AP", "Maximum AP (Preflight)."),
        entry("CREATURE_AP_RECOVERY", "AP recovered each turn (Preflight)."),
    ]
}

fn default_mod_scales() -> Vec<RegistryEntry> {
    vec![
        entry("FLAT", "Adds to the base: +3 Speed."),
        entry("INCREASED", "Additive percentage: 0.20 = +20%, summed with other INCREASED."),
        entry("MORE", "Multiplicative percentage: 0.40 = 40% more; -0.5 = half."),
        entry("OVERRIDE", "Sets the value; highest priority wins."),
    ]
}

fn default_mod_conditions() -> Vec<RegistryEntry> {
    vec![
        entry("ELEMENT", "The action's element is one of these."),
        entry("DISCIPLINE", "The ability's discipline is one of these (after overrides)."),
        entry("ABILITY_TAG", "The ability has any of these tags."),
        entry("TARGET_RELATION", "The target is friendly, an enemy or self."),
        entry("HEALTH_BELOW", "Subject's health fraction is below the value."),
        entry("HEALTH_ABOVE", "Subject's health fraction is above the value."),
        entry("HAS_EFFECT", "Subject has any of these effects (by id)."),
        entry("HAS_EFFECT_TAG", "Subject has an effect with any of these tags."),
        entry("DISTANCE_AT_MOST", "Caster-target distance is at most the value (tiles)."),
        entry("DISTANCE_AT_LEAST", "Caster-target distance is at least the value (tiles)."),
        entry("TRIGGER", "The action's trigger is one of these."),
        entry("MOVED_THIS_TURN", "Subject moved this turn."),
        entry("CHANCE", "Rolled once per action; value 0 to 1."),
    ]
}

fn default_disciplines() -> Vec<RegistryEntry> {
    ["MERCENARY", "ROGUE", "TRICKSTER", "CRUSADER", "PALADIN", "CLERIC", "DIVINER", "SORCERER", "NECROMANCER", "WARLOCK"]
        .iter()
        .map(|d| entry(d, ""))
        .collect()
}

// Game order (ECreatureStat), which keeps damage/defense pairs together.
fn default_creature_stats() -> Vec<RegistryEntry> {
    [
        "HEALTH", "MAX_HEALTH", "ATTACK", "DEFENSE", "SPEED", "LUCK",
        "FIRE_DAMAGE", "FIRE_DEFENSE", "WATER_DAMAGE", "WATER_DEFENSE",
        "FROST_DAMAGE", "FROST_DEFENSE", "ELECTRIC_DAMAGE", "ELECTRIC_DEFENSE",
        "POISON_DAMAGE", "POISON_DEFENSE", "SHADOW_DAMAGE", "SHADOW_DEFENSE",
    ]
    .iter()
    .map(|s| entry(s, ""))
    .collect()
}

fn default_target_relations() -> Vec<RegistryEntry> {
    vec![
        entry("FRIENDLY", "An ally of the caster."),
        entry("ENEMY", "An enemy of the caster."),
        entry("SELF", "The caster itself."),
    ]
}

fn default_combat_triggers() -> Vec<RegistryEntry> {
    vec![
        entry("HIT", "A direct cast."),
        entry("PERIODIC_EFFECT", "An effect tick."),
        entry("PROC", "An action returned by a hook."),
        entry("REFLECT", "A reflected action."),
        entry("REDIRECT", "A redirected share (Bulwark)."),
        entry("REPEAT", "A repeat cast."),
        entry("COST", "A cost payment."),
    ]
}

fn default_cond_subjects() -> Vec<RegistryEntry> {
    vec![
        entry("CASTER", "The acting creature."),
        entry("TARGET", "The creature acted on."),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_lists_ignore_the_file_and_are_not_written() {
        // A saved file with a stale talent list and a user-edited tag list.
        let saved = r#"{"combatTags":[{"value":"MINE","description":""}],"disciplines":[{"value":"BARD","description":""}]}"#;
        let registry: Registry = serde_json::from_str(saved).unwrap();
        assert_eq!(registry.combat_tags.len(), 1);
        assert_eq!(registry.disciplines.len(), 10);
        assert!(registry.disciplines.iter().all(|d| d.value != "BARD"));

        let written = to_pretty(&registry).unwrap();
        assert!(written.contains("\"combatTags\""));
        for key in BUILT_IN_KEYS {
            assert!(!written.contains(&format!("\"{}\"", key)), "{} was written", key);
        }
        // The frontend still gets them.
        let sent = serde_json::to_value(&registry).unwrap();
        assert_eq!(sent["modScales"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn creature_rarities_match_the_game_in_the_defaults_and_the_tracked_file() {
        let tracked: Registry =
            serde_json::from_str(include_str!("../../editor.registry.json")).unwrap();
        for registry in [default_registry(), tracked] {
            let values: Vec<_> =
                registry.creature_rarities.iter().map(|r| r.value.as_str()).collect();
            assert_eq!(values, ["COMMON", "UNCOMMON", "RARE", "EPIC", "MYTHIC"]);
        }
    }

    #[test]
    fn an_old_spell_schools_list_loads_as_elements() {
        let saved = r#"{"spellSchools":[{"value":"FIRE","description":"Hot."}]}"#;
        let registry: Registry = serde_json::from_str(saved).unwrap();
        assert_eq!(registry.elements.len(), 1);
        assert_eq!(registry.elements[0].description, "Hot.");

        let written = to_pretty(&registry).unwrap();
        assert!(written.contains("\"elements\""));
        assert!(!written.contains("spellSchools"));
    }
}
