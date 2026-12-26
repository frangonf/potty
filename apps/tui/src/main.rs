mod cli;
#[cfg(test)]
mod tests;

use std::io::{self, IsTerminal};

use cli::{Job, State, load};
use crossterm::event::{self, Event, KeyCode, KeyEventKind, KeyModifiers};
use ratatui::{
    Frame,
    layout::{Constraint::*, Layout, Margin},
    style::{Color, Style, Stylize},
    text::Line,
    widgets::{Block, BorderType, List, ListState},
};

#[derive(Default)]
struct Dashboard {
    rows: Vec<Job>,
    list: ListState,
    error: Option<&'static str>,
}

impl Dashboard {
    fn refresh(&mut self, data: cli::Result<Vec<Job>>) {
        let prior = self.list.selected().and_then(|i| self.rows.get(i));
        self.error = data.as_ref().err().copied();
        let rows = data.unwrap_or_default();
        let index = prior
            .and_then(|selected| rows.iter().position(|row| row.id == selected.id))
            .unwrap_or(0);
        self.list.select((!rows.is_empty()).then_some(index));
        self.rows = rows;
    }

    fn move_by(&mut self, delta: isize) {
        if let Some(i) = self.list.selected() {
            self.list.select(Some(
                i.saturating_add_signed(delta).min(self.rows.len() - 1),
            ))
        }
    }

    fn draw(&mut self, f: &mut Frame) {
        let area = f.area().inner(Margin::new(1, 1));
        let [title, jobs, selected, keys] =
            Layout::vertical([Length(2), Min(1), Length(2), Length(1)]).areas(area);
        let count = self.rows.len();
        let live = self
            .rows
            .iter()
            .filter(|row| row.state == State::Running)
            .count();
        f.render_widget(
            Line::from(vec![
                " POTTY ".black().on_light_green().bold(),
                "  Project jobs  ".bold(),
                format!("{live} running / {count} shown").dark_gray(),
            ]),
            title,
        );

        let panel = Block::bordered()
            .border_type(BorderType::Rounded)
            .border_style(Color::DarkGray);
        if self.rows.is_empty() {
            f.render_widget(
                self.error.unwrap_or("No jobs in this project").yellow(),
                panel.inner(jobs),
            );
            f.render_widget(panel, jobs);
        } else {
            let rows = self.rows.iter().map(|job| {
                let state = match job.state {
                    State::Running => "running".cyan(),
                    State::Unknown => "unknown".yellow(),
                    State::Exit(0) => "exit 0".light_green(),
                    State::Exit(code) => format!("exit {code}").light_red(),
                    State::Signal(signal) => format!("signal {signal}").yellow(),
                };
                let gap = " ".repeat(13 - state.width());
                Line::from(vec![state, gap.into(), job.name.as_str().into()])
            });
            let list = List::new(rows)
                .block(panel)
                .highlight_symbol("› ")
                .highlight_style(Style::new().white().on_blue().bold());
            f.render_stateful_widget(list, jobs, &mut self.list);
            if let Some(i) = self.list.selected() {
                f.render_widget(
                    Line::from(vec![
                        "Session  ".dark_gray(),
                        self.rows[i].id.as_str().into(),
                    ]),
                    selected,
                );
            }
        }
        f.render_widget("↑ ↓  Select     r  Refresh     q  Quit".cyan(), keys);
    }
}

fn main() -> io::Result<()> {
    let mut args = std::env::args().skip(1);
    let receipt = args.next();
    if matches!(receipt.as_deref(), Some("-h" | "--help")) {
        println!(
            "Usage: potty-tui [RECEIPT_UUID]\nView jobs or one receipt in the current project."
        );
        return Ok(());
    }
    if args.next().is_some() || receipt.as_deref().is_some_and(|id| !cli::uuid(id)) {
        eprintln!("Usage: potty-tui [RECEIPT_UUID]");
        std::process::exit(2)
    }
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Err(io::Error::other(
            "Open potty-tui in an interactive terminal",
        ));
    }
    let mut app = Dashboard::default();
    let refresh = || load(receipt.as_deref(), cli::query);
    app.refresh(refresh());
    ratatui::run(|terminal| {
        loop {
            terminal.draw(|frame| app.draw(frame))?;
            let Event::Key(key) = event::read()? else {
                continue;
            };
            if key.kind == KeyEventKind::Release {
                continue;
            }
            match key.code {
                KeyCode::Esc | KeyCode::Char('q') => return Ok(()),
                KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                    return Ok(());
                }
                KeyCode::Char('r') => app.refresh(refresh()),
                KeyCode::Down | KeyCode::Char('j') => app.move_by(1),
                KeyCode::Up | KeyCode::Char('k') => app.move_by(-1),
                _ => {}
            }
        }
    })
}
