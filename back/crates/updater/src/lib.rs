//! prisma-web's updater (#103): the only service with the Docker socket. It takes an update
//! request from a spool directory it shares with the back end, and nothing else: a version, never
//! a command, an image name or a path. It checks the release on GitHub and each image's cosign
//! signature, backs the database up, pulls `back` and `front` by digest, swaps them, waits for
//! `/api/health` to answer the new version, and puts the previous version back when it does not.
//! Every phase goes to a status file the back end streams to the page.
//!
//! The procedure (`update`) is written against `Host`, so the tests run it against a fake Docker
//! and a fake GitHub; `host::Real` is the box's.

pub mod host;
pub mod spool;

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// The repository whose releases and workflow identity are trusted.
pub const REPO: &str = "andrediashexa/prisma-web";
/// The images a release is made of; `updater` is replaced last, after `back` is healthy.
pub const COMPONENTS: [&str; 3] = ["back", "front", "updater"];
/// How long the new version has to answer `/api/health`.
pub const HEALTH_TIMEOUT: Duration = Duration::from_secs(180);
/// The database backups kept.
pub const BACKUPS_KEPT: usize = 3;

/// `X.Y.Z`, nothing else: a tag, a pre-release or a suffix is not a version to install.
pub fn parse_version(v: &str) -> Option<(u32, u32, u32)> {
    let mut it = v.split('.');
    let mut n = || it.next().filter(|p| !p.is_empty() && p.len() <= 6 && p.bytes().all(|b| b.is_ascii_digit())).and_then(|p| p.parse().ok());
    let out = (n()?, n()?, n()?);
    it.next().is_none().then_some(out)
}

/// The version a running back end reports, its suffix aside (`0.55.0`, `0.55.0-dev`).
pub fn installed_triplet(v: &str) -> Option<(u32, u32, u32)> {
    parse_version(v.split(['-', '+']).next().unwrap_or_default())
}

/// The image of a component, by its repository on GHCR.
pub fn image(component: &str) -> String {
    format!("ghcr.io/{REPO}-{component}")
}

/// The identity a release image's keyless signature must carry: this repository's CI workflow,
/// run for the tag.
pub fn signer(version: &str) -> String {
    format!("https://github.com/{REPO}/.github/workflows/ci.yml@refs/tags/{version}")
}

pub const OIDC_ISSUER: &str = "https://token.actions.githubusercontent.com";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Requested,
    Verifying,
    Refused,
    BackingUp,
    Pulling,
    Replacing,
    Checking,
    Done,
    RollingBack,
    RolledBack,
    /// The rollback itself failed: the manual steps of docs/deploy.md are needed.
    Failed,
}

impl Phase {
    pub fn terminal(self) -> bool {
        matches!(self, Phase::Refused | Phase::Done | Phase::RolledBack | Phase::Failed)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    pub phase: Phase,
    pub at: String,
    pub message: String,
}

/// What the back end asks: a version, who asked, and the id it answered with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Request {
    pub id: String,
    pub version: String,
    pub user: String,
}

/// An update as the back end reads it. Never a secret in it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Status {
    pub id: String,
    pub version: String,
    #[serde(default)]
    pub from: String,
    pub user: String,
    pub steps: Vec<Step>,
}

impl Status {
    pub fn phase(&self) -> Option<Phase> {
        self.steps.last().map(|s| s.phase)
    }

    pub fn finished(&self) -> bool {
        self.phase().is_some_and(Phase::terminal)
    }
}

/// A release as GitHub has it, with the digests its `images.json` lists.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Release {
    pub tag: String,
    pub draft: bool,
    pub prerelease: bool,
    /// (component, `sha256:...`).
    pub images: Vec<(String, String)>,
}

/// What the procedure needs of the box: Docker, GitHub, the database and a clock.
pub trait Host {
    /// The version `/api/health` answers, or None while it does not answer.
    fn health(&mut self) -> Option<String>;
    /// The version compose runs now (`version.env`), "local" for images built on the box.
    fn deployed(&mut self) -> String;
    fn release(&mut self, version: &str) -> Result<Release, String>;
    /// cosign: the image at `digest` is signed by `signer(version)`.
    fn verify(&mut self, component: &str, digest: &str, version: &str) -> Result<(), String>;
    fn free_mb(&mut self) -> Result<u64, String>;
    /// A `pg_dump` of the database; its file's name.
    fn backup(&mut self) -> Result<String, String>;
    fn prune_backups(&mut self, keep: usize) -> Result<(), String>;
    /// Pulls `image(component)@digest` and tags it `:version`.
    fn pull(&mut self, component: &str, digest: &str, version: &str) -> Result<(), String>;
    /// Writes `version.env` and runs `back` and `front` at that version.
    fn deploy(&mut self, version: &str) -> Result<(), String>;
    fn stop(&mut self) -> Result<(), String>;
    fn restore(&mut self, backup: &str) -> Result<(), String>;
    /// Starts the swap of the updater itself to `version`, once this update is written done.
    fn replace_self(&mut self, version: &str) -> Result<(), String>;
    fn now(&mut self) -> Duration;
    fn sleep(&mut self, d: Duration);
}

/// Free space needed on the host before pulling, in MB.
pub const MIN_FREE_MB: u64 = 2048;

/// Why `version` is not one to install over `installed`, or None. Versions only go forward:
/// migrations do, and rolling back after a failure is the only way down.
pub fn version_refusal(version: &str, installed: &str) -> Option<String> {
    let Some(v) = parse_version(version) else { return Some(format!("{version:?} is not a version (X.Y.Z)")) };
    let Some(i) = installed_triplet(installed) else { return Some(format!("the installed version ({installed}) cannot be read")) };
    (v <= i).then(|| format!("{version} is not newer than the installed {installed}: an update only goes forward"))
}

/// Why a release is not one to install, or None: published, and a minor (not a pre-release) or a
/// patch (a pre-release), with every image's digest listed.
pub fn release_refusal(r: &Release, version: &str) -> Option<String> {
    let (_, _, patch) = parse_version(version)?;
    if r.tag != version {
        return Some(format!("release {version} does not exist"));
    }
    if r.draft {
        return Some(format!("release {version} is a draft"));
    }
    if patch == 0 && r.prerelease {
        return Some(format!("{version} is a minor version marked as a pre-release"));
    }
    if patch > 0 && !r.prerelease {
        return Some(format!("{version} is a patch version not marked as a pre-release"));
    }
    for c in COMPONENTS {
        match r.images.iter().find(|(n, _)| n == c) {
            None => return Some(format!("release {version} lists no digest for the {c} image")),
            Some((_, d)) if !is_digest(d) => return Some(format!("release {version}: {d:?} is not a sha256 digest")),
            _ => {}
        }
    }
    None
}

pub fn is_digest(d: &str) -> bool {
    d.strip_prefix("sha256:").is_some_and(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// Runs one update, writing each phase through `say`. Returns the last phase.
pub fn update(host: &mut dyn Host, req: &Request, say: &mut dyn FnMut(Phase, String)) -> Phase {
    say(Phase::Verifying, format!("checking release {} and its signatures", req.version));
    let installed = match host.health() {
        Some(v) => v,
        None => return refuse(say, "the back end does not answer /api/health: nothing is changed".into()),
    };
    if let Some(why) = version_refusal(&req.version, &installed) {
        return refuse(say, why);
    }
    let release = match host.release(&req.version) {
        Ok(r) => r,
        Err(e) => return refuse(say, e),
    };
    if let Some(why) = release_refusal(&release, &req.version) {
        return refuse(say, why);
    }
    for (c, d) in &release.images {
        if let Err(e) = host.verify(c, d, &req.version) {
            return refuse(say, format!("the {c} image's signature does not check: {e}"));
        }
    }
    match host.free_mb() {
        Ok(mb) if mb < MIN_FREE_MB => return refuse(say, format!("{mb} MB free on the host: an update needs {MIN_FREE_MB} MB")),
        Err(e) => return refuse(say, format!("the free space cannot be read: {e}")),
        _ => {}
    }

    say(Phase::BackingUp, "copying the database (pg_dump)".into());
    let backup = match host.backup() {
        Ok(b) => b,
        Err(e) => return refuse(say, format!("the database backup failed, nothing is changed: {e}")),
    };
    let _ = host.prune_backups(BACKUPS_KEPT);

    say(Phase::Pulling, format!("pulling the {} images by digest", req.version));
    for (c, d) in &release.images {
        if let Err(e) = host.pull(c, d, &req.version) {
            return refuse(say, format!("pulling the {c} image failed, nothing is changed: {e}"));
        }
    }

    let previous = host.deployed();
    say(Phase::Replacing, format!("replacing back and front ({previous} to {})", req.version));
    let deployed = host.deploy(&req.version);
    let healthy = match deployed {
        Ok(()) => {
            say(Phase::Checking, format!("waiting for /api/health to answer {} (up to {} s)", req.version, HEALTH_TIMEOUT.as_secs()));
            wait_for(host, &req.version)
        }
        Err(e) => Err(format!("the new containers did not start: {e}")),
    };
    match healthy {
        Ok(()) => {
            say(Phase::Done, format!("{} is running; the previous images are kept", req.version));
            if let Err(e) = host.replace_self(&req.version) {
                // The interface is up on the new version: the updater stays on the old one.
                eprintln!("the updater could not replace itself: {e}");
            }
            Phase::Done
        }
        Err(why) => roll_back(host, say, &why, &previous, &installed, &backup),
    }
}

fn refuse(say: &mut dyn FnMut(Phase, String), why: String) -> Phase {
    say(Phase::Refused, why);
    Phase::Refused
}

/// Polls `/api/health` until it answers `version`, for up to HEALTH_TIMEOUT.
fn wait_for(host: &mut dyn Host, version: &str) -> Result<(), String> {
    let deadline = host.now() + HEALTH_TIMEOUT;
    let mut last = None;
    while host.now() < deadline {
        match host.health() {
            Some(v) if installed_triplet(&v) == parse_version(version) => return Ok(()),
            seen => last = seen,
        }
        host.sleep(Duration::from_secs(2));
    }
    Err(match last {
        Some(v) => format!("after {} s /api/health still answers {v}", HEALTH_TIMEOUT.as_secs()),
        None => format!("/api/health did not answer in {} s", HEALTH_TIMEOUT.as_secs()),
    })
}

fn roll_back(host: &mut dyn Host, say: &mut dyn FnMut(Phase, String), why: &str, previous: &str, installed: &str, backup: &str) -> Phase {
    say(Phase::RollingBack, format!("{why}; restoring the database and {previous}"));
    let steps = host.stop().and_then(|_| host.restore(backup)).and_then(|_| host.deploy(previous)).and_then(|_| wait_for(host, installed));
    match steps {
        Ok(()) => {
            say(Phase::RolledBack, format!("{why}. The database was restored and {installed} runs again"));
            Phase::RolledBack
        }
        Err(e) => {
            say(Phase::Failed, format!("{why}. The rollback failed too ({e}): follow the manual rollback in docs/deploy.md, backup {backup}"));
            Phase::Failed
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: &str = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    /// A fake Docker and GitHub: the back end answers `running` once deployed, unless `broken`.
    struct Fake {
        running: String,
        deployed: String,
        releases: Vec<Release>,
        bad_signature: Option<String>,
        broken: Option<String>,
        free: u64,
        clock: Duration,
        log: Vec<String>,
    }

    impl Fake {
        fn new() -> Self {
            Fake {
                running: "0.56.0".into(),
                deployed: "0.56.0".into(),
                releases: vec![release("0.56.1", true), release("0.57.0", false)],
                bad_signature: None,
                broken: None,
                free: 10_000,
                clock: Duration::ZERO,
                log: vec![],
            }
        }
    }

    fn release(tag: &str, prerelease: bool) -> Release {
        Release { tag: tag.into(), draft: false, prerelease, images: COMPONENTS.iter().map(|c| (c.to_string(), D.to_string())).collect() }
    }

    impl Host for Fake {
        fn health(&mut self) -> Option<String> {
            Some(self.running.clone())
        }
        fn deployed(&mut self) -> String {
            self.deployed.clone()
        }
        fn release(&mut self, version: &str) -> Result<Release, String> {
            self.releases.iter().find(|r| r.tag == version).cloned().ok_or_else(|| format!("release {version} does not exist"))
        }
        fn verify(&mut self, component: &str, _: &str, _: &str) -> Result<(), String> {
            match &self.bad_signature {
                Some(c) if c == component => Err("no matching signatures".into()),
                _ => Ok(()),
            }
        }
        fn free_mb(&mut self) -> Result<u64, String> {
            Ok(self.free)
        }
        fn backup(&mut self) -> Result<String, String> {
            self.log.push("backup".into());
            Ok("prisma-web-1.sql".into())
        }
        fn prune_backups(&mut self, _: usize) -> Result<(), String> {
            Ok(())
        }
        fn pull(&mut self, c: &str, _: &str, v: &str) -> Result<(), String> {
            self.log.push(format!("pull {c} {v}"));
            Ok(())
        }
        fn deploy(&mut self, v: &str) -> Result<(), String> {
            self.log.push(format!("deploy {v}"));
            self.deployed = v.into();
            self.running = match &self.broken {
                Some(b) if b == v => self.running.clone(),
                _ => v.into(),
            };
            Ok(())
        }
        fn stop(&mut self) -> Result<(), String> {
            self.log.push("stop".into());
            Ok(())
        }
        fn restore(&mut self, b: &str) -> Result<(), String> {
            self.log.push(format!("restore {b}"));
            Ok(())
        }
        fn replace_self(&mut self, v: &str) -> Result<(), String> {
            self.log.push(format!("replace self {v}"));
            Ok(())
        }
        fn now(&mut self) -> Duration {
            self.clock
        }
        fn sleep(&mut self, d: Duration) {
            self.clock += d;
        }
    }

    fn run(f: &mut Fake, version: &str) -> (Phase, Vec<(Phase, String)>) {
        let mut said = vec![];
        let req = Request { id: "u1".into(), version: version.into(), user: "admin".into() };
        let last = update(f, &req, &mut |p, m| said.push((p, m)));
        (last, said)
    }

    #[test]
    fn a_newer_release_is_verified_backed_up_pulled_and_swapped() {
        let mut f = Fake::new();
        let (last, said) = run(&mut f, "0.57.0");
        assert_eq!(last, Phase::Done);
        assert_eq!(said.iter().map(|s| s.0).collect::<Vec<_>>(), [Phase::Verifying, Phase::BackingUp, Phase::Pulling, Phase::Replacing, Phase::Checking, Phase::Done]);
        assert_eq!(f.log, ["backup", "pull back 0.57.0", "pull front 0.57.0", "pull updater 0.57.0", "deploy 0.57.0", "replace self 0.57.0"]);
    }

    #[test]
    fn a_downgrade_or_the_same_version_is_refused_before_anything_changes() {
        for v in ["0.56.0", "0.55.9", "1.0", "0.57.0-rc1"] {
            let mut f = Fake::new();
            let (last, said) = run(&mut f, v);
            assert_eq!(last, Phase::Refused, "{v}");
            assert!(f.log.is_empty(), "{v}: {:?}", f.log);
            assert!(said.last().unwrap().1.contains("not newer") || said.last().unwrap().1.contains("not a version"), "{v}: {said:?}");
        }
    }

    #[test]
    fn a_bad_signature_or_a_release_that_does_not_check_is_refused() {
        let mut f = Fake::new();
        f.bad_signature = Some("front".into());
        let (last, said) = run(&mut f, "0.57.0");
        assert_eq!(last, Phase::Refused);
        assert!(said.last().unwrap().1.starts_with("the front image's signature does not check"));
        assert!(f.log.is_empty());

        let mut f = Fake::new();
        assert_eq!(run(&mut f, "0.58.0").1.last().unwrap().1, "release 0.58.0 does not exist");
        f.releases = vec![release("0.56.1", false), release("0.57.0", true)];
        assert!(run(&mut f, "0.56.1").1.last().unwrap().1.contains("patch version not marked as a pre-release"));
        assert!(run(&mut f, "0.57.0").1.last().unwrap().1.contains("minor version marked as a pre-release"));
        f.releases = vec![Release { images: vec![("back".into(), D.into())], ..release("0.57.0", false) }];
        assert!(run(&mut f, "0.57.0").1.last().unwrap().1.contains("no digest for the front image"));
        let mut f = Fake::new();
        f.free = 100;
        assert!(run(&mut f, "0.57.0").1.last().unwrap().1.contains("100 MB free"));
    }

    #[test]
    fn a_failed_health_check_restores_the_backup_and_the_previous_version() {
        let mut f = Fake::new();
        f.broken = Some("0.57.0".into());
        let (last, said) = run(&mut f, "0.57.0");
        assert_eq!(last, Phase::RolledBack);
        assert!(f.clock >= HEALTH_TIMEOUT, "it waited the whole timeout");
        assert_eq!(&f.log[4..], ["deploy 0.57.0", "stop", "restore prisma-web-1.sql", "deploy 0.56.0"]);
        assert!(said.last().unwrap().1.starts_with("after 180 s /api/health still answers 0.56.0"), "{said:?}");
        assert_eq!(f.deployed, "0.56.0");
    }

    #[test]
    fn versions() {
        assert_eq!(parse_version("0.56.1"), Some((0, 56, 1)));
        assert_eq!(parse_version("0.56"), None);
        assert_eq!(parse_version("0.56.1.2"), None);
        assert_eq!(parse_version("v0.56.1"), None);
        assert_eq!(installed_triplet("0.55.0-dev"), Some((0, 55, 0)));
        assert_eq!(signer("0.56.0"), "https://github.com/andrediashexa/prisma-web/.github/workflows/ci.yml@refs/tags/0.56.0");
        assert!(is_digest(D) && !is_digest("sha256:abc") && !is_digest(&D.to_uppercase()));
    }
}
