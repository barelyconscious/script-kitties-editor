use std::{fs, path::PathBuf, sync::Arc};

use crate::{
    dal::{records::save_record, Dal},
    model::Biogram,
};

impl Dal {
    fn biograms_path(&self) -> PathBuf {
        self.data_dir().join("biograms.json")
    }

    pub fn get_biograms(&self) -> Result<Arc<Vec<Biogram>>, String> {
        if let Some(hit) = self.biograms.get(&()) {
            return Ok(hit);
        }
        let path = self.biograms_path();
        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        let list: Vec<Biogram> = serde_json::from_str(&contents)
            .map_err(|e| format!("failed to parse {}: {}", path.display(), e))?;
        let arc = Arc::new(list);
        self.biograms.insert((), arc.clone());
        Ok(arc)
    }

    pub fn save_biogram(&self, biogram: Biogram) -> Result<(), String> {
        let path = self.biograms_path();

        let contents = fs::read_to_string(&path)
            .map_err(|e| format!("failed to read {}: {}", path.display(), e))?;
        let list = save_record(&path, &contents, biogram, |r| &r.id)?;
        self.biograms.insert((), Arc::new(list));
        Ok(())
    }
}
