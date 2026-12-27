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

#[cfg(target_os = "windows")]
mod win_job {
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct JobGuard(HANDLE);

    unsafe impl Send for JobGuard {}

    impl JobGuard {
        pub fn create_and_assign(child: &Child) -> Option<Self> {
            unsafe {
                let job = CreateJobObjectW(ptr::null(), ptr::null());
                if job.is_null() {
                    return None;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    CloseHandle(job);
                    return None;
                }
                let assigned = AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE);
                if assigned == 0 {
                    CloseHandle(job);
                    return None;
                }
                Some(Self(job))
            }
        }
    }

    impl Drop for JobGuard {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

struct SidecarState {
    child: Option<Child>,
    #[cfg(target_os = "windows")]
    job: Option<win_job::JobGuard>,
    info: Option<EngineInfo>,
    shutting_down: bool,
    updating: bool,
}

impl SidecarState {
    fn is_blocked(&self) -> bool {
        self.shutting_down || self.updating
    }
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
                #[cfg(target_os = "windows")]
                job: None,
                info: None,
                shutting_down: false,
                updating: false,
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
            if st.is_blocked() {
                return Err("Application is shutting down".to_string());
            }
            if let Some(child) = st.child.as_mut() {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    st.child = None;
                    #[cfg(target_os = "windows")]
                    {
                        st.job = None;
                    }
                    st.info = None;
                }
            } else {
                #[cfg(target_os = "windows")]
                {
                    st.job = None;
                }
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

        #[cfg(target_os = "windows")]
        let job = win_job::JobGuard::create_and_assign(&child);

        {
            let mut st = self
                .state
                .lock()
                .map_err(|_| "Sidecar state lock poisoned".to_string())?;
            if st.is_blocked() {
                drop(st);
                #[cfg(target_os = "windows")]
                drop(job);
                kill_child_tree(&mut child);
                return Err("Application is shutting down".to_string());
            }
            st.child = Some(child);
            #[cfg(target_os = "windows")]
            {
                st.job = job;
            }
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
        #[cfg(target_os = "windows")]
        let mut maybe_job: Option<win_job::JobGuard> = None;
        let result = {
            let mut st = self
                .state
                .lock()
                .map_err(|_| "Sidecar state lock poisoned".to_string())?;
            if !ready || st.is_blocked() || st.child.is_none() {
                maybe_kill = st.child.take();
                #[cfg(target_os = "windows")]
                {
                    maybe_job = st.job.take();
                }
                st.info = None;
                Err(format!(
                    "ML engine sidecar exited or failed to bind 127.0.0.1:{port} within 35s"
                ))
            } else {
                st.info = Some(info.clone());
                Ok(info)
            }
        };
        #[cfg(target_os = "windows")]
        drop(maybe_job);
        if let Some(mut c) = maybe_kill {
            kill_child_tree(&mut c);
        }
        result
    }

    pub fn get_info(&self) -> Option<EngineInfo> {
        let mut st = self.state.lock().ok()?;
        if st.is_blocked() {
            return None;
        }
        match st.child.as_mut() {
            Some(child) => {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    st.child = None;
                    #[cfg(target_os = "windows")]
                    {
                        st.job = None;
                    }
                    st.info = None;
                    return None;
                }
                st.info.clone()
            }
            None => {
                #[cfg(target_os = "windows")]
                {
                    st.job = None;
                }
                st.info = None;
                None
            }
        }
    }

    pub fn stop(&self) {
        #[cfg(target_os = "windows")]
        let (maybe_child, maybe_job) = if let Ok(mut st) = self.state.lock() {
            st.shutting_down = true;
            st.info = None;
            (st.child.take(), st.job.take())
        } else {
            (None, None)
        };
        #[cfg(not(target_os = "windows"))]
        let maybe_child = if let Ok(mut st) = self.state.lock() {
            st.shutting_down = true;
            st.info = None;
            st.child.take()
        } else {
            None
        };
        #[cfg(target_os = "windows")]
        drop(maybe_job);
        if let Some(mut child) = maybe_child {
            kill_child_tree(&mut child);
        }
    }

    pub fn stop_for_update(&self) {
        #[cfg(target_os = "windows")]
        let (maybe_child, maybe_job) = if let Ok(mut st) = self.state.lock() {
            if st.shutting_down {
                return;
            }
            st.updating = true;
            st.info = None;
            (st.child.take(), st.job.take())
        } else {
            return;
        };
        #[cfg(not(target_os = "windows"))]
        let maybe_child = if let Ok(mut st) = self.state.lock() {
            if st.shutting_down {
                return;
            }
            st.updating = true;
            st.info = None;
            st.child.take()
        } else {
            return;
        };
        #[cfg(target_os = "windows")]
        drop(maybe_job);
        if let Some(mut child) = maybe_child {
            kill_child_tree(&mut child);
        }

        // Wait for any concurrent start() that aborted on is_blocked() to finish.
        if let Ok(_guard_start) = self.start_lock.lock() {
            #[cfg(target_os = "windows")]
            let (stray_child, stray_job) = if let Ok(mut st) = self.state.lock() {
                st.info = None;
                st.updating = false;
                (st.child.take(), st.job.take())
            } else {
                (None, None)
            };
            #[cfg(not(target_os = "windows"))]
            let stray_child = if let Ok(mut st) = self.state.lock() {
                st.info = None;
                st.updating = false;
                st.child.take()
            } else {
                None
            };
            #[cfg(target_os = "windows")]
            drop(stray_job);
            if let Some(mut child) = stray_child {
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
            if st.is_blocked() {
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
            return !st.is_blocked()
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

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn job_guard_terminates_child_on_drop() {
        let mut child = Command::new("cmd")
            .args(["/c", "ping -n 10 127.0.0.1 >nul"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .expect("failed to spawn test child");

        let guard = win_job::JobGuard::create_and_assign(&child);
        assert!(guard.is_some(), "expected JobGuard to assign child process");

        drop(guard);

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut exited = false;
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }

        if !exited {
            let _ = child.kill();
            let _ = child.wait();
        }
        assert!(exited, "expected child to exit within 2s after JobGuard drop");
    }
}
