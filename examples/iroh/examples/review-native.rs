//! Private receiver for @potty/session/peer. The relay is local to this
//! process and the only operation on a peer is GET on one fixed API path.
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayConfig, RelayMap, RelayMode, RelayUrl, SecretKey,
    TransportAddr,
    dns::DnsResolver,
    endpoint::{NetReportConfig, PortmapperConfig, presets},
};
use iroh_relay::server::{
    Access, AccessControl, ClientRequest, RelayConfig as Listener, Server, ServerConfig,
};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Read},
    net::Ipv4Addr,
    process::ExitCode,
    sync::{Arc, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::mpsc,
    time::{Instant, timeout, timeout_at},
};

// 49190 is the browser service protocol discriminator, never a TCP port.
const ALPN: &[u8] = b"potty/tcp/1/49190";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Options {
    origin: String,
    path: String,
    ttl: Duration,
}
impl Options {
    fn parse(args: &[String]) -> Result<Self> {
        let [origin, path, seconds] = args else {
            return Err("Expected origin, path, seconds".into());
        };
        let port: u16 = origin
            .strip_prefix("http://127.0.0.1:")
            .ok_or("Expected loopback")?
            .parse()?;
        let ttl = seconds.parse::<u64>()?;
        let safe = path.strip_prefix("/api/").is_some_and(|tail| {
            tail.split('/').all(|segment| {
                !segment.is_empty()
                    && !segment.starts_with('.')
                    && segment
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
            })
        });
        if port < 1024
            || *origin != format!("http://127.0.0.1:{port}")
            || !safe
            || path.len() > 256
            || !(1..=3600).contains(&ttl)
        {
            return Err("Invalid review scope".into());
        }
        Ok(Self {
            origin: origin.clone(),
            path: path.clone(),
            ttl: Duration::from_secs(ttl),
        })
    }
}

// The browser-only lab relay continues to require Origin on every connection.
// Here the single exception is our own native endpoint, authenticated by Iroh.
#[derive(Debug)]
struct Gate {
    origin: String,
    receiver: EndpointId,
    publisher: OnceLock<EndpointId>,
}
impl Gate {
    fn admit(&self, id: EndpointId, origin: Option<&str>) -> bool {
        if id == self.receiver {
            return origin.is_none();
        }
        origin == Some(self.origin.as_str()) && self.publisher.get_or_init(|| id) == &id
    }
    fn pair(&self, line: &str) -> Result<EndpointId> {
        let id = self.publisher.get().ok_or("Browser not connected")?;
        if line != format!("pair {id}") {
            return Err("Wrong publisher".into());
        }
        Ok(*id)
    }
}
impl AccessControl for Gate {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        let origin = request
            .headers()
            .get("origin")
            .map(|v| v.to_str().unwrap_or(""));
        if request.uri().query().is_none()
            && request.headers().get_all("origin").iter().count() <= 1
            && self.admit(request.endpoint_id(), origin)
        {
            Access::Allow
        } else {
            Access::Deny { reason: None }
        }
    }
}

async fn frame(reader: &mut (impl AsyncRead + Unpin), limit: usize) -> Result<Vec<u8>> {
    let count = reader.read_u32().await? as usize;
    if count > limit {
        return Err("Frame too large".into());
    }
    let mut body = vec![0; count];
    reader.read_exact(&mut body).await?;
    Ok(body)
}

// See packages/session/src/peer-http.ts. The browser sends the first byte,
// then reads a framed request. A credit permits one bounded response frame.
async fn exchange(
    reader: &mut (impl AsyncRead + Unpin),
    writer: &mut (impl AsyncWrite + Unpin),
    path: &str,
) -> Result<Value> {
    if reader.read_u8().await? != 1 {
        return Err("Peer refused".into());
    }
    let request = serde_json::to_vec(&json!({"version":1,"method":"GET","type":"","path":path}))?;
    writer.write_u32(request.len().try_into()?).await?;
    writer.write_all(&request).await?;
    writer.write_u32(0).await?;
    let metadata: Value = serde_json::from_slice(&frame(reader, 8192).await?)?;
    let status = metadata["status"].as_u64().ok_or("Missing status")?;
    let mime = metadata["type"].as_str().ok_or("Missing content type")?;
    if metadata.as_object().is_none_or(|fields| fields.len() != 2)
        || !(200..300).contains(&status)
        || mime.len() > 256
        || !mime.bytes().all(|b| (32..=126).contains(&b))
    {
        return Err("Unexpected response".into());
    }
    let mut body = Vec::new();
    if !matches!(status, 204 | 205) {
        let mut frames = 0;
        loop {
            frames += 1;
            if frames > 128 {
                return Err("Too many frames".into());
            }
            writer.write_all(&[0, 0, 0, 1, 1]).await?;
            let chunk = frame(reader, (512 * 1024 - body.len()).min(65536)).await?;
            if chunk.is_empty() {
                break;
            }
            if body.is_empty() {
                println!("{}", json!({"event": "body"}));
            }
            body.extend_from_slice(&chunk);
        }
    }
    // Never print remote strings, HTML, paths supplied in a response or content.
    let mut result = json!({"event":"response","status":status,"bytes":body.len()});
    if mime.split(';').next() == Some("application/json") {
        let value: Value = serde_json::from_slice(&body)?;
        result["notes"] = json!(value["notes"].as_array().map(Vec::len));
        result["linuxArm64"] = json!(
            value["server"]
                .as_str()
                .is_some_and(|s| s.ends_with("linux arm64"))
        );
    }
    Ok(result)
}

async fn get(endpoint: &Endpoint, relay: &RelayUrl, id: EndpointId, path: &str) -> Result<Value> {
    let target = EndpointAddr::new(id).with_relay_url(relay.clone());
    let connection = endpoint.connect(target, ALPN).await?;
    let paths = connection.paths();
    if connection.remote_id() != id
        || connection.alpn() != ALPN
        || paths.is_empty()
        || !paths
            .iter()
            .all(|p| matches!(p.remote_addr(), TransportAddr::Relay(url) if url == relay))
    {
        return Err("Unexpected peer or route".into());
    }
    let (mut send, mut recv) = connection.accept_bi().await?;
    let result = exchange(&mut recv, &mut send, path).await;
    connection.close(0u32.into(), b"");
    result
}

// A blocking stdin read must never hold the runtime open after expiry.
fn commands() -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel(1);
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut line = String::new();
            if input.by_ref().take(128).read_line(&mut line).is_err() || !line.ends_with('\n') {
                break;
            }
            line.pop();
            if tx.blocking_send(line).is_err() {
                break;
            }
        }
    });
    rx
}

async fn session(
    endpoint: &Endpoint,
    gate: &Gate,
    relay: &RelayUrl,
    path: &str,
    expires: u64,
) -> Result<()> {
    let mut input = commands();
    println!(
        "{}",
        json!({"event":"ready","id":endpoint.id().to_string(),"relay":relay.origin().ascii_serialization(),"path":path,"expiresAt":expires})
    );
    let mut paired = None;
    let mut remaining = 8;
    while let Some(line) = input.recv().await {
        if now()? >= expires {
            return Err("Expired".into());
        }
        match line.as_str() {
            "stop" => return Ok(()),
            "get" if remaining > 0 => {
                let id = paired.ok_or("Not paired")?;
                remaining -= 1;
                // Control withdrawal wins even if a response is buffered.
                tokio::select! {
                    biased;
                    command=input.recv()=>match command.as_deref(){
                        Some("stop")|None=>return Ok(()),
                        _=>return Err("Wait for the previous call".into()),
                    },
                    result=timeout(Duration::from_secs(10),get(endpoint,relay,id,path))=>{
                        let report=result??;
                        if now()? >= expires {return Err("Expired".into())}
                        println!("{report}");
                    }
                }
            }
            _ if paired.is_none() => {
                paired = Some(gate.pair(&line)?);
                println!("{}", json!({"event":"paired"}));
            }
            _ => return Err("Invalid command".into()),
        }
    }
    Ok(())
}
fn now() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}

async fn run(options: Options) -> Result<&'static str> {
    let deadline = Instant::now() + options.ttl;
    let expires = now()? + options.ttl.as_millis() as u64;
    let secret = SecretKey::generate();
    let gate = Arc::new(Gate {
        origin: options.origin,
        receiver: secret.public(),
        publisher: OnceLock::new(),
    });
    let mut listener = Listener::new((Ipv4Addr::LOCALHOST, 0));
    listener.access = gate.clone();
    let mut config = ServerConfig::default();
    config.relay = Some(listener);
    let server = Server::spawn(config).await?;
    let relay: RelayUrl = format!("http://{}", server.http_addr().ok_or("No relay")?).parse()?;
    let endpoint = Endpoint::builder(presets::Minimal)
        .secret_key(secret)
        .clear_ip_transports()
        .portmapper_config(PortmapperConfig::Disabled)
        .net_report_config(NetReportConfig::minimal())
        .dns_resolver(DnsResolver::builder().disable_fallback().build())
        .relay_mode(RelayMode::Custom(RelayMap::from_iter([RelayConfig::new(
            relay.clone(),
            None,
        )])))
        .bind()
        .await?;
    let outcome = timeout_at(
        deadline,
        session(&endpoint, &gate, &relay, &options.path, expires),
    )
    .await;
    timeout(Duration::from_secs(2), endpoint.close()).await?;
    timeout(Duration::from_secs(2), server.shutdown()).await??;
    match outcome {
        Ok(done) => {
            done?;
            Ok("closed")
        }
        Err(_) => Ok("expired"),
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let result = match Options::parse(&args) {
        Ok(options) => run(options).await,
        Err(error) => Err(error),
    };
    match result {
        Ok(event) => {
            println!("{}", json!({"event":event}));
            ExitCode::SUCCESS
        }
        Err(_) => {
            println!("{}", json!({"event":"refused"}));
            ExitCode::FAILURE
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn only_a_loopback_browser_and_one_temporary_read() {
        let options = |origin: &str, path: &str, ttl: &str| {
            Options::parse(&[origin.into(), path.into(), ttl.into()])
        };
        let site = "http://127.0.0.1:5180";
        assert!(options(site, "/api/notes", "60").is_ok());
        for origin in [
            "https://service.invalid",
            "http://127.0.0.1:0",
            "http://127.0.0.1:80",
            "http://127.0.0.1:5180/",
            "http://localhost:5180",
            "http://127.0.0.1:5180?key=secret",
        ] {
            assert!(options(origin, "/api/notes", "60").is_err());
        }
        for path in [
            "http://localhost/api",
            "/api",
            "/api/",
            "/api/..",
            "/api/notes?token=x",
            "/api/admin#anchor",
            "/api/../admin",
            "/api/x%2Fy",
            "/api/\\x",
            "/api/a//b",
        ] {
            assert!(options(site, path, "60").is_err());
        }
        for ttl in ["0", "3601", "-1", "1.1", "1e3"] {
            assert!(options(site, "/api/notes", ttl).is_err());
        }
    }

    #[test]
    fn relay_and_receiver_pin_two_distinct_authenticated_ids() {
        let origin = "http://127.0.0.1:5180".to_string();
        let receiver = SecretKey::generate().public();
        let publisher = SecretKey::generate().public();
        let stranger = SecretKey::generate().public();
        let gate = Gate {
            origin: origin.clone(),
            receiver,
            publisher: OnceLock::new(),
        };
        assert!(gate.admit(receiver, None));
        assert!(!gate.admit(stranger, None));
        assert!(!gate.admit(publisher, Some("http://127.0.0.1:5181")));
        assert!(!gate.admit(receiver, Some(&origin)));
        let command = format!("pair {publisher}");
        assert!(gate.pair(&command).is_err());
        assert!(gate.admit(publisher, Some(&origin)));
        assert!(!gate.admit(stranger, Some(&origin)));
        assert!(gate.pair(&format!("pair {receiver}")).is_err());
        assert!(gate.pair(&format!("pair {stranger}")).is_err());
        assert!(gate.pair(&command[..16]).is_err());
        assert_eq!(gate.pair(&command).unwrap(), publisher);
    }

    fn wire(fields: &[&[u8]]) -> Vec<u8> {
        let mut bytes = vec![1];
        for field in fields {
            bytes.extend_from_slice(&(field.len() as u32).to_be_bytes());
            bytes.extend_from_slice(field);
        }
        bytes
    }

    #[tokio::test]
    async fn get_uses_the_public_browser_frames_and_only_reports_counts() {
        let mut sent = Vec::new();
        let meta = br#"{"status":200,"type":"application/json"}"#;
        let mut input = Cursor::new(wire(&[
            meta,
            br#"{"notes":["sensitive"],"#,
            br#""server":"Node on linux arm64"}"#,
            b"",
        ]));
        let result = exchange(&mut input, &mut sent, "/api/notes").await.unwrap();
        assert_eq!(result["status"], 200);
        assert_eq!(result["notes"], 1);
        assert_eq!(result["linuxArm64"], true);
        assert!(!result.to_string().contains("sensitive"));
        let mut request = Cursor::new(sent);
        let metadata: Value =
            serde_json::from_slice(&frame(&mut request, 8192).await.unwrap()).unwrap();
        assert_eq!(
            metadata,
            json!({"version":1,"method":"GET","type":"","path":"/api/notes"})
        );
        assert!(frame(&mut request, 0).await.unwrap().is_empty());
        for _ in 0..3 {
            assert_eq!(frame(&mut request, 1).await.unwrap(), vec![1]);
        }
        assert_eq!(request.position() as usize, request.get_ref().len());
    }

    #[tokio::test]
    async fn truncated_and_oversized_responses_and_redirects_fail_closed() {
        let meta = br#"{"status":200,"type":"text/plain"}"#;
        let large = vec![0; 65537];
        let mut many = vec![&large[..65536]; 9];
        many.insert(0, meta);
        many.push(b"");
        for bad in [
            vec![0],
            vec![1, 255, 255, 255, 255],
            wire(&[meta, b"missing EOF"]),
            wire(&[meta, &large, b""]),
            wire(&many),
            wire(&[br#"{"status":302,"type":""}"#, b""]),
            wire(&[br#"{"status":200,"type":"","cookie":"x"}"#, b""]),
            wire(&[br#"{"status":200,"type":"x\n"}"#, b""]),
        ] {
            assert!(
                exchange(&mut Cursor::new(bad), &mut Vec::new(), "/api/notes")
                    .await
                    .is_err()
            );
        }
    }
}
