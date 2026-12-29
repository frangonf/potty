use super::*;
use ratatui::{Terminal, backend::TestBackend};
use serde_json::json;

const FIRST: &str = "45cf35aa-1dbc-4dda-a3d0-561b73aaf72a";
const SECOND: &str = "fb4953f4-d3a6-438a-b86a-9660b824690d";

fn jobs() -> Vec<Job> {
    load(None, |args| {
        assert_eq!(args, ["jobs", "--json"]);
        Ok(json!([
            {"id": FIRST, "name": "build", "task": true, "started": 42},
            {"id": SECOND, "name": "test\u{1b}[2J\u{202e}\n", "ended": 123, "exitCode": 7, "captured":true}
        ]))
    }).unwrap()
}

fn screen(app: &mut Dashboard, width: u16, height: u16) -> String {
    let mut term = Terminal::new(TestBackend::new(width, height)).unwrap();
    term.draw(|frame| app.draw(frame)).unwrap();
    term.backend()
        .buffer()
        .content
        .iter()
        .map(|c| c.symbol())
        .collect()
}

#[test]
fn jobs_use_a_read_only_command_and_names_are_inert() {
    let mut app = Dashboard::default();
    app.refresh(Ok(jobs()));
    let output = screen(&mut app, 80, 14);
    for text in ["build", "running", "test", "exit 7", FIRST] {
        assert!(output.contains(text), "{text} missing in {output}");
    }
    assert!(!output.contains(['\x1b', '\u{202e}', '\n']));
    screen(&mut app, 9, 2);
}

#[test]
fn refresh_tracks_the_selected_session_and_clears_stale_results_on_error() {
    let mut app = Dashboard::default();
    app.refresh(Ok(jobs()));
    app.move_by(1);
    let mut reversed = jobs();
    reversed.reverse();
    app.refresh(Ok(reversed));
    assert!(screen(&mut app, 80, 14).contains(SECOND));
    app.refresh(Err("Unavailable"));
    let output = screen(&mut app, 80, 14);
    assert!(output.contains("Unavailable"));
    assert!(!output.contains(SECOND));
    app.move_by(-1);
    app.refresh(Ok(vec![]));
    assert!(screen(&mut app, 80, 14).contains("No jobs"));
}

#[test]
fn status_checks_both_identities_and_never_promotes_unknown_to_success() {
    let rows = load(Some(FIRST), |args| {
        assert_eq!(args, ["status", FIRST]);
        Ok(json!({"id":FIRST,"sessionId":SECOND,"state":"unknown"}))
    })
    .unwrap();
    assert_eq!(rows[0].id, SECOND);
    assert_eq!(rows[0].state, State::Unknown);
    assert!(load(Some("--help"), |_| panic!("unexpected CLI invocation")).is_err());
    for bad in [
        json!({"id":SECOND,"sessionId":FIRST,"state":"exited","exitCode":0}),
        json!({"id":FIRST,"sessionId":"wrong","state":"exited","exitCode":0}),
        json!({"id":FIRST,"sessionId":SECOND,"state":"exited"}),
        json!({"id":FIRST,"sessionId":SECOND,"state":"gone"}),
        json!({"id":FIRST,"sessionId":SECOND,"state":"unknown","exitCode":0}),
        json!({"id":FIRST,"sessionId":SECOND,"state":"running","signal":1}),
        json!({"id":FIRST,"sessionId":SECOND,"state":"signaled","signal":0}),
    ] {
        assert!(load(Some(FIRST), |_| Ok(bad)).is_err());
    }
}

#[test]
fn signal_takes_precedence_and_malformed_history_is_rejected() {
    let row = json!({"id":FIRST,"name":"tests","ended":42,"exitCode":0,"signal":15});
    assert_eq!(
        load(None, |_| Ok(json!([row]))).unwrap()[0].state,
        State::Signal(15)
    );
    for bad in [
        json!({"jobs":[]}),
        json!([{"id":FIRST,"name":"test","ended":2}]),
        json!([{"id":FIRST,"name":"test","task":true,"exitCode":0}]),
        json!([{"id":FIRST,"name":"test","ended":42,"exitCode":260}]),
        json!(vec![row; 41]),
    ] {
        assert!(load(None, |_| Ok(bad)).is_err());
    }
}

fn key(code: KeyCode) -> Event {
    Event::Key(event::KeyEvent::new(code, KeyModifiers::NONE))
}

fn edit(app: &mut Dashboard, event: Event) {
    assert!(!app.handle(event, |_| panic!("unexpected lookup")));
}

#[test]
fn lookup_submits_once_then_refreshes_only_that_receipt_and_clears_stale_results() {
    let mut app = Dashboard::default();
    app.refresh(Ok(jobs()));
    edit(&mut app, key(KeyCode::Char('s')));
    for c in FIRST.chars() {
        edit(&mut app, key(KeyCode::Char(c)));
    }
    let prompt = screen(&mut app, 80, 14);
    assert!(prompt.contains("Receipt UUID") && prompt.contains(FIRST));
    assert!(!prompt.contains("running"));
    screen(&mut app, 9, 2);
    let mut release = event::KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE);
    release.kind = KeyEventKind::Release;
    edit(&mut app, Event::Key(release));
    assert!(!app.handle(key(KeyCode::Enter), |args| {
        assert_eq!(args, ["status", FIRST]);
        Ok(json!({"id":FIRST,"sessionId":SECOND,"state":"exited","exitCode":7}))
    }));
    let status = screen(&mut app, 80, 14);
    for expected in [FIRST, SECOND, "exit 7", "Esc"] {
        assert!(status.contains(expected));
    }
    edit(&mut app, key(KeyCode::Enter));
    assert!(!app.handle(key(KeyCode::Char('r')), |args| {
        assert_eq!(args, ["status", FIRST]);
        Err("Lookup failed")
    }));
    let missing = screen(&mut app, 80, 14);
    assert!(missing.contains("Lookup failed") && missing.contains("before retrying"));
    assert!(!missing.contains("exit 7") && !missing.contains(SECOND));
    assert!(!app.handle(key(KeyCode::Esc), |args| {
        assert_eq!(args, ["jobs", "--json"]);
        Ok(json!([]))
    }));
    let jobs = screen(&mut app, 80, 14);
    assert!(jobs.contains("No jobs") && jobs.contains("Press s") && !jobs.contains(FIRST));
}

#[test]
fn clearing_draft_does_not_change_the_current_receipt_or_refresh_it() {
    let mut app = Dashboard {
        receipt: Some(FIRST.into()),
        ..Dashboard::default()
    };
    app.reload(|_| Ok(json!({"id":FIRST,"sessionId":SECOND,"state":"exited","exitCode":0})));
    edit(&mut app, key(KeyCode::Char('s')));
    edit(&mut app, Event::Paste(SECOND.into()));
    edit(
        &mut app,
        Event::Key(event::KeyEvent::new(
            KeyCode::Char('u'),
            KeyModifiers::CONTROL,
        )),
    );
    assert!(!screen(&mut app, 80, 14).contains(SECOND));
    edit(&mut app, key(KeyCode::Enter));
    assert!(screen(&mut app, 80, 14).contains("Invalid receipt"));
    edit(&mut app, key(KeyCode::Esc));
    let restored = screen(&mut app, 80, 14);
    for expected in [FIRST, SECOND, "exit 0"] {
        assert!(restored.contains(expected));
    }
    edit(&mut app, key(KeyCode::Char('s')));
    edit(&mut app, Event::Paste(SECOND.into()));
    assert!(!app.handle(key(KeyCode::Enter), |args| {
        assert_eq!(args, ["status", SECOND]);
        Ok(json!({"id":SECOND,"sessionId":FIRST,"state":"signaled","signal":15}))
    }));
    let changed = screen(&mut app, 80, 14);
    assert!(changed.contains("signal 15") && !changed.contains("exit 0"));
}

#[test]
fn malformed_overlong_or_cancelled_receipts_never_query_or_display_untrusted_input() {
    let mut app = Dashboard::default();
    app.refresh(Ok(jobs()));
    app.move_by(1);
    edit(&mut app, Event::Paste("rqs".into()));
    for input in [
        "--help",
        "x",
        &FIRST.to_uppercase(),
        &format!("{FIRST}0"),
        &format!("{FIRST}\n"),
    ] {
        edit(&mut app, key(KeyCode::Char('s')));
        edit(&mut app, Event::Paste(input.into()));
        edit(&mut app, key(KeyCode::Enter));
        assert!(screen(&mut app, 80, 14).contains("Invalid receipt"));
        edit(&mut app, key(KeyCode::Esc));
        assert!(screen(&mut app, 80, 14).contains(SECOND));
    }
    edit(&mut app, key(KeyCode::Char('s')));
    for c in FIRST.chars().chain(['x', 'q', 'r']) {
        edit(&mut app, key(KeyCode::Char(c)));
    }
    edit(&mut app, key(KeyCode::Enter));
    assert!(screen(&mut app, 80, 14).contains("Invalid receipt"));
    edit(&mut app, key(KeyCode::Backspace));
    edit(&mut app, key(KeyCode::Backspace));
    edit(&mut app, key(KeyCode::Enter));
    edit(&mut app, Event::Paste(FIRST.into()));
    assert!(!app.handle(key(KeyCode::Enter), |args| {
        assert_eq!(args, ["status", FIRST]);
        Ok(json!({"id":FIRST,"sessionId":SECOND,"state":"unknown"}))
    }));
    let unknown = screen(&mut app, 80, 14);
    assert!(unknown.contains("unknown") && unknown.contains("before retrying"));
    assert!(!unknown.contains("exit 0"));
}
