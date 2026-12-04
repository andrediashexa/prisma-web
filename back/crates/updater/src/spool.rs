//! The directory the back end and the updater share, and the only way between them: the back
//! end drops a request naming a version; the updater writes each phase to a status file the back
//! end streams. Nothing in it is ever run. Files are written whole (a temporary file renamed).
//!
//! ```text
//! requests/<id>.json   the back end's request: id, version, user
//! status/<id>.json     the updater's phases
//! audited/<id>         the back end has recorded the outcome in the audit log
//! heartbeat            the updater is alive: the time of its last look
//! ```

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::{parse_version, Phase, Request, Status, Step};

/// An updater that has not looked for this long is not running.
pub const ALIVE: Duration = Duration::from_secs(30);

pub struct Spool {
    pub dir: PathBuf,
}

/// An id is a file name: a uuid's characters only.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    let mut f = fs::File::create(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    fs::rename(tmp, path)
}

impl Spool {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Spool { dir: dir.into() }
    }

    fn sub(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    /// The updater makes the directories: the back end (another user) writes requests and
    /// markers, and reads the status.
    pub fn create(&self) -> std::io::Result<()> {
        for (d, mode) in [("requests", 0o1777), ("status", 0o755), ("audited", 0o1777)] {
            let p = self.sub(d);
            fs::create_dir_all(&p)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&p, fs::Permissions::from_mode(mode))?;
            }
        }
        Ok(())
    }

    // --- The back end's side -------------------------------------------------

    /// Is the updater there: its heartbeat is recent.
    pub fn alive(&self) -> bool {
        fs::metadata(self.sub("heartbeat"))
            .and_then(|m| m.modified())
            .is_ok_and(|t| SystemTime::now().duration_since(t).unwrap_or_default() < ALIVE)
    }

    /// An update is asked for or running: a request not taken yet, or a status not finished.
    pub fn busy(&self) -> bool {
        let pending = fs::read_dir(self.sub("requests")).is_ok_and(|mut d| d.any(|e| e.is_ok_and(|e| e.path().extension().is_some_and(|x| x == "json"))));
        pending || self.all().iter().any(|s| !s.finished())
    }

    /// Drops a request; Err when one is pending or running already.
    pub fn submit(&self, req: &Request) -> Result<(), String> {
        if !valid_id(&req.id) || parse_version(&req.version).is_none() {
            return Err("not a request".into());
        }
        if self.busy() {
            return Err("an update is already asked for or running".into());
        }
        let body = serde_json::to_vec(req).map_err(|e| e.to_string())?;
        write_whole(&self.sub("requests").join(format!("{}.json", req.id)), &body).map_err(|e| e.to_string())
    }

    pub fn status(&self, id: &str) -> Option<Status> {
        if !valid_id(id) {
            return None;
        }
        let bytes = fs::read(self.sub("status").join(format!("{id}.json"))).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Every update the spool holds, oldest first.
    pub fn all(&self) -> Vec<Status> {
        let mut out: Vec<(SystemTime, Status)> = fs::read_dir(self.sub("status"))
            .map(|d| {
                d.filter_map(Result::ok)
                    .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
                    .filter_map(|e| {
                        let t = e.metadata().and_then(|m| m.created().or_else(|_| m.modified())).ok()?;
                        let s: Status = serde_json::from_slice(&fs::read(e.path()).ok()?).ok()?;
                        Some((t, s))
                    })
                    .collect()
            })
            .unwrap_or_default();
        out.sort_by_key(|(t, s)| (*t, s.steps.first().map(|x| x.at.clone())));
        out.into_iter().map(|(_, s)| s).collect()
    }

    pub fn latest(&self) -> Option<Status> {
        self.all().into_iter().max_by(|a, b| a.steps.first().map(|s| &s.at).cmp(&b.steps.first().map(|s| &s.at)))
    }

    /// Finished updates whose outcome the back end has not recorded yet.
    pub fn unaudited(&self) -> Vec<Status> {
        self.all().into_iter().filter(|s| s.finished() && !self.sub("audited").join(&s.id).exists()).collect()
    }

    pub fn mark_audited(&self, id: &str) {
        if valid_id(id) {
            let _ = fs::write(self.sub("audited").join(id), b"");
        }
    }

    // --- The updater's side --------------------------------------------------

    pub fn beat(&self) {
        let _ = write_whole(&self.sub("heartbeat"), now().as_bytes());
    }

    /// The requests waiting, oldest first, taken out of the spool. A file that is not a request
    /// is dropped.
    pub fn take(&self) -> Vec<Request> {
        let mut files: Vec<(SystemTime, PathBuf)> = fs::read_dir(self.sub("requests"))
            .map(|d| {
                d.filter_map(Result::ok)
                    .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
                    .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH), e.path()))
                    .collect()
            })
            .unwrap_or_default();
        files.sort();
        files
            .into_iter()
            .filter_map(|(_, p)| {
                let r = fs::read(&p).ok().and_then(|b| serde_json::from_slice::<Request>(&b).ok());
                let _ = fs::remove_file(&p);
                r.filter(|r| valid_id(&r.id) && !r.user.is_empty())
            })
            .collect()
    }

    pub fn write(&self, s: &Status) {
        if let Ok(body) = serde_json::to_vec_pretty(s) {
            if let Err(e) = write_whole(&self.sub("status").join(format!("{}.json", s.id)), &body) {
                eprintln!("cannot write the status of {}: {e}", s.id);
            }
        }
    }

    /// At start: an update left unfinished was cut short by the updater stopping.
    pub fn recover(&self) {
        for mut s in self.all().into_iter().filter(|s| !s.finished()) {
            s.steps.push(Step { phase: Phase::Failed, at: now(), message: "the updater stopped during the update: check the version running and docs/deploy.md".into() });
            self.write(&s);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spool(name: &str) -> Spool {
        let dir = std::env::temp_dir().join(format!("pw-spool-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let s = Spool::new(dir);
        s.create().unwrap();
        s
    }

    fn req(id: &str, v: &str) -> Request {
        Request { id: id.into(), version: v.into(), user: "admin".into() }
    }

    #[test]
    fn one_update_at_a_time() {
        let s = spool("one");
        assert!(!s.busy() && !s.alive());
        s.submit(&req("a1", "0.57.0")).unwrap();
        assert!(s.busy());
        assert_eq!(s.submit(&req("b2", "0.57.0")).unwrap_err(), "an update is already asked for or running");
        let taken = s.take();
        assert_eq!(taken, [req("a1", "0.57.0")]);
        let mut st = Status { id: "a1".into(), version: "0.57.0".into(), from: "0.56.0".into(), user: "admin".into(), steps: vec![Step { phase: Phase::Requested, at: now(), message: String::new() }] };
        s.write(&st);
        assert!(s.busy(), "running");
        assert!(s.submit(&req("b2", "0.57.0")).is_err());
        st.steps.push(Step { phase: Phase::Done, at: now(), message: String::new() });
        s.write(&st);
        assert!(!s.busy());
        assert_eq!(s.unaudited().len(), 1);
        s.mark_audited("a1");
        assert!(s.unaudited().is_empty());
        s.beat();
        assert!(s.alive());
    }

    #[test]
    fn a_request_names_a_version_and_nothing_else() {
        let s = spool("bad");
        assert!(s.submit(&req("../x", "0.57.0")).is_err());
        assert!(s.submit(&req("a1", "0.57.0; rm -rf /")).is_err());
        fs::write(s.sub("requests").join("x.json"), b"{\"cmd\": \"sh\"}").unwrap();
        assert!(s.take().is_empty(), "not a request: dropped");
        assert!(!s.busy());
    }

    #[test]
    fn an_update_cut_short_is_marked_failed_at_start() {
        let s = spool("cut");
        s.write(&Status { id: "c3".into(), version: "0.57.0".into(), from: "0.56.0".into(), user: "admin".into(), steps: vec![Step { phase: Phase::Pulling, at: now(), message: String::new() }] });
        s.recover();
        assert_eq!(s.status("c3").unwrap().phase(), Some(Phase::Failed));
    }
}
