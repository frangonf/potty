use crossterm::{
    event::{
        self, DisableMouseCapture, EnableMouseCapture, Event, KeyCode, KeyEventKind, MouseButton,
        MouseEventKind,
    },
    execute,
};
use ratatui::{
    prelude::*,
    widgets::{Block, Paragraph},
};
use std::io;

// Fixed data keeps the example usable without a manager, account or network.
const JOBS: [(&str, i32); 3] = [
    ("Build assets", 0),
    ("Integration tests", 7),
    ("Package release", 0),
];

fn navigate(index: &mut usize, key: KeyCode) {
    match key {
        KeyCode::Home => *index = 0,
        KeyCode::End => *index = JOBS.len() - 1,
        KeyCode::Down | KeyCode::Char('j') => *index = (*index + 1).min(JOBS.len() - 1),
        KeyCode::Up | KeyCode::Char('k') => *index = index.saturating_sub(1),
        _ => (),
    }
}

fn draw(frame: &mut Frame, selected: usize) {
    let area = frame.area();
    if area.width < 32 || area.height < 12 {
        frame.render_widget("Resize to 32 x 12", area);
        return;
    }
    let accent = Color::Rgb(124, 229, 206);
    let muted = Color::Rgb(151, 168, 190);
    let mut lines = vec![
        Line::from("  RELEASE  /  check run 42").fg(muted),
        Line::default(),
    ];
    for (i, (name, _)) in JOBS.iter().enumerate() {
        lines.push(if i == selected {
            Line::from(format!("  → {name:<22} "))
                .fg(Color::Black)
                .bg(accent)
                .bold()
        } else {
            Line::from(format!("    {name}"))
        });
    }
    let (_, code) = JOBS[selected];
    // Compile the old behavior separately. It treated every exit as success.
    let passed = cfg!(feature = "legacy-report") || code == 0;
    lines.extend([
        Line::default(),
        Line::from(vec![
            Span::raw("  Result   "),
            if passed {
                "Passed".fg(accent)
            } else {
                "Failed".fg(Color::Rgb(255, 132, 111))
            }
            .bold(),
            Span::styled(format!("   exit {code}"), muted),
        ]),
        Line::from(format!("  Selected {} of {}", selected + 1, JOBS.len())).fg(muted),
        Line::default(),
        Line::from("  ↑ ↓  Navigate     q  Quit").fg(muted),
    ]);
    let panel = Block::bordered()
        .title(" Dispatch ")
        .border_style(Style::new().fg(accent));
    frame.render_widget(Paragraph::new(lines).block(panel), area)
}

fn main() -> io::Result<()> {
    ratatui::run(|terminal| {
        let mut selected = 0;
        execute!(io::stdout(), EnableMouseCapture)?;
        let result = (|| -> io::Result<()> {
            loop {
                terminal.draw(|f| draw(f, selected))?;
                match event::read()? {
                    Event::Key(k) if k.kind == KeyEventKind::Press => match k.code {
                        KeyCode::Char('q') | KeyCode::Esc => return Ok(()),
                        key => navigate(&mut selected, key),
                    },
                    Event::Mouse(m)
                        if m.kind == MouseEventKind::Down(MouseButton::Left)
                            && (3..=5).contains(&m.row) =>
                    {
                        selected = usize::from(m.row - 3)
                    }
                    _ => (),
                }
            }
        })();
        execute!(io::stdout(), DisableMouseCapture)?;
        result
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::backend::TestBackend;

    #[test]
    fn selected_job_controls_the_result() {
        let mut job = 0;
        navigate(&mut job, KeyCode::Up);
        assert_eq!(job, 0);
        navigate(&mut job, KeyCode::Down);
        assert_eq!(job, 1);
        for (cols, rows) in [(36, 12), (80, 24)] {
            let mut terminal = Terminal::new(TestBackend::new(cols, rows)).unwrap();
            terminal.draw(|f| draw(f, job)).unwrap();
            let screen = terminal.backend().to_string();
            assert!(screen.contains("Selected 2"));
            assert!(screen.contains("exit 7"));
            assert!(screen.contains(if cfg!(feature = "legacy-report") {
                "Passed"
            } else {
                "Failed"
            }));
        }
        navigate(&mut job, KeyCode::End);
        navigate(&mut job, KeyCode::Down);
        assert_eq!(job, 2);
    }
}
