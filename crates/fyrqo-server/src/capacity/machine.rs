//! How busy the machine is, or the container that the server is in: what `server.reserve` goes by. The same reading as
//! `packages/fyrqo/src/serve/hosts/machine.ts`. Where there is no `/proc`, the server knows its own use only.

use super::group_limits;
use std::time::Instant;

/// What was used of something since it began to count, and how much there was.
#[derive(Clone, Copy)]
struct Count {
    used: f64,
    all: f64,
    cores: f64,
}

/// How full the machine is, or the container: the fuller of the two.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Load {
    /// The part of so many cores that was busy since the last look, whoever used them.
    pub cpu: Option<(f64, f64)>,
    /// The part of the memory in use.
    pub memory: Option<f64>,
}

pub(super) struct Machine {
    began: Instant,
    last: Vec<Option<Count>>,
}

/// Whether a list as `0-3,8` names this processor.
fn lists(list: &str, cpu: usize) -> bool {
    list.trim().split(',').any(|part| {
        let (first, last) = part.split_once('-').unwrap_or((part, part));
        matches!((first.parse::<usize>(), last.parse::<usize>()), (Ok(first), Ok(last)) if (first..=last).contains(&cpu))
    })
}

/// The time of the processors that this process may run on (`allowed`), in ticks. Work with a lower priority (`nice`)
/// gives way by itself.
fn processors(stat: &str, allowed: Option<&str>) -> Option<Count> {
    let mut sum = Count { used: 0.0, all: 0.0, cores: 0.0 };
    for line in stat.lines() {
        let Some((cpu, times)) = line.strip_prefix("cpu").and_then(|rest| rest.split_once(' ')) else { continue };
        let Ok(cpu) = cpu.parse() else { continue };
        if allowed.is_some_and(|list| !lists(list, cpu)) {
            continue;
        }
        // user nice system idle iowait irq softirq steal; the time of guests is in the first two.
        let times: Vec<f64> = times.split_whitespace().take(8).map(|n| n.parse().unwrap_or(0.0)).collect();
        let rest: f64 = [1, 3, 4].iter().filter_map(|i| times.get(*i)).sum();
        let all: f64 = times.iter().sum();
        sum = Count { used: sum.used + all - rest, all: sum.all + all, cores: sum.cores + 1.0 };
    }
    (sum.cores > 0.0).then_some(sum)
}

/// The number behind `name` in a file with one on each line.
fn field(text: &str, name: &str) -> Option<f64> {
    text.lines().find_map(|line| line.strip_prefix(name)?.split_whitespace().next()?.parse().ok())
}

/// The time that a group with a quota has used, of what its quota gave it in `seconds`.
fn group(max: &str, stat: &str, seconds: f64) -> Option<Count> {
    let mut limit = max.split_whitespace().map(|n| n.parse::<f64>().ok().filter(|n| *n > 0.0));
    let cores = limit.next()?? / limit.next()??;
    Some(Count { used: field(stat, "usage_usec ")? / 1e6, all: seconds * cores, cores })
}

/// The part of the memory in use that nothing can give back at once.
fn memory(info: &str) -> Option<f64> {
    Some(1.0 - field(info, "MemAvailable:")? / field(info, "MemTotal:").filter(|total| *total > 0.0)?)
}

/// The same of a group with a limit: files that the system keeps in the memory do not count.
fn group_memory(max: &str, current: &str, stat: &str) -> Option<f64> {
    let max = max.trim().parse::<f64>().ok().filter(|max| *max > 0.0)?;
    Some((current.trim().parse::<f64>().ok()? - field(stat, "inactive_file ").unwrap_or(0.0)) / max)
}

/// The fuller of what two looks saw.
fn fullest(before: &[Option<Count>], now: &[Option<Count>]) -> Option<(f64, f64)> {
    let shares = before.iter().zip(now).filter_map(|(before, now)| {
        let (before, now) = ((*before)?, (*now)?);
        let all = now.all - before.all;
        (all > 0.0).then(|| (((now.used - before.used) / all).min(1.0), now.cores))
    });
    shares.max_by(|a, b| a.0.total_cmp(&b.0))
}

impl Machine {
    pub fn new() -> Machine {
        let mut machine = Machine { began: Instant::now(), last: Vec::new() };
        machine.last = machine.counts();
        machine
    }

    fn counts(&self) -> Vec<Option<Count>> {
        let seconds = self.began.elapsed().as_secs_f64();
        let read = |file| std::fs::read_to_string(file).unwrap_or_default();
        let status = read("/proc/self/status");
        let allowed = status.lines().find_map(|line| line.strip_prefix("Cpus_allowed_list:"));
        let mut all = vec![processors(&read("/proc/stat"), allowed)];
        let groups = group_limits("cpu.max");
        all.extend(groups.iter().zip(group_limits("cpu.stat")).map(|(max, stat)| group(max, &stat, seconds)));
        all
    }

    /// Looks at the machine and at each group around the server; gives the fullest of them since the last look.
    pub fn look(&mut self) -> Load {
        let now = self.counts();
        let cpu = fullest(&self.last, &now);
        self.last = now;
        let info = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let (current, stat) = (group_limits("memory.current"), group_limits("memory.stat"));
        let groups = group_limits("memory.max").into_iter().zip(current).zip(stat);
        let shares = groups.filter_map(|((max, current), stat)| group_memory(&max, &current, &stat));
        Load { cpu, memory: shares.chain(memory(&info)).max_by(f64::total_cmp) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_processors_that_the_server_may_use_count_without_work_of_a_lower_priority() {
        assert!([0, 2, 8, 11].iter().all(|cpu| lists("\t0-2,8,10-11\n", *cpu)) && !lists("0-2,8", 3));
        let idle = "cpu  9 9 9 9\ncpu0 0 0 0 0 0 0 0 0\ncpu1 0 0 0 0\ncpu2 0 0 0 0\nintr 5";
        let busy = "cpu  9 9 9 9\ncpu0 50 0 20 10 10 0 5 5 7 7\ncpu1 0 60 0 40\ncpu2 100 0 0 0\nintr 5";
        let seen = |allowed| fullest(&[processors(idle, allowed)], &[processors(busy, allowed)]);
        assert_eq!(seen(Some("0-1")), Some((0.4, 2.0)));
        assert_eq!(seen(Some("2")), Some((1.0, 1.0)));
        assert_eq!(seen(None).map(|(_, cores)| cores), Some(3.0));
    }

    #[test]
    fn in_a_container_its_limits_count_and_files_in_the_memory_do_not() {
        let at = |used: &str, seconds| group("50000 100000\n", &format!("usage_usec {used}\n"), seconds);
        assert_eq!(fullest(&[at("0", 0.0)], &[at("250000", 1.0)]), Some((0.5, 0.5)));
        assert!(group("max 100000", "usage_usec 5", 1.0).is_none());
        assert_eq!(group_memory("1000\n", "900\n", "anon 500\ninactive_file 200\n"), Some(0.7));
        assert_eq!(group_memory("max\n", "900\n", ""), None);
        assert_eq!(memory("MemTotal: 1000 kB\nMemFree: 1 kB\nMemAvailable: 250 kB\n"), Some(0.75));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn this_machine_can_be_read() {
        let mut machine = Machine::new();
        std::thread::sleep(std::time::Duration::from_millis(100));
        let Load { cpu: Some((share, cores)), memory: Some(memory) } = machine.look() else { panic!("unread") };
        assert!((0.0..=1.0).contains(&share) && cores >= 1.0 && (0.0..=1.0).contains(&memory));
    }
}
