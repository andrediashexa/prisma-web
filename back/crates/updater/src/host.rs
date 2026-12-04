//! The box the updater runs on: Docker and compose through the socket, cosign, `pg_dump` and
//! `psql`, GitHub's API. Every command is a fixed program with arguments built here from a
//! checked version and digest, never through a shell.

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::{image, signer, Host, Release, OIDC_ISSUER, REPO};

/// Read from the updater's environment, which the operator sets in docker-compose.yml.
pub struct Config {
    /// The compose project the updater belongs to.
    pub project: String,
    /// The checkout, mounted at the same path as on the host so relative mounts resolve.
    pub project_dir: PathBuf,
    /// The compose files, relative to `project_dir`.
    pub compose_files: Vec<String>,
    /// Holds `version.env` and the backups; a host directory.
    pub state_dir: PathBuf,
    pub health_url: String,
    pub github_api: String,
    pub db_host: String,
    pub db_user: String,
    pub db_name: String,
    pub db_password: String,
}

fn env(name: &str, default: &str) -> String {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty()).unwrap_or_else(|| default.into())
}

impl Config {
    pub fn from_env() -> Self {
        Config {
            project: env("COMPOSE_PROJECT_NAME", "prisma-web"),
            project_dir: env("PRISMA_WEB_DIR", "/opt/prisma-web").into(),
            compose_files: env("UPDATER_COMPOSE_FILES", "docker-compose.yml").split(':').map(str::to_string).collect(),
            state_dir: env("UPDATER_STATE_DIR", "/var/lib/prisma-web-updater").into(),
            health_url: env("UPDATER_HEALTH_URL", "http://back:8000/api/health"),
            github_api: env("GITHUB_API_URL", "https://api.github.com"),
            db_host: env("POSTGRES_HOST", "db"),
            db_user: env("POSTGRES_USER", "prisma"),
            db_name: env("POSTGRES_DB", "prisma_web"),
            db_password: env("POSTGRES_PASSWORD", ""),
        }
    }

    pub fn version_env(&self) -> PathBuf {
        self.state_dir.join("version.env")
    }

    fn backups(&self) -> PathBuf {
        self.state_dir.join("backups")
    }

    /// `docker compose` with the project, its files and its environment: `.env`, then the
    /// installed version.
    pub fn compose(&self) -> Command {
        let mut c = Command::new("docker");
        c.arg("compose").arg("-p").arg(&self.project).arg("--project-directory").arg(&self.project_dir);
        for f in &self.compose_files {
            c.arg("-f").arg(self.project_dir.join(f));
        }
        let dotenv = self.project_dir.join(".env");
        if dotenv.exists() {
            c.arg("--env-file").arg(dotenv);
        }
        if self.version_env().exists() {
            c.arg("--env-file").arg(self.version_env());
        }
        c
    }
}

/// Runs a command; Err is the last lines it wrote.
fn run(mut c: Command) -> Result<String, String> {
    let out = c.stdin(Stdio::null()).output().map_err(|e| format!("{:?}: {e}", c.get_program()))?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    let tail: Vec<&str> = err.lines().filter(|l| !l.trim().is_empty()).collect();
    Err(tail[tail.len().saturating_sub(3)..].join(" / "))
}

pub struct Real {
    pub cfg: Config,
    http: reqwest::blocking::Client,
    start: Instant,
}

impl Real {
    pub fn new(cfg: Config) -> Self {
        let http = reqwest::blocking::Client::builder()
            .user_agent(concat!("prisma-web-updater/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(20))
            .build()
            .expect("an HTTP client");
        Real { cfg, http, start: Instant::now() }
    }

    fn pg(&self, program: &str) -> Command {
        let mut c = Command::new(program);
        c.env("PGPASSWORD", &self.cfg.db_password).arg("-h").arg(&self.cfg.db_host).arg("-U").arg(&self.cfg.db_user).arg("-d").arg(&self.cfg.db_name);
        c
    }
}

impl Host for Real {
    fn health(&mut self) -> Option<String> {
        let r = self.http.get(&self.cfg.health_url).timeout(Duration::from_secs(3)).send().ok()?;
        let v: Value = r.json().ok()?;
        v["version"].as_str().map(str::to_string)
    }

    fn deployed(&mut self) -> String {
        fs::read_to_string(self.cfg.version_env())
            .ok()
            .and_then(|t| t.lines().find_map(|l| l.strip_prefix("PRISMA_WEB_VERSION=").map(|v| v.trim().to_string())))
            .unwrap_or_else(|| "local".into())
    }

    fn release(&mut self, version: &str) -> Result<Release, String> {
        let url = format!("{}/repos/{REPO}/releases/tags/{version}", self.cfg.github_api);
        let r = self.http.get(url).header("Accept", "application/vnd.github+json").send().map_err(|e| format!("GitHub cannot be reached: {e}"))?;
        if r.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(format!("release {version} does not exist"));
        }
        if !r.status().is_success() {
            return Err(format!("GitHub answered {}", r.status()));
        }
        let v: Value = r.json().map_err(|e| format!("GitHub's answer cannot be read: {e}"))?;
        let mut out = Release {
            tag: v["tag_name"].as_str().unwrap_or_default().into(),
            draft: v["draft"].as_bool().unwrap_or(true),
            prerelease: v["prerelease"].as_bool().unwrap_or(false),
            images: vec![],
        };
        let asset = v["assets"].as_array().into_iter().flatten().find(|a| a["name"] == "images.json");
        if let Some(url) = asset.and_then(|a| a["browser_download_url"].as_str()) {
            let list: Value = self.http.get(url).send().and_then(|r| r.error_for_status()).and_then(|r| r.json()).map_err(|e| format!("the release's images.json cannot be read: {e}"))?;
            if let Some(m) = list.as_object() {
                out.images = m.iter().filter_map(|(k, d)| Some((k.clone(), d.as_str()?.to_string()))).collect();
                out.images.sort_by_key(|(k, _)| crate::COMPONENTS.iter().position(|c| c == k).unwrap_or(99));
            }
        }
        Ok(out)
    }

    fn verify(&mut self, component: &str, digest: &str, version: &str) -> Result<(), String> {
        let mut c = Command::new("cosign");
        c.arg("verify")
            .arg(format!("{}@{digest}", image(component)))
            .arg("--certificate-identity")
            .arg(signer(version))
            .arg("--certificate-oidc-issuer")
            .arg(OIDC_ISSUER)
            .stdout(Stdio::null());
        run(c).map(|_| ())
    }

    fn free_mb(&mut self) -> Result<u64, String> {
        let mut c = Command::new("df");
        c.arg("-Pm").arg(&self.cfg.state_dir);
        let out = run(c)?;
        out.lines().nth(1).and_then(|l| l.split_whitespace().nth(3)).and_then(|v| v.parse().ok()).ok_or_else(|| "df's answer cannot be read".into())
    }

    fn backup(&mut self) -> Result<String, String> {
        fs::create_dir_all(self.cfg.backups()).map_err(|e| e.to_string())?;
        let name = format!("prisma-web-{}.sql", chrono::Utc::now().format("%Y%m%dT%H%M%SZ"));
        let path = self.cfg.backups().join(&name);
        let mut c = self.pg("pg_dump");
        c.arg("--clean").arg("--if-exists").arg("--no-owner").arg("-f").arg(&path);
        run(c).map(|_| name)
    }

    fn prune_backups(&mut self, keep: usize) -> Result<(), String> {
        let mut files: Vec<PathBuf> = fs::read_dir(self.cfg.backups())
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("prisma-web-") && n.ends_with(".sql")))
            .collect();
        files.sort();
        for old in files.iter().rev().skip(keep) {
            let _ = fs::remove_file(old);
        }
        Ok(())
    }

    fn pull(&mut self, component: &str, digest: &str, version: &str) -> Result<(), String> {
        let by_digest = format!("{}@{digest}", image(component));
        let mut c = Command::new("docker");
        c.arg("pull").arg("--quiet").arg(&by_digest);
        run(c)?;
        let mut t = Command::new("docker");
        t.arg("tag").arg(&by_digest).arg(format!("{}:{version}", image(component)));
        run(t).map(|_| ())
    }

    fn deploy(&mut self, version: &str) -> Result<(), String> {
        let path = self.cfg.version_env();
        if version == "local" {
            // Back to the images built on the box: compose's default tag, no version.env.
            let _ = fs::remove_file(&path);
        } else {
            let tmp = path.with_extension("tmp");
            fs::write(&tmp, format!("# Written by the updater (#103): the release compose runs.\nPRISMA_WEB_VERSION={version}\n")).map_err(|e| e.to_string())?;
            fs::rename(tmp, &path).map_err(|e| e.to_string())?;
        }
        let mut c = self.cfg.compose();
        c.args(["up", "-d", "--no-build", "--no-deps", "back", "front"]);
        run(c).map(|_| ())
    }

    fn stop(&mut self) -> Result<(), String> {
        let mut c = self.cfg.compose();
        c.args(["stop", "back", "front"]);
        run(c).map(|_| ())
    }

    fn restore(&mut self, backup: &str) -> Result<(), String> {
        let mut c = self.pg("psql");
        c.arg("-q").arg("-v").arg("ON_ERROR_STOP=1").arg("-f").arg(self.cfg.backups().join(backup));
        run(c).map(|_| ())
    }

    fn replace_self(&mut self, version: &str) -> Result<(), String> {
        if version == env!("CARGO_PKG_VERSION") {
            return Ok(());
        }
        // The swap runs in a container of its own: replacing this one stops this process.
        let dir = self.cfg.project_dir.display().to_string();
        let state = self.cfg.state_dir.display().to_string();
        let mut c = Command::new("docker");
        c.args(["run", "-d", "--rm", "--network", "none"])
            .arg("--name")
            .arg(format!("{}-updater-swap", self.cfg.project))
            .args(["-v", "/var/run/docker.sock:/var/run/docker.sock"])
            .arg("-v")
            .arg(format!("{dir}:{dir}:ro"))
            .arg("-v")
            .arg(format!("{state}:{state}"))
            .arg("-w")
            .arg(&dir)
            .arg("-e")
            .arg(format!("COMPOSE_PROJECT_NAME={}", self.cfg.project))
            .arg("-e")
            .arg(format!("PRISMA_WEB_DIR={dir}"))
            .arg("-e")
            .arg(format!("UPDATER_STATE_DIR={state}"))
            .arg("-e")
            .arg(format!("UPDATER_COMPOSE_FILES={}", self.cfg.compose_files.join(":")))
            .arg(format!("{}:{version}", image("updater")))
            .arg("replace-self");
        run(c).map(|_| ())
    }

    fn now(&mut self) -> Duration {
        self.start.elapsed()
    }

    fn sleep(&mut self, d: Duration) {
        std::thread::sleep(d);
    }
}

/// `replace-self`: run in the swap container, recreates the updater at the version installed.
pub fn replace_self() -> Result<(), String> {
    std::thread::sleep(Duration::from_secs(5));
    let cfg = Config::from_env();
    let mut c = cfg.compose();
    c.args(["up", "-d", "--no-build", "--no-deps", "updater"]);
    run(c).map(|_| ())
}
