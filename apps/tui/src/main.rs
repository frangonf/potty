mod cli;
#[cfg(test)]
mod tests;

use std::io::{self, IsTerminal};

use cli::{Job, State, load};
use crossterm::{
    event::{
        self, DisableBracketedPaste, EnableBracketedPaste, Event, KeyCode, KeyEventKind,
        KeyModifiers,
    },
    execute,
};
use ratatui::{
    Frame,
    layout::{Constraint::*, Layout, Margin},
    style::{Color, Style, Stylize},
    text::Line,
    widgets::{Block, BorderType, List, ListState},
};
use serde_json::Value;

#[derive(Default)]
struct ReceiptInput {
    value: String,
    invalid: bool,
}

impl ReceiptInput {
    fn push(&mut self, c: char) {
        if self.invalid {
            return;
        }
        self.value.push(c);
        if !cli::uuid_prefix(&self.value) {
            self.value.pop();
            // Never submit a valid prefix of an overlong or malformed ID.
            self.invalid = true;
        }
    }

    fn paste(&mut self, value: String) {
        self.invalid = !cli::uuid(&value);
        self.value = if self.invalid { String::new() } else { value };
    }
}

#[derive(Default)]
struct Dashboard {
    rows: Vec<Job>,
    list: ListState,
    error: Option<&'static str>,
    receipt: Option<String>,
    input: Option<ReceiptInput>,
}

impl Dashboard {
    fn reload(&mut self, query: impl FnOnce(&[&str]) -> cli::Result<Value>) {
        self.refresh(load(self.receipt.as_deref(), query));
    }

    // Return true to quit. Editing never invokes the CLI until a valid
    // receipt is explicitly submitted.
    fn handle(&mut self, event: Event, query: impl FnOnce(&[&str]) -> cli::Result<Value>) -> bool {
        let key = match event {
            Event::Key(key) if key.kind != KeyEventKind::Release => key,
            Event::Paste(value) => {
                if let Some(input) = &mut self.input {
                    input.paste(value);
                }
                return false;
            }
            _ => return false,
        };
        let control = key.modifiers.contains(KeyModifiers::CONTROL);
        if key.code == KeyCode::Char('c') && control {
            return true;
        }
        if let Some(input) = &mut self.input {
            match key.code {
                KeyCode::Esc => self.input = None,
                KeyCode::Char('u') if control => *input = ReceiptInput::default(),
                KeyCode::Backspace => {
                    if !input.invalid {
                        input.value.pop();
                    }
                    input.invalid = false;
                }
                KeyCode::Enter if !input.invalid && cli::uuid(&input.value) => {
                    self.receipt = Some(std::mem::take(&mut input.value));
                    self.input = None;
                    self.reload(query);
                }
                KeyCode::Enter => input.invalid = true,
                KeyCode::Char(c) if !control => input.push(c),
                _ => {}
            }
        } else {
            match key.code {
                KeyCode::Esc if self.receipt.is_some() => {
                    self.receipt = None;
                    self.reload(query);
                }
                KeyCode::Esc | KeyCode::Char('q') => return true,
                KeyCode::Char('s') if !control => self.input = Some(ReceiptInput::default()),
                KeyCode::Char('r') if !control => self.reload(query),
                KeyCode::Down | KeyCode::Char('j') => self.move_by(1),
                KeyCode::Up | KeyCode::Char('k') => self.move_by(-1),
                _ => {}
            }
        }
        false
    }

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
        let panel = Block::bordered()
            .border_type(BorderType::Rounded)
            .border_style(Color::DarkGray);
        if let Some(input) = &self.input {
            f.render_widget("Look up a job receipt".bold(), title);
            f.render_widget(format!(" {}_", input.value).cyan(), panel.inner(jobs));
            f.render_widget(panel.title(" Receipt UUID "), jobs);
            f.render_widget(
                if input.invalid {
                    "Invalid receipt. Backspace to correct or paste a lowercase UUID.".yellow()
                } else {
                    "Type or paste the lowercase ID from potty run --id auto (stderr).".dark_gray()
                },
                selected,
            );
            f.render_widget(
                "Enter  Look up    Ctrl+U  Clear    Esc  Cancel".cyan(),
                keys,
            );
            return;
        }
        let count = self.rows.len();
        let live = self
            .rows
            .iter()
            .filter(|row| row.state == State::Running)
            .count();
        f.render_widget(
            Line::from(vec![
                " POTTY ".black().on_light_green().bold(),
                (if self.receipt.is_some() {
                    "  Receipt status  "
                } else {
                    "  Project jobs  "
                })
                .bold(),
                format!("{live} running / {count} shown").dark_gray(),
            ]),
            title,
        );

        let [identity, warning] = Layout::vertical([Length(1), Length(1)]).areas(selected);
        if self.rows.is_empty() {
            f.render_widget(
                self.error
                    .unwrap_or("No jobs in this project. Press s to look up a saved receipt.")
                    .yellow(),
                panel.inner(jobs),
            );
            f.render_widget(panel, jobs);
            if let Some(receipt) = &self.receipt {
                f.render_widget(format!("Receipt  {receipt}"), identity);
            }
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
                    identity,
                );
            }
        }
        if self.receipt.is_some()
            && (self.error.is_some()
                || self
                    .rows
                    .first()
                    .is_some_and(|job| job.state == State::Unknown))
        {
            f.render_widget(
                "Check the effects of the command before retrying.".yellow(),
                warning,
            );
        }
        f.render_widget(
            (if self.receipt.is_some() {
                "s  Receipt    r  Refresh    Esc  Jobs    q  Quit"
            } else {
                "s  Receipt    r  Refresh    ↑ ↓  Select    q  Quit"
            })
            .cyan(),
            keys,
        );
    }
}

struct PasteMode;

impl Drop for PasteMode {
    fn drop(&mut self) {
        let _ = execute!(io::stdout(), DisableBracketedPaste);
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
    let mut app = Dashboard {
        receipt,
        ..Dashboard::default()
    };
    app.reload(cli::query);
    ratatui::run(|terminal| {
        execute!(io::stdout(), EnableBracketedPaste)?;
        let _paste = PasteMode;
        loop {
            terminal.draw(|frame| app.draw(frame))?;
            if app.handle(event::read()?, cli::query) {
                return Ok(());
            }
        }
    })
}
