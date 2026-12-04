//! The updater's loop: every 2 s it says it is alive and takes the requests the back end left in
//! the spool, one update at a time.

use std::time::Duration;

use prisma_web_updater::host::{self, Config, Real};
use prisma_web_updater::spool::{self, Spool};
use prisma_web_updater::{update, Host, Phase, Status, Step};

fn main() {
    if std::env::args().nth(1).as_deref() == Some("replace-self") {
        if let Err(e) = host::replace_self() {
            eprintln!("replace-self: {e}");
            std::process::exit(1);
        }
        return;
    }
    let spool = Spool::new(std::env::var("UPDATER_SPOOL").unwrap_or_else(|_| "/run/prisma-web-updater".into()));
    if let Err(e) = spool.create() {
        eprintln!("the spool {} cannot be made: {e}", spool.dir.display());
        std::process::exit(1);
    }
    spool.recover();
    let mut host = Real::new(Config::from_env());
    eprintln!("prisma-web-updater {} watching {}", env!("CARGO_PKG_VERSION"), spool.dir.display());
    loop {
        spool.beat();
        let mut requests = spool.take().into_iter();
        if let Some(req) = requests.next() {
            let mut status = Status { id: req.id.clone(), version: req.version.clone(), from: host.health().unwrap_or_default(), user: req.user.clone(), steps: vec![] };
            let mut say = |phase: Phase, message: String| {
                eprintln!("update {} to {}: {phase:?}: {message}", req.id, req.version);
                status.steps.push(Step { phase, at: spool::now(), message });
                spool.write(&status);
                spool.beat();
            };
            say(Phase::Requested, format!("{} asked for {}", req.user, req.version));
            update(&mut host, &req, &mut say);
        }
        // The back end lets one request through at a time; any other is refused, not queued.
        for other in requests {
            let at = spool::now();
            spool.write(&Status {
                id: other.id,
                version: other.version,
                from: String::new(),
                user: other.user,
                steps: vec![
                    Step { phase: Phase::Requested, at: at.clone(), message: String::new() },
                    Step { phase: Phase::Refused, at, message: "another update was asked for at the same time".into() },
                ],
            });
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}
