# React preview example

Copy [Example.tsx](Example.tsx) into a React application with the two
matching private SDK packages installed. Supply a running environment,
a fresh display origin factory and optionally an owner signal. The
example handles status and reload. The parent decides when to stop the
environment. See the [installation and lifecycle guide](../../docs/react-preview.md)
for the isolated display site and CSS.

To test the component in a separate consumer from the repository root,
use the [development toolchain](../../docs/development.md#toolchain).

```sh
pnpm build:sdk
node testbench/react-preview.ts
```

The check uses the packed SDKs, the installed React peer dependencies and
a synthetic HTTP service. Only the local test server and isolated Chromium
profile are involved. No Linux image or GitHub account is needed.
