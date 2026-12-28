// Disposable loopback relay for the local demo and browser test.
use iroh_relay::server::{Access, AccessControl, ClientRequest, RelayConfig, Server, ServerConfig};
use std::{io, net::Ipv4Addr, sync::Arc};

#[derive(Debug)]
struct DemoOrigin(String);

impl AccessControl for DemoOrigin {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        if request
            .headers()
            .get("origin")
            .is_some_and(|v| v == self.0.as_str())
        {
            Access::Allow
        } else {
            Access::Deny { reason: None }
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let origin = std::env::args().nth(1).ok_or("missing demo origin")?;
    let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
    relay.access = Arc::new(DemoOrigin(origin));
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    let server = Server::spawn(config).await?;
    println!(
        "http://{}",
        server.http_addr().ok_or("missing relay address")?
    );
    // The parent closes the pipe when the demo ends or if it exits early.
    io::stdin().read_line(&mut String::new())?;
    server.shutdown().await?;
    Ok(())
}
