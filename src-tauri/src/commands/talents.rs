use crate::{dal::Dal, talents};
use serde_json::Value;
use tauri::State;

#[tauri::command]
pub fn get_talents() -> Result<Value, String> {
    talents::read()
}

#[tauri::command]
pub fn save_talents(contents: String) -> Result<(), String> {
    talents::write(&contents)
}

/// Write `<gameInstallPath>/Data/talents.json` from the frontend-built export;
/// returns the written path for the confirmation message.
#[tauri::command]
pub fn export_talents(contents: String, dal: State<Dal>) -> Result<String, String> {
    talents::export(&dal.data_dir(), &contents).map(|p| p.display().to_string())
}
