fn main() {
    let _ = std::fs::create_dir_all("resources/ml-engine-bin");
    tauri_build::build()
}
