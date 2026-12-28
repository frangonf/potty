//! One ephemeral endpoint per browser guest, one QUIC connection per TCP
//! flow. Only a public ID leaves this module. No discovery or public defaults.
#![cfg(target_arch = "wasm32")]

use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl,
    endpoint::{Connection, IncomingAddr, RecvStream, SendStream, presets},
};
use n0_future::time::{Duration, timeout};
use std::cell::OnceCell;
use tokio::sync::Mutex;
use wasm_bindgen::prelude::*;

const DEADLINE: Duration = Duration::from_secs(10);

#[wasm_bindgen]
pub struct Peer {
    endpoint: Endpoint,
    relay: RelayUrl,
    alpn: Vec<u8>,
    publish: bool,
    paired: OnceCell<EndpointId>,
}

#[wasm_bindgen]
pub async fn start(relay: &str, port: u16, publish: bool) -> Result<Peer, JsError> {
    let relay: RelayUrl = relay.parse()?;
    // The local policy selects the port on both ends. No destination is read
    // from an incoming stream. A different port fails protocol negotiation.
    let alpn = format!("potty/tcp/1/{port}").into_bytes();
    let endpoint = Endpoint::builder(presets::Minimal)
        .relay_mode(RelayMode::custom([relay.clone()]))
        .bind()
        .await?;
    if timeout(DEADLINE, endpoint.online()).await.is_err() {
        endpoint.close().await;
        return Err(JsError::new("Iroh relay unavailable"));
    }
    Ok(Peer {
        endpoint,
        relay,
        alpn,
        publish,
        paired: OnceCell::new(),
    })
}

#[wasm_bindgen]
impl Peer {
    pub fn id(&self) -> String {
        self.endpoint.id().to_string()
    }

    pub fn pair(&self, id: &str) -> Result<(), JsError> {
        let peer: EndpointId = id.parse()?;
        if peer == self.endpoint.id() {
            return Err(JsError::new("Choose a different endpoint"));
        }
        self.paired
            .set(peer)
            .map_err(|_| JsError::new("Already paired"))?;
        if self.publish {
            self.endpoint.set_alpns(vec![self.alpn.clone()]);
        }
        Ok(())
    }

    pub async fn dial(&self) -> Result<Socket, JsError> {
        let id = self
            .paired
            .get()
            .ok_or_else(|| JsError::new("Not paired"))?;
        if self.publish {
            return Err(JsError::new("Dial disabled"));
        }
        let addr = EndpointAddr::new(*id).with_relay_url(self.relay.clone());
        timeout(DEADLINE, async {
            let conn = self.endpoint.connect(addr, &self.alpn).await?;
            // Wait for the publisher to connect to guest loopback before acknowledging TCP.
            let (send, mut recv) = conn.accept_bi().await?;
            let mut ok = [0];
            recv.read_exact(&mut ok).await?;
            if ok != [1] {
                return Err(JsError::new("Iroh stream refused"));
            }
            Ok(Socket::new(conn, send, recv))
        })
        .await?
    }

    pub async fn accept(&self) -> Result<Socket, JsError> {
        while let Some(incoming) = self.endpoint.accept().await {
            // Discard unrelated relay traffic before doing a handshake.
            if !self.publish
                || !matches!(incoming.remote_addr(),
                IncomingAddr::Relay { endpoint_id, .. } if Some(&endpoint_id) == self.paired.get())
            {
                incoming.refuse();
                continue;
            }
            let accepted = timeout(DEADLINE, async {
                let conn = incoming.await?;
                // Only trust the authenticated remote ID for authorization.
                if Some(&conn.remote_id()) != self.paired.get() || conn.alpn() != self.alpn {
                    conn.close(1u32.into(), b"denied");
                    return Err(JsError::new("Iroh peer denied"));
                }
                let (send, recv) = conn.open_bi().await?;
                Ok(Socket::new(conn, send, recv))
            })
            .await;
            // A failed connection must not take down the listener.
            if let Ok(Ok(socket)) = accepted {
                return Ok(socket);
            }
        }
        Err(JsError::new("Iroh listener closed"))
    }

    pub async fn close(&self) {
        self.endpoint.close().await;
    }
}

#[wasm_bindgen]
pub struct Socket {
    conn: Connection,
    send: Mutex<SendStream>,
    recv: Mutex<RecvStream>,
}

impl Socket {
    fn new(conn: Connection, send: SendStream, recv: RecvStream) -> Self {
        Self {
            conn,
            send: Mutex::new(send),
            recv: Mutex::new(recv),
        }
    }
}

#[wasm_bindgen]
impl Socket {
    // Called by publishGuest only after the guest's loopback service accepts.
    pub async fn connected(&self) -> Result<(), JsError> {
        self.send.lock().await.write_all(&[1]).await?;
        Ok(())
    }

    pub async fn read(&self) -> Result<JsValue, JsError> {
        Ok(match self.recv.lock().await.read_chunk(65536).await? {
            Some(bytes) => bytes.to_vec().into(),
            None => JsValue::NULL,
        })
    }

    pub async fn write(&self, bytes: Vec<u8>) -> Result<(), JsError> {
        self.send.lock().await.write_all(&bytes).await?;
        Ok(())
    }

    pub async fn end(&self) -> Result<(), JsError> {
        let mut send = self.send.lock().await;
        send.finish()?;
        // Closing the connection before the peer has every byte truncates the
        // tail. A slow link can take any time. QUIC reports a lost peer here.
        if send.stopped().await?.is_some() {
            return Err(JsError::new("Iroh stream stopped"));
        }
        Ok(())
    }

    pub fn close(&self) {
        self.conn.close(0u32.into(), b"");
    }
}
