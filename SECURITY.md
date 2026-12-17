# Security policy

Report vulnerabilities through
[GitHub private vulnerability reporting](https://github.com/frangonf/potty/security/advisories/new).
Do not open a public issue for a vulnerability.

Potty runs shells with your account permissions and can expose them to a
browser through a local gateway. Reports about origin or pairing checks,
network policy bypasses, guest escapes and leaked terminal output are
especially useful. Include the commit, platform and steps to reproduce.
Remove tokens, setup keys, private paths and terminal contents first.

This is a pre-release project maintained by one person. Only the latest
`main` receives fixes. See [testing safety](docs/testing-safety.md) before
running it against anything you care about.
