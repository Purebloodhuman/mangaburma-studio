use rand::Rng;
use serde::Serialize;
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub base_url: String,
    pub token: String,
    pub data_dir: String,
    pub platform: String,
    pub ready: bool,
}

pub struct SidecarManager {
    child: Mutex<Option<Child>>,
    info: Mutex<Option<EngineInfo>>,
}

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            info: Mutex::new(None),
        }
    }

    pub fn start(&self, data_dir: PathBuf) -> Result<EngineInfo, String> {
        if let Ok(guard) = self.info.lock() {
            if let Some(existing) = guard.as_ref() {
                return Ok(existing.clone());
            }
        }

        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Failed to create app data directory: {e}"))?;

        let port = find_free_port()?;
        let token = generate_session_token();
        let port_str = port.to_string();

        let mut cmd = if let Some(bundled_bin) = resolve_bundled_sidecar() {
            let mut c = Command::new(&bundled_bin);
            if let Some(parent) = bundled_bin.parent() {
                c.current_dir(parent);
            }
            c.args(["--host", "127.0.0.1", "--port", &port_str]);
            c
        } else {
            let ml_dir = resolve_ml_engine_dir()?;
            let python_bin = resolve_python_binary(&ml_dir);
            let mut c = Command::new(&python_bin);
            #[allow(unused_mut)]
            let mut args = vec![
                "-m",
                "uvicorn",
                "main:app",
                "--host",
                "127.0.0.1",
                "--port",
                &port_str,
                "--log-level",
                "warning",
            ];

            #[cfg(debug_assertions)]
            args.extend([
                "--reload",
                "--reload-exclude",
                ".venv",
                "--reload-exclude",
                "tests",
                "--reload-exclude",
                "__pycache__",
            ]);

            c.current_dir(&ml_dir).args(&args);
            c
        };

        cmd.env("MANGABURMA_TOKEN", &token)
            .env("MANGABURMA_DATA_DIR", data_dir.to_string_lossy().as_ref())
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch ML engine sidecar: {e}"))?;

        if let Ok(mut guard) = self.child.lock() {
            *guard = Some(child);
        }

        let ready = wait_for_port(port, Duration::from_secs(35));

        let info = EngineInfo {
            base_url: format!("http://127.0.0.1:{port}"),
            token,
            data_dir: data_dir.to_string_lossy().to_string(),
            platform: std::env::consts::OS.to_string(),
            ready,
        };

        if let Ok(mut guard) = self.info.lock() {
            *guard = Some(info.clone());
        }

        Ok(info)
    }

    pub fn get_info(&self) -> Option<EngineInfo> {
        self.info.lock().ok().and_then(|g| g.clone())
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                #[cfg(target_os = "windows")]
                {
                    let pid = child.id().to_string();
                    let mut kill_cmd = Command::new("taskkill");
                    kill_cmd
                        .args(["/F", "/T", "/PID", &pid])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .creation_flags(CREATE_NO_WINDOW);
                    let _ = kill_cmd.status();
                }
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.stop();
    }
}

fn find_free_port() -> Result<u16, String> {
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Failed to allocate port: {e}"))?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|e| format!("Failed to read bound port: {e}"))
}

fn generate_session_token() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn wait_for_port(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return true;
        }
        thread::sleep(Duration::from_millis(150));
    }
    false
}

fn resolve_bundled_sidecar() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    let bin_name = "mangaburma-engine.exe";
    #[cfg(not(target_os = "windows"))]
    let bin_name = "mangaburma-engine";

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("resources").join("ml-engine-bin").join(bin_name));
            candidates.push(exe_dir.join("ml-engine-bin").join(bin_name));
            if let Some(parent) = exe_dir.parent() {
                candidates.push(parent.join("Resources").join("resources").join("ml-engine-bin").join(bin_name));
                candidates.push(parent.join("Resources").join("ml-engine-bin").join(bin_name));
            }
        }
    }

    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn resolve_ml_engine_dir() -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("ml-engine"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("ml-engine"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("ml-engine"));
            if let Some(parent) = exe_dir.parent() {
                candidates.push(parent.join("ml-engine"));
                if let Some(grandparent) = parent.parent() {
                    candidates.push(grandparent.join("ml-engine"));
                }
            }
        }
    }

    for candidate in candidates {
        if candidate.join("main.py").exists() {
            return Ok(candidate);
        }
    }

    Err("Could not locate ml-engine/main.py directory".to_string())
}

fn resolve_python_binary(ml_dir: &Path) -> PathBuf {
    #[cfg(target_os = "windows")]
    let venv_py = ml_dir.join(".venv").join("Scripts").join("python.exe");
    #[cfg(not(target_os = "windows"))]
    let venv_py = ml_dir.join(".venv").join("bin").join("python");

    if venv_py.exists() {
        return venv_py;
    }

    #[cfg(target_os = "windows")]
    {
        PathBuf::from("python")
    }
    #[cfg(not(target_os = "windows"))]
    {
        PathBuf::from("python3")
    }
}
