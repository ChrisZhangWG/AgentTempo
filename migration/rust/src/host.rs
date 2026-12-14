use crate::index::Result;
use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
};
static HOST: OnceLock<(PathBuf, bool)> = OnceLock::new();
pub fn active() -> bool {
    HOST.get().is_some()
}
pub fn shadow() -> bool {
    HOST.get().is_some_and(|(_, s)| *s)
}
pub fn home(root: &Path) -> &Path {
    HOST.get().map(|v| v.0.as_path()).unwrap_or(root)
}
pub fn start(test: bool) -> Result<()> {
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("Missing home")?).canonicalize()?;
    let root = home.join("Library/Application Support/AgentTempo/state");
    if root.canonicalize()? != root || !home.join(".codex/sessions").is_dir() {
        return Err("Unexpected host paths".into());
    }
    crate::store::read(&root)?;
    HOST.set((home, test)).unwrap();
    crate::http::serve(&root)
}

// macOS can retain the buffers from parsing old attachments long after startup.
// Ask the allocator to discard free pages once the initial scan has finished.
pub fn trim() {
    #[cfg(target_os = "macos")]
    if active() {
        unsafe extern "C" {
            fn malloc_zone_pressure_relief(zone: *mut libc::c_void, goal: usize) -> usize;
        }
        // NULL selects all zones and zero releases as much unused storage as possible.
        unsafe {
            malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
        }
    }
}
