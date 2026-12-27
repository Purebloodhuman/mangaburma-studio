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

struct SidecarState {
    child: Option<Child>,
    info: Option<EngineInfo>,
    stopping: bool,
}

pub struct SidecarManager {
    state: Mutex<SidecarState>,
    start_lock: Mutex<()>,
}

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(SidecarState {
                child: None,
                info: None,
                stopping: false,
            }),
            start_lock: Mutex::new(()),
        }
    }

    pub fn start(&self, data_dir: PathBuf) -> Result<EngineInfo, String> {
        let _guard_start = self
            .start_lock
            .lock()
            .map_err(|_| "Sidecar start lock poisoned".to_string())?;

        {
            let mut st = self
                .state
                .lock()
                .map_err(|_| "Sidecar state lock poisoned".to_string())?;
            if st.stopping {
                return Err("Application is shutting down".to_string());
            }
            if let Some(child) = st.child.as_mut() {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    st.child = None;
                    st.info = None;
                }
            } else {
                st.info = None;
            }
            if let (Some(existing), true) = (st.info.as_ref(), st.child.is_some()) {
                return Ok(existing.clone());
            }
        }

        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Failed to create app data directory: {e}"))?;

        let port = find_free_port()?;
        let token = generate_session_token();
        let port_str = port.to_string();

        // In dev/debug builds, always prefer live ml-engine/main.py with uvicorn --reload
        // so Python edits take effect immediately instead of being shadowed by a stale
        // PyInstaller binary in resources/ml-engine-bin/.
        let use_bundled = if cfg!(debug_assertions) {
            if resolve_ml_engine_dir().is_ok() {
                None
            } else {
                resolve_bundled_sidecar()
            }
        } else {
            resolve_bundled_sidecar()
        };

        let mut cmd = if let Some(bundled_bin) = use_bundled {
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

        {
            let mut st = self
                .state
                .lock()
                .map_err(|_| "Sidecar state lock poisoned".to_string())?;
            if st.stopping {
                drop(st);
                kill_child_tree(&mut child);
                return Err("Application is shutting down".to_string());
            }
            st.child = Some(child);
        }

        let ready = wait_for_port(&self.state, port, Duration::from_secs(35));

        let info = EngineInfo {
            base_url: format!("http://127.0.0.1:{port}"),
            token,
            data_dir: data_dir.to_string_lossy().to_string(),
            platform: std::env::consts::OS.to_string(),
            ready: true,
        };

        let mut maybe_kill: Option<Child> = None;
        let result = {
            let mut st = self
                .state
                .lock()
                .map_err(|_| "Sidecar state lock poisoned".to_string())?;
            if !ready || st.stopping || st.child.is_none() {
                maybe_kill = st.child.take();
                st.info = None;
                Err(format!(
                    "ML engine sidecar exited or failed to bind 127.0.0.1:{port} within 35s"
                ))
            } else {
                st.info = Some(info.clone());
                Ok(info)
            }
        };
        if let Some(mut c) = maybe_kill {
            kill_child_tree(&mut c);
        }
        result
    }

    pub fn get_info(&self) -> Option<EngineInfo> {
        let mut st = self.state.lock().ok()?;
        if st.stopping {
            return None;
        }
        match st.child.as_mut() {
            Some(child) => {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    st.child = None;
                    st.info = None;
                    return None;
                }
                st.info.clone()
            }
            None => {
                st.info = None;
                None
            }
        }
    }

    pub fn stop(&self) {
        let maybe_child = if let Ok(mut st) = self.state.lock() {
            st.stopping = true;
            st.info = None;
            st.child.take()
        } else {
            None
        };
        if let Some(mut child) = maybe_child {
            kill_child_tree(&mut child);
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
        // Terminate the entire process group (uvicorn reloader + worker + any CLI subprocess).
        // Pass `--` before `-<pid>` so BSD/macOS and Linux `kill` never parse `-<pid>` as a flag.
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill")
            .args(["-s", "TERM", "--", &pgid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let mut exited = false;
        for _ in 0..6 {
            if matches!(child.try_wait(), Ok(Some(_))) {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        if !exited {
            let _ = Command::new("kill")
                .args(["-s", "KILL", "--", &pgid])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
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

fn wait_for_port(state: &Mutex<SidecarState>, port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        // Abort immediately if shutting down or sidecar process crashed instead of freezing 35s
        {
            let Ok(mut st) = state.lock() else {
                return false;
            };
            if st.stopping {
                return false;
            }
            match st.child.as_mut() {
                Some(child) => {
                    if matches!(child.try_wait(), Ok(Some(_))) {
                        return false;
                    }
                }
                None => return false,
            }
        }
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            let Ok(mut st) = state.lock() else {
                return false;
            };
            return !st.stopping
                && matches!(st.child.as_mut().map(|c| c.try_wait()), Some(Ok(None)));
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
