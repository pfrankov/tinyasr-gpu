use super::words::{Casing, units};
use super::*;

fn reading(text: &str, start: f64) -> Reading {
    let words = units(text)
        .into_iter()
        .enumerate()
        .map(|(i, (from, label))| {
            let onset = start + i as f64 / 5.;
            Word {
                from,
                to: from + label.len(),
                start: onset,
                end: onset + 0.18,
                margin: 6.,
                key: Casing::default().key(label),
                corrected: false,
                weak: (0, 1),
            }
        })
        .collect();
    Reading {
        text: text.into(),
        words,
    }
}

#[test]
fn shifts_across_a_cut_cannot_duplicate_two_missing_words() {
    let spans = [
        Span { from: 0, to: RATE },
        Span {
            from: RATE,
            to: RATE * 2,
        },
    ];
    let old = [reading("hear one two", 0.4), reading("three four", 1.1)];
    let next = reading("hear one two three four", 0.84);
    let rows = align::align(
        &old,
        &spans,
        &[next],
        &[Span {
            from: 0,
            to: 2 * RATE,
        }],
    );
    assert_eq!(rows[0].text, "hear one two");
    assert_eq!(rows[1].text, "three four");
    for (i, row) in rows.iter().enumerate() {
        assert!(
            row.words.iter().all(|w| w.start >= spans[i].start()
                && w.start <= w.end
                && w.end <= spans[i].end())
        );
        for w in &row.words {
            assert_eq!(w.key, row.text[w.from..w.to]);
        }
    }
}

#[test]
fn review_protects_repetitions_and_boundaries_of_numbers() {
    let spans = [
        Span { from: 0, to: RATE },
        Span {
            from: RATE,
            to: RATE * 2,
        },
    ];
    let old = [reading("go go", 0.55), reading("go go", 1.1)];
    let next = reading("go go go go", 0.61);
    let rows = align::align(
        &old,
        &spans,
        &[next],
        &[Span {
            from: 0,
            to: 2 * RATE,
        }],
    );
    assert_eq!(
        rows.iter().map(|x| x.text.as_str()).collect::<Vec<_>>(),
        ["go go", "go go"]
    );
    let draft = [reading("meet", 0.5), reading("12/04 today", 1.1)];
    let source = reading("meet 12/04 today", 0.63);
    let rows = align::align(
        &draft,
        &spans,
        &[source],
        &[Span {
            from: 0,
            to: 2 * RATE,
        }],
    );
    assert!(rows.iter().any(|r| r.text.contains("12/04")));
}

#[test]
fn check_only_disputed_cuts_and_bound_the_queue() {
    let grid: Vec<_> = (0..12)
        .map(|i| Span {
            from: i * 2 * RATE,
            to: (i + 1) * 2 * RATE,
        })
        .collect();
    let pcm = vec![0.; grid.last().unwrap().to];
    let source = Audio::from_samples(&pcm);
    let draft = vec![reading("no change", 0.); 12];
    let check = |rows: &[Reading]| {
        boundary::clips("en", &source, &grid, &draft, rows)
            .unwrap()
            .0
    };
    assert!(check(&draft).is_empty());
    let mut weak = draft.clone();
    for row in &mut weak {
        row.words[0].margin = 0.25;
    }
    assert_eq!(check(&weak), [0, 1, 2]);
    weak[1].words[0].corrected = true;
    assert_eq!(check(&weak), [2, 3, 4]);
}

#[test]
fn boundary_repair_requires_matching_context_and_independent_evidence() {
    let left = reading("she saw a moon", 0.);
    let right = reading("light against the sky", 0.8);
    let grid = [
        Span { from: 0, to: 12800 },
        Span {
            from: 12800,
            to: 25600,
        },
        Span {
            from: 25600,
            to: 64000,
        },
    ];
    let candidate = reading("she saw a moonlight against the sky", 0.);
    let repair = |evidence: &str, extra: f64, terms: &str| {
        let mut rows = [left.clone(), right.clone(), reading(evidence, 1.8)];
        let mut clip = candidate.clone();
        for w in &mut clip.words {
            w.start += extra;
            w.end += extra;
        }
        boundary::repair("xx", &grid, &mut rows, &[0], &[clip], terms);
        for row in &rows {
            for word in &row.words {
                assert_eq!(word.key, row.text[word.from..word.to]);
            }
        }
        format!("{} {}", rows[0].text, rows[1].text)
    };
    let prior = "she saw a moon light against the sky";
    assert_eq!(repair("moonlight", 0., ""), prior);
    assert_eq!(repair("moonlight moonlight", 2., ""), prior);
    assert_eq!(repair("moonlight moonlight", 0., "moon"), prior);
    assert_eq!(repair("moonlight moonlight", 0., ""), candidate.text);
}

#[test]
fn a_recording_can_corroborate_a_name_but_not_propagate_a_guess() {
    let named = |count: usize, weak: usize, terms: &str| {
        let mut rows = vec![reading("visit Stonabridge first", 0.)];
        rows[0].words[1].margin = 0.25;
        rows[0].words[1].weak = (weak, weak + 1);
        rows.extend((1..=count).map(|i| reading("near Stonebridge today", i as f64 * 2.)));
        let rank = Ranker::new("en", terms);
        spelling::correct(&mut rows, &rank);
        rows.remove(0)
    };
    let first = named(3, 4, "");
    assert_eq!(first.text, "visit Stonebridge first");
    assert!(first.words[1].corrected);
    assert_eq!(named(2, 4, "").text, "visit Stonabridge first");
    assert_eq!(named(3, 6, "").text, "visit Stonabridge first");
    assert_eq!(named(3, 4, "Stonabridge").text, "visit Stonabridge first");
    for (sentence, margin, expected) in [
        ("visit Stunabridge first", 0.5, "visit Stonebridge first"),
        ("visit Stunabridge first", 4., "visit Stunabridge first"),
        ("visit Stunabridge again", 0.5, "visit Stunabridge again"),
    ] {
        let mut next = reading(sentence, 0.01);
        next.words[1].margin = margin;
        spelling::preserve(&first, &mut next, &Ranker::new("en", ""));
        assert_eq!(next.text, expected);
    }
}

#[test]
fn gap_hints_ignore_overlapping_turns_and_require_a_quiet_cut() {
    let turn = |start, end, speaker| SpeakerTurn {
        start,
        end,
        speaker,
    };
    let intervals = speaker_gaps(&[
        turn(0., 10., 1),
        turn(9., 10., 2),
        turn(11., 12., 2),
        turn(12., 14., 1),
    ])
    .unwrap();
    assert_eq!(intervals, [[494, 556], [594, 606]]);
    assert!(speaker_gaps(&[turn(1., 3., 1), turn(0., 1., 2)]).is_err());
    assert!(speaker_gaps(&[turn(0., 1., 0)]).is_err());
    assert!(speaker_gaps(&[turn(0., f64::NAN, 1)]).is_err());
    let mut pcm = vec![0.2; 27 * RATE];
    pcm[18 * RATE..19 * RATE].fill(0.);
    let mut cut = Boundary::for_language("en");
    cut.limit = audio::REVIEW_WINDOW;
    let input = Audio::from_samples(&pcm);
    assert_eq!(
        input.windows(cut, &intervals).unwrap()[0].to,
        input.windows(cut, &[]).unwrap()[0].to
    );
}

#[test]
fn mel_reuse_matches_fresh_frames_at_both_old_and_new_edges() {
    let bank = Fbank::new();
    let pcm: Vec<_> = (0..60_057)
        .map(|i| ((i * 179) % 113) as f32 / 107. - 0.5)
        .collect();
    let saved = vec![
        (0, bank.features(&pcm[..16000])),
        (16000, bank.features(&pcm[16000..40960])),
    ];
    for (a, b) in [
        (0, 16000),
        (0, 20037),
        (320, 45385),
        (16000, 34000),
        (16320, 40960),
        (4417, 29349),
        (40960, 60057),
    ] {
        let src = &pcm[a..b];
        assert_eq!(bank.recut(src, a, &saved), bank.features(src), "{a}..{b}");
    }
}

#[test]
fn weak_gain_and_invalid_input_must_not_reuse_other_frames() {
    let bank = Fbank::new();
    let mut pcm = vec![0.0001; RATE];
    pcm[RATE / 3..RATE / 2].fill(0.003);
    let cached = vec![(0, bank.features(&pcm))];
    let frames = Audio::from_samples(&pcm)
        .features(&bank, &[Span { from: 0, to: RATE }], true, &cached)
        .unwrap();
    audio::lift_quiet_speech(&mut pcm);
    assert_ne!(cached[0].1, frames[0]);
    assert_eq!(bank.features(&pcm), frames[0]);
    pcm[0] = f32::NAN;
    assert!(
        Audio::from_samples(&pcm)
            .windows(Boundary::STANDARD, &[])
            .is_err()
    );
    assert!(
        Audio::from_samples(&[])
            .windows(Boundary::STANDARD, &[])
            .is_err()
    );
}
