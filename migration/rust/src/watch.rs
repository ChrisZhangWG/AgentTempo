// macOS vnode notifications arrive while the writer is still open.
// The queue owns no extra threads. Dropping a File unregisters its descriptor.
use crate::rollout::{rollout_id, Cursor};
use libc::{
    kevent, EVFILT_VNODE, EV_ADD, EV_CLEAR, EV_ERROR, NOTE_ATTRIB, NOTE_DELETE, NOTE_EXTEND,
    NOTE_RENAME, NOTE_REVOKE, NOTE_WRITE,
};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io,
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawFd, FromRawFd},
    },
    path::{Path, PathBuf},
    ptr,
    time::{Duration, Instant},
};
const GONE: u32 = NOTE_DELETE | NOTE_RENAME | NOTE_REVOKE;
struct Queue(File);
impl Queue {
    fn new() -> io::Result<Self> {
        // SAFETY: successful kqueue returns a fresh descriptor owned by this object.
        let fd = unsafe { libc::kqueue() };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(unsafe { File::from_raw_fd(fd) }))
    }
    fn attach(&self, path: &Path) -> io::Result<File> {
        let f = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_EVTONLY | libc::O_NOFOLLOW)
            .open(path)?;
        let change = kevent {
            ident: f.as_raw_fd() as usize,
            filter: EVFILT_VNODE,
            flags: EV_ADD | EV_CLEAR,
            fflags: GONE | NOTE_WRITE | NOTE_EXTEND | NOTE_ATTRIB,
            data: 0,
            udata: ptr::null_mut(),
        };
        // SAFETY: one initialized change, no output buffers. kevent copies the record.
        if unsafe {
            libc::kevent(
                self.0.as_raw_fd(),
                &change,
                1,
                ptr::null_mut(),
                0,
                ptr::null(),
            )
        } < 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(f)
    }
    fn next(&self, d: Duration) -> io::Result<Option<(i32, bool)>> {
        let ts = libc::timespec {
            tv_sec: d.as_secs() as _,
            tv_nsec: d.subsec_nanos() as _,
        };
        let mut event = std::mem::MaybeUninit::<kevent>::uninit();
        // SAFETY: kevent writes exactly one record on a positive return.
        let n = unsafe {
            libc::kevent(
                self.0.as_raw_fd(),
                ptr::null(),
                0,
                event.as_mut_ptr(),
                1,
                &ts,
            )
        };
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        if n == 0 {
            return Ok(None);
        }
        let e = unsafe { event.assume_init() };
        Ok(Some((
            e.ident as i32,
            e.fflags & GONE != 0 || e.flags & EV_ERROR != 0,
        )))
    }
}
fn inventory(
    path: &Path,
    dirs: &mut Vec<PathBuf>,
    files: &mut Vec<(i64, i64, PathBuf, u64, u64)>,
) -> io::Result<()> {
    dirs.push(path.to_owned());
    for item in fs::read_dir(path)? {
        let e = item?;
        let kind = e.file_type()?;
        if kind.is_dir() {
            inventory(&e.path(), dirs, files)?
        } else if kind.is_file()
            && e.file_name().to_string_lossy().starts_with("rollout-")
            && e.path().extension().is_some_and(|s| s == "jsonl")
        {
            let m = e.metadata()?;
            files.push((m.mtime(), m.mtime_nsec(), e.path(), m.ino(), m.len()))
        }
    }
    Ok(())
}
#[derive(Default)]
struct Entry {
    cursor: Cursor,
    last: Option<serde_json::Value>,
}
fn update(
    path: &Path,
    rec: &mut Entry,
    send: &mut impl FnMut(&serde_json::Value),
) -> io::Result<()> {
    let v = rec.cursor.read(path)?;
    if rec.last.as_ref() != Some(&v) {
        send(&v);
        rec.last = Some(v)
    }
    Ok(())
}
pub fn run(root: &Path, retained: &[String]) -> io::Result<()> {
    observe(root, None, || retained.to_vec(), |v| println!("{}", v))
}
// A resumed chat may be older than the newest 128 files. Reserve room
// for directory watches, sockets and transient reads. Only raise this
// process's soft limit, never the system or hard limit.
fn watch_budget() -> usize {
    // SAFETY: getrlimit initializes the struct on success, and the requested
    // soft limit is bounded by both the current hard limit and 1024.
    unsafe {
        let mut limits = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limits) != 0 {
            return 128;
        }
        let target = limits.rlim_max.min(1024);
        if limits.rlim_cur < target {
            limits.rlim_cur = target;
            if libc::setrlimit(libc::RLIMIT_NOFILE, &limits) != 0 {
                return 128;
            }
        }
        limits.rlim_cur.saturating_sub(256).clamp(128, 768) as usize
    }
}
pub fn observe(
    root: &Path,
    names: Option<&Path>,
    mut retain_ids: impl FnMut() -> Vec<String>,
    mut send: impl FnMut(&serde_json::Value),
) -> io::Result<()> {
    let root = root.canonicalize()?;
    let q = Queue::new()?;
    let budget = watch_budget();
    let mut index_handle: Option<File> = None;
    let mut parent_handle: Option<File> = None;
    let mut handles = HashMap::<PathBuf, File>::new();
    let mut records = HashMap::<PathBuf, Entry>::new();
    let mut first = true;
    let mut deadline = Instant::now();
    loop {
        if Instant::now() >= deadline {
            if let Some(path) = names {
                let ino = path
                    .symlink_metadata()
                    .ok()
                    .filter(|m| m.is_file())
                    .map(|m| m.ino());
                if ino
                    != index_handle
                        .as_ref()
                        .and_then(|f| f.metadata().ok())
                        .map(|m| m.ino())
                {
                    index_handle = ino.and_then(|_| q.attach(path).ok());
                    send(&json!({"namesChanged":true}));
                }
                // A fresh profile may not have an index until its first chat.
                if index_handle.is_some() {
                    parent_handle = None;
                } else if parent_handle.is_none() {
                    parent_handle = path.parent().and_then(|parent| q.attach(parent).ok());
                    if parent_handle.is_some() && path.is_file() && ino.is_none() {
                        continue;
                    }
                }
            }
            let mut dirs = vec![];
            let mut files = vec![];
            if inventory(&root, &mut dirs, &mut files).is_err() {
                // A temporarily unavailable source must not be reported as a mass deletion.
                std::thread::sleep(Duration::from_secs(1));
                continue;
            }
            files.sort_unstable_by(|a, b| b.cmp(a));
            // Bound metadata retained by this process, even for multi-year archives.
            let ids = retain_ids();
            let retained: HashSet<_> = ids.iter().map(String::as_str).collect();
            if crate::host::active() {
                let floor = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs() as i64
                    - 7 * 86400;
                files.retain(|item| {
                    item.0 >= floor || rollout_id(&item.2).is_some_and(|id| retained.contains(id))
                });
            }
            files = files
                .into_iter()
                .enumerate()
                .filter_map(|(i, item)| {
                    let keep = i < 100
                        || rollout_id(&item.2).is_some_and(|id| retained.contains(id))
                        || records
                            .get(&item.2)
                            .and_then(|r| r.last.as_ref())
                            .is_some_and(|v| v["state"] == "running" || v["state"] == "waiting");
                    keep.then_some(item)
                })
                .collect();
            let all: HashSet<_> = files.iter().map(|x| x.2.clone()).collect();
            records.retain(|p, _| {
                if all.contains(p) {
                    true
                } else {
                    send(&json!({"removed":p}));
                    false
                }
            });
            let priority = |p: &PathBuf| {
                records
                    .get(p)
                    .and_then(|r| r.last.as_ref())
                    .is_some_and(|v| v["state"] == "running" || v["state"] == "waiting")
            };
            files.sort_by_key(|x| !priority(&x.2));
            // Prefer recent directories if the descriptor budget is tight.
            dirs.sort_unstable_by(|a, b| b.cmp(a));
            // Watch date parents too, to catch month and day rollover.
            let parents: Vec<_> = dirs
                .first()
                .into_iter()
                .flat_map(|p| p.ancestors())
                .take_while(|p| p.starts_with(&root))
                .take(4)
                .map(Path::to_owned)
                .collect();
            let wanted: HashSet<_> = std::iter::once(root.clone())
                .chain(parents)
                .chain(dirs.into_iter().take(96))
                .chain(files.iter().take(budget).map(|x| x.2.clone()))
                .collect();
            handles.retain(|p, f| {
                wanted.contains(p)
                    && fs::metadata(p)
                        .ok()
                        .zip(f.metadata().ok())
                        .is_some_and(|(a, b)| a.ino() == b.ino())
            });
            let mut retry = false;
            let mut attached_directory = false;
            for p in wanted {
                if !handles.contains_key(&p) {
                    match q.attach(&p) {
                        Ok(h) => {
                            attached_directory |= h.metadata().is_ok_and(|m| m.is_dir());
                            handles.insert(p, h);
                        }
                        Err(_) => retry = true,
                    }
                }
            }
            for (secs, nanos, path, ino, size) in files {
                if let Some(e) = records.get(&path) {
                    if e.cursor.unchanged(secs, nanos, ino, size)
                        && e.last.as_ref().is_some_and(|v| v["state"] != "running")
                    {
                        continue;
                    }
                }
                if update(&path, records.entry(path.clone()).or_default(), &mut send).is_err() {
                    retry = true
                }
            }
            // A child may have appeared between read_dir and kevent(EV_ADD).
            // Reconcile once with the new directory watches already armed.
            if attached_directory {
                deadline = Instant::now();
                continue;
            }
            if first {
                send(&json!({"ready":true,"files":records.len(),"handles":handles.len()}));
                first = false
            }
            deadline = Instant::now() + Duration::from_secs(if retry { 2 } else { 60 });
        }
        match q.next(deadline.saturating_duration_since(Instant::now())) {
            Ok(Some((fd, dead))) => {
                if parent_handle.as_ref().is_some_and(|f| f.as_raw_fd() == fd) {
                    if dead {
                        parent_handle = None;
                    }
                    if names.is_some_and(|path| path.is_file()) {
                        deadline = Instant::now();
                    }
                    continue;
                }
                if index_handle.as_ref().is_some_and(|f| f.as_raw_fd() == fd) {
                    if dead {
                        index_handle = None;
                        deadline = Instant::now();
                    }
                    send(&json!({"namesChanged":true}));
                    continue;
                }
                if let Some((p, _)) = handles.iter().find(|(_, h)| h.as_raw_fd() == fd) {
                    if dead || !records.contains_key(p) {
                        deadline = Instant::now()
                    } else if update(p, records.get_mut(p).unwrap(), &mut send).is_err() {
                        deadline = Instant::now() + Duration::from_millis(200)
                    }
                }
            }
            Ok(None) => {}
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
}

// Resolve an explicitly retained older session before the next reconciliation.
// Only inspect matching files, never parse the entire archive for one ID.
pub fn supplement(
    dir: &Path,
    ids: &HashSet<&str>,
    files: &mut serde_json::Map<String, serde_json::Value>,
) -> io::Result<()> {
    if ids.is_empty() || !dir.is_dir() {
        return Ok(());
    }
    let mut candidates = vec![];
    inventory(dir, &mut vec![], &mut candidates)?;
    for (_, _, path, _, _) in candidates {
        if rollout_id(&path).is_some_and(|id| ids.contains(id)) {
            if let Ok(v) = Cursor::default().read(&path) {
                files.insert(path.to_string_lossy().into_owned(), v);
            }
        }
    }
    Ok(())
}
