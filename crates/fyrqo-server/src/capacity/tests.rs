use super::*;
use futures_util::FutureExt;

#[tokio::test]
async fn below_the_limit_nothing_waits_at_it_requests_queue_then_are_refused() {
    let c = Arc::new(Capacity::new(0.1, 1));
    let a = c.admit().await.unwrap();
    drop(a);
    c.set_limit(1);
    let first = c.admit().await.unwrap();
    let waiting = c.admit();
    tokio::pin!(waiting);
    let wait = Duration::from_millis(20);
    assert!(tokio::time::timeout(wait, &mut waiting).await.is_err(), "it waits");
    assert!(c.admit().await.is_none(), "the queue holds one");
    drop(first);
    let second = waiting.await;
    assert!(second.is_some());
    assert_eq!((c.running(), c.waiting()), (1, 0));
}

#[tokio::test]
async fn the_limit_follows_the_share() {
    let c = Arc::new(Capacity::new(0.1, 10));
    let held: Vec<_> = futures_util::future::join_all((0..10).map(|_| c.admit())).await;
    c.adjust(0.5, 0.5, Duration::ZERO);
    assert_eq!(c.limit(), usize::MAX);
    c.adjust(1.0, 1.0, Duration::ZERO);
    assert_eq!(c.limit(), 9);
    drop(held);
    c.adjust(0.6, 0.6, Duration::ZERO);
    assert_eq!(c.limit(), usize::MAX, "nothing waits");
}

#[tokio::test]
async fn quick_requests_come_to_the_target_between_two_whole_numbers() {
    // As measured on four processors: 62% of them with one request at once, 98% with two.
    let share = |c: &Capacity| (0.26 + 0.36 * c.exact()).min(0.98);
    let c = Arc::new(Capacity::new(0.1, 100));
    c.adjust(0.98, 0.95, Duration::ZERO);
    assert_eq!(c.limit(), 1);
    let _held = c.admit().await.unwrap();
    let _waiting: Vec<_> =
        (0..20).map(|_| Box::pin(c.admit())).map(|mut w| (w.as_mut().now_or_never().is_none(), w)).collect();
    for _ in 0..10 {
        c.adjust(share(&c), share(&c), Duration::ZERO);
    }
    assert!((0.89..0.901).contains(&share(&c)), "{} with a limit of {}", share(&c), c.exact());
}

#[tokio::test]
async fn a_part_of_those_that_end_let_in_one_more() {
    let c = Arc::new(Capacity::new(0.1, 1000));
    c.set(1.0);
    let mut running = vec![c.admit().await.unwrap()];
    let mut waiting: VecDeque<_> = (0..400).map(|_| Box::pin(c.admit())).collect();
    for w in &mut waiting {
        tokio::task::yield_now().await;
        assert!(w.as_mut().now_or_never().is_none());
    }
    c.set(1.25);
    let mut two = 0;
    for _ in 0..200 {
        // Tokio lets a task look at 128 of them, and then has it wait.
        tokio::task::yield_now().await;
        running.remove(0);
        while c.running() > running.len() {
            running.push(waiting.pop_front().unwrap().now_or_never().unwrap().unwrap());
        }
        two += usize::from(running.len() == 2);
        assert!((1..=2).contains(&running.len()));
    }
    // Each fourth one that ends.
    assert_eq!(two, 50);
    drop(running);
}

#[tokio::test]
async fn new_requests_wait_when_no_more_may_start_and_what_runs_goes_on() {
    let c = Arc::new(Capacity { patience: Duration::from_millis(30), ..Capacity::new(0.1, 2) });
    let held = c.admit().await.unwrap();
    assert_eq!(c.started(ANY), 1);
    c.let_start(0);
    let mut waiting = Box::pin(c.admit());
    assert!(waiting.as_mut().now_or_never().is_none());
    assert_eq!((c.running(), c.waiting()), (1, 1));
    c.let_start(1);
    assert_eq!(c.started(1), 1);
    assert!(waiting.now_or_never().flatten().is_some(), "who waits comes first");
    assert!(c.admit().await.is_none(), "it has waited for too long");
    c.let_start(ANY);
    assert!(c.admit().now_or_never().flatten().is_some(), "who has gone is in nobody's way");
    drop(held);
    assert_eq!(c.running(), 0);
}

#[tokio::test]
async fn as_many_wait_as_have_their_turn_in_time_unless_the_app_says_how_many() {
    let own = ServeOptions { queue: Some(5), ..Default::default() };
    let queues = [ServeOptions::default(), own].map(|options| {
        let c = Capacity::from_options(&options).unwrap();
        // One slow moment is no reason to refuse those who wait.
        [(100_000.0, 250), (1.0, 500), (1.0, 5000)].map(|(each_second, time)| {
            c.turns(each_second, Duration::from_millis(time));
            c.queue.load(Ordering::SeqCst)
        })
    });
    assert_eq!(queues, [[500_000, 450_000, 1024], [5, 5, 5]]);
}

#[tokio::test]
async fn the_fuller_the_memory_the_fewer_run() {
    let c = Arc::new(Capacity::new(0.1, 100));
    let held: Vec<_> = futures_util::future::join_all((0..40).map(|_| c.admit())).await;
    let limits = [0.89, 0.925, 0.95, 0.93, 0.94, 0.96, 0.96, 1.0].map(|used| {
        c.memory(used);
        c.limit()
    });
    // Others fill it when it is as full as before: more may run, until half of the reserve is gone.
    assert_eq!(limits, [usize::MAX, 30, 15, 17, 19, 8, 8, 1]);
    assert_eq!(c.running(), 40, "what runs goes on");
    let mut waiting = Box::pin(c.admit());
    assert!(waiting.as_mut().now_or_never().is_none());
    c.memory(0.5);
    assert!(waiting.now_or_never().flatten().is_some());
    drop(held);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn on_many_threads_no_more_run_than_may_and_nobody_is_forgotten() {
    for most in [1, 3] {
        let c = Arc::new(Capacity::new(0.0, 1000).with_most(most));
        let (now, seen) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let visitors = (0..16).map(|_| {
            let (c, now, seen) = (c.clone(), now.clone(), seen.clone());
            tokio::spawn(async move {
                for turn in 0..2000 {
                    let permit = c.admit().await.unwrap();
                    seen.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    if turn % 7 == 0 {
                        tokio::task::yield_now().await;
                    }
                    now.fetch_sub(1, Ordering::SeqCst);
                    drop(permit);
                }
            })
        });
        let all = futures_util::future::join_all(visitors.collect::<Vec<_>>());
        let ended = tokio::time::timeout(Duration::from_secs(30), all).await.expect("somebody waits for ever");
        assert!(ended.iter().all(Result::is_ok));
        assert!(seen.load(Ordering::SeqCst) <= most);
        assert_eq!((c.running(), c.waiting()), (0, 0));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_that_queues_as_the_last_one_ends_is_let_in() {
    let c = Arc::new(Capacity::new(0.0, 10).with_most(1));
    for round in 0..20_000 {
        let held = c.admit().await.unwrap();
        let (other, ready) = (c.clone(), Arc::new(AtomicBool::new(false)));
        let begun = ready.clone();
        let next = tokio::spawn(async move {
            begun.store(true, Ordering::SeqCst);
            other.admit().await.is_some()
        });
        while !ready.load(Ordering::SeqCst) {
            std::hint::spin_loop();
        }
        // Each round ends at another moment of the other's start.
        (0..round % 64).for_each(|_| std::hint::spin_loop());
        drop(held);
        let let_in = tokio::time::timeout(Duration::from_secs(10), next).await;
        assert!(let_in.expect("it waits for ever").unwrap(), "round {round}");
    }
}

/// Ends the tasks that a start leaves behind.
async fn settle() {
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test]
async fn busy_workers_that_are_late_start_one_request_after_the_other_until_none_waits() {
    let c = Arc::new(Capacity::new(0.1, 100));
    // One of sixteen cores: the machine has plenty.
    c.adjust(1.0 / 16.0, 1.0, Duration::from_millis(d::CAPACITY_LATE));
    assert!(tokio::time::timeout(Duration::ZERO, c.admit()).await.is_ok(), "in time: nobody waits");
    c.adjust(1.0 / 16.0, 1.0, Duration::from_millis(d::CAPACITY_LATE + 1));
    // Pages that only compute: with each, what a connection asked for meanwhile has its turn.
    let seen = Arc::new(Mutex::new(Vec::new()));
    let pages = (0..3).map(|n| {
        let (c, seen) = (c.clone(), seen.clone());
        tokio::spawn(async move {
            let _permit = c.admit().await.unwrap();
            seen.lock().unwrap().push(format!("page {n}"));
            let seen = seen.clone();
            tokio::spawn(async move { seen.lock().unwrap().push(format!("asked beside {n}")) });
        })
    });
    for page in pages.collect::<Vec<_>>() {
        page.await.unwrap();
    }
    settle().await;
    let expected = ["page 0", "asked beside 0", "page 1", "asked beside 1", "page 2", "asked beside 2"];
    assert_eq!(*seen.lock().unwrap(), expected);
    assert_eq!((c.running(), c.waiting(), c.starting.load(Ordering::SeqCst)), (0, 0, 0));
    // One that leaves while it starts gives its turn back.
    {
        let left = c.admit();
        tokio::pin!(left);
        assert!(futures_util::poll!(&mut left).is_pending());
        assert_eq!(c.running(), 1);
    }
    assert_eq!((c.running(), c.starting.load(Ordering::SeqCst)), (0, 0));
    c.adjust(1.0 / 16.0, 0.5, Duration::ZERO);
    assert!(futures_util::poll!(std::pin::pin!(c.admit())).is_ready(), "less to do, and nobody waits: as before");
}

#[tokio::test]
async fn workers_that_are_late_all_the_same_let_half_as_many_run() {
    let c = Arc::new(Capacity::new(0.1, 100));
    let _held: Vec<_> = futures_util::future::join_all((0..64).map(|_| c.admit())).await;
    let limits = [1500, 1500, 750, 375, 180, 90].map(|late| {
        c.adjust(1.0 / 16.0, 1.0, Duration::from_millis(late));
        c.limit()
    });
    assert_eq!(limits, [usize::MAX, 32, 16, 8, 4, 4]);
    // Late with time to spare: something else had kept them.
    c.adjust(1.0 / 16.0, 0.5, Duration::from_millis(1500));
    assert_eq!(c.limit(), usize::MAX);
}

#[tokio::test]
async fn those_that_compute_for_long_take_no_slot_of_the_others() {
    let c = Arc::new(Capacity::new(0.1, 100));
    c.set_limit(2);
    let mut held = vec![c.admit().await, c.admit().await];
    let mut next = Box::pin(c.admit());
    assert!((&mut next).now_or_never().is_none());
    // One of the two computes now: who waits has its slot.
    let aside = c.aside();
    held.push((&mut next).now_or_never().unwrap());
    assert_eq!((c.running(), c.short(), c.limit()), (3, 2, 3));
    // It is done with that: all the same nobody goes, and nobody comes until there is room.
    drop(aside);
    assert_eq!((c.running(), c.limit()), (3, 2));
    let mut last = Box::pin(c.admit());
    held.pop();
    assert!((&mut last).now_or_never().is_none());
    held.pop();
    assert!(last.now_or_never().is_some());
    // `server.limits.requests` counts all.
    let c = Arc::new(Capacity::new(0.0, 0).with_most(1));
    let _held = c.admit().await;
    let _aside = c.aside();
    assert!(c.admit().await.is_none());
}

#[test]
fn fractional_and_unlimited_quota() {
    assert_eq!(cpu_limit(4.0, "25000 100000"), 0.25);
    assert_eq!(cpu_limit(0.25, "max 100000"), 0.25);
    assert_eq!(cpu_limit(cpu_limit(4.0, "50000 100000"), "25000 100000"), 0.25);
    assert_eq!(cpu_limit(1.0, "200000 100000"), 1.0);
    assert_eq!(cpu_limit(2.0, "1000 0"), 2.0);
}

#[test]
fn reserve_interval_sets_how_often_the_cpu_is_measured() {
    assert_eq!(interval(&ServeOptions::default()), Duration::from_millis(d::CAPACITY_INTERVAL));
    let options = ServeOptions { reserve_interval: Some(250), ..Default::default() };
    assert_eq!(interval(&options), Duration::from_millis(250));
}

#[test]
fn workers() {
    assert_eq!(parse_workers("auto"), Some(Workers::Auto));
    assert_eq!(parse_workers("3"), Some(Workers::Count(3)));
    assert_eq!(parse_workers("0"), None);
    let options = ServeOptions { workers: Some(serde_json::json!(2)), ..Default::default() };
    assert_eq!(worker_threads(&options, &Args::default()), 2);
    let args = Args { workers: Some(Workers::Count(5)), ..Default::default() };
    assert_eq!(worker_threads(&options, &args), 5);
    let auto = ServeOptions { workers: Some(serde_json::json!("auto")), ..Default::default() };
    assert_eq!(worker_threads(&auto, &Args::default()), cores());
    #[cfg(target_os = "linux")]
    assert!(cpu_seconds().is_some());
}
