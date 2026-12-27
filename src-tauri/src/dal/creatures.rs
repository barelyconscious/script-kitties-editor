use std::{fs, path::PathBuf, sync::Arc};

use crate::{
    dal::{records::save_record, Dal},
    model::Creature,
};

impl Dal {
    fn creatures_path(&self) -> PathBuf {
        self.data_dir().join("creatures.json")
    }

    /// The creature list, never older than the file time `data_file_mtime` gave before
    /// the call. A creature tab whose file time moved reads this to see whether its own
    /// record changed, so a cached list from before an edit the watcher hasn't reported
    /// would make it overwrite that edit without asking.
    pub fn get_creatures(&self) -> Result<Arc<Vec<Creature>>, String> {
        let mtime = self.data_file_mtime("creatures");
        if let Some((read_at, hit)) = self.creatures.get(&()) {
            if read_at == mtime {
                return Ok(hit);
            }
        }
        let path = self.creatures_path();
        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        let list: Vec<Creature> = serde_json::from_str(&contents)
            .map_err(|e| format!("failed to parse {}: {}", path.display(), e))?;
        let arc = Arc::new(list);
        self.creatures.insert((), (mtime, arc.clone()));
        Ok(arc)
    }

    pub fn save_creature(&self, creature: Creature) -> Result<(), String> {
        let path = self.creatures_path();

        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        save_record(&path, &contents, creature, |r| &r.id)?;
        self.creatures.invalidate(&());
        Ok(())
    }
}
