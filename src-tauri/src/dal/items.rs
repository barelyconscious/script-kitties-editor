use std::{fs, path::PathBuf, sync::Arc};

use crate::{
    dal::{records::save_record, Dal},
    model::Item,
};

impl Dal {
    fn items_path(&self) -> PathBuf {
        self.data_dir().join("items.json")
    }

    pub fn get_items(&self) -> Result<Arc<Vec<Item>>, String> {
        if let Some(hit) = self.items.get(&()) {
            return Ok(hit);
        }
        let path = self.items_path();
        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        let list: Vec<Item> = serde_json::from_str(&contents)
            .map_err(|e| format!("failed to parse {}: {}", path.display(), e))?;
        let arc = Arc::new(list);
        self.items.insert((), arc.clone());
        Ok(arc)
    }

    pub fn save_item(&self, item: Item) -> Result<(), String> {
        let path = self.items_path();

        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        let list = save_record(&path, &contents, item, |r| &r.id)?;
        self.items.insert((), Arc::new(list));
        Ok(())
    }
}
