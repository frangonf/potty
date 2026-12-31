# Potty Platform 1.0 private candidate

This package targets Linux x64. Keep the directory together. Check the
archive hash before extraction, then run the following in the extracted folder.

```sh
sha256sum -c SHA256SUMS
bin/potty --help
```

Add the absolute path of this directory's bin folder to PATH or symlink
bin/potty to a directory on PATH. The launcher finds its bundled Node runtime.
The native window uses system GTK 3 and WebKitGTK 4.1. The CLI and web client
can run without those libraries. OpenSSH is optional.

Start in a disposable project directory. For a foreground-only trial run
**potty serve --clean** and keep it open. Use the same project in another
terminal for **potty new --name demo**, **potty attach demo**, **potty desktop**
or **potty web**. Ctrl+] detaches in the CLI. Keep the private browser link
secret. Use **potty stop --yes** to end all jobs after saving your work.

A new standalone shell, desktop or background job normally starts a persistent
manager when none exists. The default profile can read your real shell startup
files. Clean mode skips them. Both have your account permissions. Project
state lives in $XDG_STATE_HOME/potty or ~/.local/state/potty. Explicit recordings
can include sensitive terminal output. Use an isolated test machine for
persistence and crash tests. No recovery of running processes after reboot.

For a local review, use **potty review --help**. To pair a trusted local
frontend with one review service, see **potty connect --help**. The optional
`--ws-path /api/live` requests a writable WebSocket on that single path.
Check the service, frontend origin, path and expiry in the trusted review
page before approving. Keep pairing codes and the separate local frontend
key out of application code and logs. Ctrl+C ends the grant. Keep
`lib/node_modules/ws/LICENSE` with the CLI.

Potty is MIT licensed, see LICENSE. The bundled Node runtime and modules keep
their own licenses in lib/runtime and lib/node_modules. Keep those files with
any copy you share.
