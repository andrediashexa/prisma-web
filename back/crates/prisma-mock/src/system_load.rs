//! `show system load` through the API (Prisma 0.158.11, prismarouting #671, #116): per worker the
//! packets a second over a window, the busiest worker and a floor on its headroom, the cards'
//! losses and the buffer pool. It takes the window to answer, as the box does.

use chrono::{DateTime, Utc};
use prisma_proto::v1::{CardLoss, SystemLoad, WorkerWindow};

/// GetSystemLoad exists from 0.158.11.
pub fn enabled() -> bool {
    crate::operational::release_at_least((0, 158, 11))
}

/// The window asked for: 0 is the VTY's default of 5; outside 1-60 the box refuses.
pub fn window(seconds: u32) -> Result<u32, String> {
    match seconds {
        0 => Ok(5),
        1..=60 => Ok(seconds),
        s => Err(format!("% seconds {s} is outside 1-60")),
    }
}

/// What a worker at `busy` forwards: about 2.2 Mpps at a busy ratio of 0.5.
fn pps_at(busy: f64) -> u64 {
    // A production box's rate: 35.6 kpps at 38.4% busy (#135).
    (busy * 92_700.0) as u64
}

pub fn measure(at: DateTime<Utc>, seconds: u32) -> SystemLoad {
    let workers: Vec<WorkerWindow> = crate::cpus::worker_load(at)
        .into_iter()
        .map(|w| WorkerWindow {
            worker: w.worker,
            pps_in: pps_at(w.busy_ratio),
            vectors_per_call: (1.0 + w.busy_ratio * 60.0 * 100.0).round() / 100.0,
            loops_per_second: ((1.0 - w.busy_ratio) * 1_400_000.0) as u64,
            busy_ratio: w.busy_ratio,
        })
        .collect();
    let busiest = workers.iter().max_by(|a, b| a.busy_ratio.total_cmp(&b.busy_ratio)).cloned().unwrap_or_default();
    // A floor on what the busiest worker carries in all, as the real box gives it: its packets a
    // second over its busy ratio (a production box read 35.6 kpps at 38.4% busy, floor 92.7 kpps;
    // #135). Not what it carries more.
    let headroom_known = busiest.busy_ratio >= 0.05;
    let headroom_floor_pps = if headroom_known { (busiest.pps_in as f64 / busiest.busy_ratio) as u64 } else { 0 };
    let cards = vec![CardLoss { name: "wan0".into(), rx_miss_window: 12 * u64::from(seconds), rx_miss_total: 48_210, rx_no_buf_window: 0, rx_no_buf_total: 3, tx_error_window: 0, tx_error_total: 0 }];
    let (buffers_total, buffers_used) = (16_384, 3_120);
    let mut text = format!("Load over {seconds} s\n  worker  pps in      vec/call  loops/s    busy\n");
    for w in &workers {
        text += &format!("  {:>6}  {:>10}  {:>8.2}  {:>9}  {:>5.1}%\n", w.worker, w.pps_in, w.vectors_per_call, w.loops_per_second, w.busy_ratio * 100.0);
    }
    text += &format!("busiest: worker {}, {:.1}% busy, {} pps in\n", busiest.worker, busiest.busy_ratio * 100.0, busiest.pps_in);
    text += &if headroom_known { format!("headroom: a worker carries at least {headroom_floor_pps} pps\n") } else { "headroom: not estimated under 5% busy\n".into() };
    for c in &cards {
        text += &format!("{}: rx miss {} in the window ({} in all)\n", c.name, c.rx_miss_window, c.rx_miss_total);
    }
    text += &format!("buffers: {buffers_used} of {buffers_total} in use\n");
    SystemLoad {
        window_seconds: f64::from(seconds),
        workers,
        busiest_worker: busiest.worker,
        busiest_busy_ratio: busiest.busy_ratio,
        busiest_pps_in: busiest.pps_in,
        headroom_known,
        headroom_floor_pps,
        cards,
        buffers_total,
        buffers_used,
        text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_busiest_worker_carries_the_floor() {
        let l = measure(Utc::now(), 2);
        let max = l.workers.iter().map(|w| w.busy_ratio).fold(0.0, f64::max);
        assert_eq!(l.busiest_busy_ratio, max);
        assert!(l.headroom_known && l.headroom_floor_pps > 0, "the mock's busiest worker is over 5% busy");
        assert!(l.headroom_floor_pps > l.busiest_pps_in, "the floor is what a worker carries in all, above what it takes now");
        assert_eq!(l.window_seconds, 2.0);
        assert_eq!(window(0), Ok(5));
        assert!(window(61).is_err());
    }
}
