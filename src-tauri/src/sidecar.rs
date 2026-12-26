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

#[cfg(unix)]
use std::os::unix::process::CommandExt;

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
    start_lock: Mutex<()>,
}

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            child: Mutex::new(None),
            info: Mutex::new(None),
            start_lock: Mutex::new(()),
        }
    }

    pub fn start(&self, data_dir: PathBuf) -> Result<EngineInfo, String> {
        let _guard_start = self
            .start_lock
            .lock()
            .map_err(|_| "Sidecar start lock poisoned".to_string())?;

        if let Some(existing) = self.get_info() {
            return Ok(existing);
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

        #[cfg(unix)]
        cmd.process_group(0);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch ML engine sidecar: {e}"))?;

        let ready = wait_for_port(&mut child, port, Duration::from_secs(35));
        if !ready {
            kill_child_tree(&mut child);
            return Err(format!(
                "ML engine sidecar exited or failed to bind 127.0.0.1:{port} within 35s"
            ));
        }

        if let Ok(mut guard) = self.child.lock() {
            *guard = Some(child);
        }

        let info = EngineInfo {
            base_url: format!("http://127.0.0.1:{port}"),
            token,
            data_dir: data_dir.to_string_lossy().to_string(),
            platform: std::env::consts::OS.to_string(),
            ready: true,
        };

        if let Ok(mut guard) = self.info.lock() {
            *guard = Some(info.clone());
        }

        Ok(info)
    }

    pub fn get_info(&self) -> Option<EngineInfo> {
        // Verify tracked sidecar child is still alive; if it exited, clear cached info so retry restarts it
        if let Ok(mut child_guard) = self.child.lock() {
            if let Some(child) = child_guard.as_mut() {
                if let Ok(Some(_)) = child.try_wait() {
                    *child_guard = None;
                    if let Ok(mut info_guard) = self.info.lock() {
                        *info_guard = None;
                    }
                    return None;
                }
            }
        }
        self.info.lock().ok().and_then(|g| g.clone())
    }

    pub fn stop(&self) {
        if let Ok(mut info_guard) = self.info.lock() {
            *info_guard = None;
        }
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                kill_child_tree(&mut child);
            }
        }
    }
}

fn kill_child_tree(child: &mut Child) {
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
    #[cfg(unix)]
    {
        // Terminate the entire process group (uvicorn reloader + worker + any CLI subprocess)
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill")
            .args(["-TERM", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        thread::sleep(Duration::from_millis(120));
        let _ = Command::new("kill")
            .args(["-KILL", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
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

fn wait_for_port(child: &mut Child, port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        // Abort immediately if the sidecar process crashed instead of freezing for 35s
        if let Ok(Some(_)) = child.try_wait() {
            return false;
        }
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            // Confirm our own child is still alive after TCP connect
            if let Ok(Some(_)) = child.try_wait() {
                return false;
            }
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
