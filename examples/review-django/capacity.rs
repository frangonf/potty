// Fixed HTTP/1.1 fixture. Read one bounded header, then close the connection.
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::Duration;

fn capacity(path: &str) -> Option<String> {
    let (a, b) = path
        .strip_prefix("/capacity?seats=")?
        .split_once("&used=")?;
    let seats: u32 = a.parse().ok()?;
    let used: u32 = b.parse().ok()?;
    if !(1..=1000).contains(&seats) || used > seats {
        return None;
    }
    Some(format!(
        r#"{{"remaining":{},"arch":"{}","os":"{}"}}"#,
        seats - used,
        std::env::consts::ARCH,
        std::env::consts::OS
    ))
}

fn serve(mut stream: TcpStream) -> io::Result<()> {
    let timeout = Some(Duration::from_secs(3));
    stream.set_read_timeout(timeout)?;
    stream.set_write_timeout(timeout)?;
    let mut buffer = [0; 8192];
    let mut filled = 0;
    loop {
        let n = stream.read(&mut buffer[filled..])?;
        if n == 0 {
            return Ok(());
        }
        filled += n;
        if buffer[..filled].windows(4).any(|s| s == b"\r\n\r\n") {
            break;
        }
    }
    let line = buffer[..filled]
        .split(|b| *b == b'\n')
        .next()
        .unwrap_or_default();
    let request = std::str::from_utf8(line)
        .unwrap_or_default()
        .split_ascii_whitespace()
        .collect::<Vec<_>>();
    let bad = (
        "400 Bad Request",
        r#"{"error":"expected capacity and count"}"#.to_string(),
    );
    let (status, body) = match request.as_slice() {
        ["GET", "/capacity/status", _] => ("200 OK", "{}".to_string()),
        ["GET", path, _] if path.starts_with("/capacity?") => match capacity(path) {
            Some(body) => ("200 OK", body),
            None => bad,
        },
        ["GET", _, _] => ("404 Not Found", "{}".to_string()),
        [_, _, _] => ("405 Method Not Allowed", "{}".to_string()),
        _ => bad,
    };
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}
fn main() -> io::Result<()> {
    let listener = TcpListener::bind((
        "127.0.0.1",
        std::env::var("PORT").unwrap().parse::<u16>().unwrap(),
    ))?;
    for stream in listener.incoming().flatten() {
        let _ = serve(stream);
    }
    Ok(())
}
