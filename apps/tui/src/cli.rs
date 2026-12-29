use std::{
    env,
    io::Read,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use serde_json::Value;

pub type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "Invalid CLI response";
const LIMIT: u64 = 256 * 1024;

#[derive(Debug, PartialEq)]
pub enum State {
    Running,
    Exit(u8),
    Signal(u8),
    Unknown,
}

pub struct Job {
    pub id: String,
    pub name: String,
    pub state: State,
}

pub fn uuid(s: &str) -> bool {
    s.len() == 36 && uuid_prefix(s)
}

pub fn uuid_prefix(s: &str) -> bool {
    s.len() <= 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}

fn id(value: &Value) -> Result<String> {
    value
        .as_str()
        .filter(|s| uuid(s))
        .map(String::from)
        .ok_or(INVALID)
}

fn outcome(row: &Value) -> Result<State> {
    let code = |v: &Value| v.as_u64().and_then(|n| u8::try_from(n).ok()).ok_or(INVALID);
    if let Some(signal) = row.get("signal") {
        let signal = code(signal)?;
        if signal > 0 {
            return Ok(State::Signal(signal));
        }
    }
    Ok(State::Exit(code(&row["exitCode"])?))
}

fn job(row: &Value) -> Result<Job> {
    let name = row["name"].as_str().ok_or(INVALID)?;
    let name = name
        .chars()
        .take(64)
        .map(|c| match c {
            '\u{061c}'
            | '\u{200e}'
            | '\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}' => '�',
            c if c.is_control() => '�',
            _ => c,
        })
        .collect();
    let state = if row["ended"].as_u64().is_some() {
        outcome(row)?
    } else if row["task"] == true
        && row.get("ended").is_none()
        && row.get("exitCode").is_none()
        && row.get("signal").is_none()
    {
        State::Running
    } else {
        return Err(INVALID);
    };
    Ok(Job {
        id: id(&row["id"])?,
        name,
        state,
    })
}

pub fn load(receipt: Option<&str>, run: impl FnOnce(&[&str]) -> Result<Value>) -> Result<Vec<Job>> {
    if let Some(receipt) = receipt {
        if !uuid(receipt) {
            return Err("Expected a lowercase receipt UUID");
        }
        let row = run(&["status", receipt])?;
        if row["id"] != receipt {
            return Err(INVALID);
        }
        let state = match (
            row["state"].as_str(),
            row.get("exitCode"),
            row.get("signal"),
        ) {
            (Some("unknown"), None, None) => State::Unknown,
            (Some("running"), None, None) => State::Running,
            (Some("exited"), Some(_), None) | (Some("signaled"), None, Some(_)) => outcome(&row)?,
            _ => return Err(INVALID),
        };
        return Ok(vec![Job {
            id: id(&row["sessionId"])?,
            name: format!("Receipt {receipt}"),
            state,
        }]);
    }

    let response = run(&["jobs", "--json"])?;
    // The standalone manager retains 32 results and up to eight live sessions.
    let rows = response
        .as_array()
        .filter(|rows| rows.len() <= 40)
        .ok_or(INVALID)?;
    rows.iter().map(job).collect()
}

fn bounded(reader: impl Read) -> Result<Value> {
    let mut buffer = Vec::new();
    reader
        .take(LIMIT + 1)
        .read_to_end(&mut buffer)
        .map_err(|_| INVALID)?;
    if buffer.len() as u64 > LIMIT {
        return Err(INVALID);
    }
    serde_json::from_slice(&buffer).map_err(|_| INVALID)
}

// Drain stdout while the CLI runs. Never display output from a failed lookup.
pub fn query(args: &[&str]) -> Result<Value> {
    let program = match env::var_os("POTTY_CLI") {
        Some(file) if Path::new(&file).is_absolute() => file,
        Some(_) => return Err("Use an absolute executable path for POTTY_CLI."),
        None => "potty".into(),
    };
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "Cannot start potty. Check PATH or POTTY_CLI.")?;
    let stdout = child.stdout.take().unwrap();
    let reader = thread::spawn(move || bounded(stdout));
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if !status.success() => {
                return Err("Lookup failed. Check this project and receipt.");
            }
            Ok(Some(_)) if reader.is_finished() => return reader.join().map_err(|_| INVALID)?,
            Ok(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("CLI lookup failed or timed out");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn oversized_json_never_truncates_to_an_accepted_reply() {
        let mut bytes = vec![b' '; super::LIMIT as usize + 1];
        bytes[..2].copy_from_slice(b"[]");
        assert!(super::bounded(&bytes[..]).is_err());
    }
}
