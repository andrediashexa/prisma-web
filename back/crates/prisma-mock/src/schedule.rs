//! `commit at <when>` and `system reboot at <when>` (Prisma 0.159.0, prismarouting #666, #117):
//! two slots, a commit and a reboot, the box carries out by itself. The mock keeps them, lists
//! them and cancels them; it does not carry them out. Its local time is UTC.

use std::sync::Mutex;

use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveTime, TimeZone, Utc};
use prisma_proto::v1::{Schedule, ScheduledAction};
use tonic::Status;

/// `commit at` and `system reboot at` exist from 0.159.0.
pub fn enabled() -> bool {
    crate::operational::release_at_least((0, 159, 0))
}

pub fn since() -> Result<(), Status> {
    if enabled() {
        Ok(())
    } else {
        Err(Status::unimplemented("GetSchedule is not implemented"))
    }
}

#[derive(Clone)]
struct Slot {
    when: DateTime<Utc>,
    by: String,
}

static SLOTS: Mutex<(Option<Slot>, Option<Slot>)> = Mutex::new((None, None));

const USAGE: &str = "<HH:MM> | tomorrow <HH:MM> | <monday..sunday> <HH:MM> | <YYYY-MM-DD> <HH:MM> | in <n> minutes|hours";
const DAYS: [&str; 7] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

fn hhmm(w: &str) -> Option<NaiveTime> {
    let (h, m) = w.split_once(':')?;
    if h.is_empty() || h.len() > 2 || m.len() != 2 {
        return None;
    }
    NaiveTime::from_hms_opt(h.parse().ok()?, m.parse().ok()?, 0)
}

fn on(day: NaiveDate, t: NaiveTime) -> DateTime<Utc> {
    Utc.from_utc_datetime(&day.and_time(t))
}

fn bounded(when: DateTime<Utc>, now: DateTime<Utc>) -> Result<DateTime<Utc>, String> {
    if when < now + Duration::seconds(60) {
        return Err("that moment has passed or is under a minute away".into());
    }
    if when > now + Duration::days(30) {
        return Err("more than 30 days ahead".into());
    }
    Ok(when)
}

/// The moment `at` names, as the box's `parse_when` reads it.
pub fn parse_when(at: &str, now: DateTime<Utc>) -> Result<DateTime<Utc>, String> {
    let w: Vec<String> = at.split_whitespace().map(str::to_lowercase).collect();
    let today = now.date_naive();
    match w.as_slice() {
        [] => Err(format!("a moment is needed: {USAGE}")),
        [i, n, unit] if i == "in" => {
            let n: i64 = n.parse().map_err(|_| "in <n> minutes|hours: n is a whole number".to_string())?;
            let d = match unit.as_str() {
                "minute" | "minutes" => Duration::minutes(n),
                "hour" | "hours" => Duration::hours(n),
                _ => return Err("in <n> minutes|hours: n is a whole number".into()),
            };
            bounded(now + d, now)
        }
        [t] => {
            let t = hhmm(t).ok_or(format!("'{at}' is not a time: {USAGE}"))?;
            let mut when = on(today, t);
            if when <= now + Duration::seconds(60) {
                when += Duration::days(1);
            }
            bounded(when, now)
        }
        [day, t] => {
            let t = hhmm(t).ok_or(format!("'{t}' is not a time: {USAGE}"))?;
            match day.as_str() {
                "today" => bounded(on(today, t), now),
                "tomorrow" => bounded(on(today + Duration::days(1), t), now),
                d if DAYS.contains(&d) => {
                    let want = DAYS.iter().position(|x| *x == d).unwrap() as i64;
                    let ahead = (want - i64::from(today.weekday().num_days_from_monday())).rem_euclid(7);
                    let mut when = on(today + Duration::days(ahead), t);
                    if when <= now + Duration::seconds(60) {
                        when += Duration::days(7);
                    }
                    bounded(when, now)
                }
                d => {
                    let date = NaiveDate::parse_from_str(d, "%Y-%m-%d").map_err(|_| format!("'{d}' is not a day: {USAGE}"))?;
                    bounded(on(date, t), now)
                }
            }
        }
        _ => Err(USAGE.into()),
    }
}

fn stamp(t: DateTime<Utc>) -> String {
    t.format("%Y-%m-%d %H:%M UTC").to_string()
}

/// Schedules `kind` ("commit" or "reboot") at `at` for `by`; the box's answer.
pub fn put(kind: &str, at: &str, by: &str) -> Result<String, Status> {
    let when = parse_when(at, Utc::now()).map_err(|m| Status::invalid_argument(format!("% {m}")))?;
    let slot = Slot { when, by: by.to_string() };
    let mut s = SLOTS.lock().unwrap();
    let replaced = match kind {
        "commit" => s.0.replace(slot).is_some(),
        _ => s.1.replace(slot).is_some(),
    };
    Ok(format!("{kind} scheduled for {}{}", stamp(when), if replaced { " (it replaces the one scheduled before)" } else { "" }))
}

/// `clear schedule [commit|reboot]`: what was cancelled.
pub fn clear(commit: bool, reboot: bool) -> String {
    let mut s = SLOTS.lock().unwrap();
    let mut gone = vec![];
    if commit && s.0.take().is_some() {
        gone.push("the scheduled commit");
    }
    if reboot && s.1.take().is_some() {
        gone.push("the scheduled reboot");
    }
    if gone.is_empty() { "nothing was scheduled".into() } else { format!("cancelled {}", gone.join(" and ")) }
}

fn action(s: &Option<Slot>) -> ScheduledAction {
    match s {
        Some(s) => ScheduledAction { scheduled: true, when: Some(prost_types::Timestamp { seconds: s.when.timestamp(), nanos: 0 }), by: s.by.clone() },
        None => ScheduledAction { scheduled: false, ..Default::default() },
    }
}

pub fn get() -> Schedule {
    let s = SLOTS.lock().unwrap();
    let row = |k: &str, x: &Option<Slot>| match x {
        Some(x) => format!("{k:<8} {}  by {}\n", stamp(x.when), x.by),
        None => format!("{k:<8} -\n"),
    };
    Schedule { commit: Some(action(&s.0)), reboot: Some(action(&s.1)), text: format!("{}{}", row("commit", &s.0), row("reboot", &s.1)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moments_read_as_the_box_reads_them() {
        let now = Utc.with_ymd_and_hms(2026, 12, 17, 10, 0, 0).unwrap(); // a Thursday
        assert_eq!(parse_when("11:30", now).unwrap(), Utc.with_ymd_and_hms(2026, 12, 17, 11, 30, 0).unwrap());
        assert_eq!(parse_when("04:00", now).unwrap(), Utc.with_ymd_and_hms(2026, 12, 18, 4, 0, 0).unwrap(), "the next 04:00");
        assert_eq!(parse_when("tomorrow 03:00", now).unwrap(), Utc.with_ymd_and_hms(2026, 12, 18, 3, 0, 0).unwrap());
        assert_eq!(parse_when("Saturday 04:00", now).unwrap(), Utc.with_ymd_and_hms(2026, 12, 19, 4, 0, 0).unwrap());
        assert_eq!(parse_when("in 2 hours", now).unwrap(), now + Duration::hours(2));
        assert_eq!(parse_when("2026-12-20 04:00", now).unwrap(), Utc.with_ymd_and_hms(2026, 12, 20, 4, 0, 0).unwrap());
        assert!(parse_when("in 30 seconds", now).is_err());
        assert!(parse_when("today 09:00", now).unwrap_err().contains("passed"));
        assert!(parse_when("in 31 days", now).is_err(), "more than 30 days ahead");
        assert!(parse_when("25:00", now).is_err());
        assert!(parse_when("soon", now).is_err());
    }
}
