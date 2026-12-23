use std::{fs, path::PathBuf, sync::Arc};

use crate::{
    dal::{records::save_record, Dal},
    model::Creature,
};

impl Dal {
    fn creatures_path(&self) -> PathBuf {
        self.data_dir().join("creatures.json")
    }

    pub fn get_creatures(&self) -> Result<Arc<Vec<Creature>>, String> {
        if let Some(hit) = self.creatures.get(&()) {
            return Ok(hit);
        }
        let path = self.creatures_path();
        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        let list: Vec<Creature> = serde_json::from_str(&contents)
            .map_err(|e| format!("failed to parse {}: {}", path.display(), e))?;
        let arc = Arc::new(list);
        self.creatures.insert((), arc.clone());
        Ok(arc)
    }

    pub fn save_creature(&self, creature: Creature) -> Result<(), String> {
        let path = self.creatures_path();

        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        let list = save_record(&path, &contents, creature, |r| &r.id)?;
        self.creatures.insert((), Arc::new(list));
        Ok(())
    }
}
