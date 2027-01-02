# Deterministic Worker tests

Install dependencies with `pnpm install --frozen-lockfile`. Use Node 22 and Bun 1.5.0, as in CI.

- `pnpm test` runs the Node suite, including 200 generated examples for each property in `tests/properties.test.ts`.
- `pnpm test:tear` runs the six systems with random scheduling and a fixed seed. Each system runs 100 trials twice with shrinking enabled. Coverage thresholds require all named cases to run. Seven pinned traces replay twice, then two isolated copies must fail on the expected assertions. The outbound system passes concurrent requests through ApiOutbound and checks route restrictions, credential and receipt isolation, and the 16 KiB UTF-8 boundary.
- To replay a failure, prefix Tear's printed command with `pnpm exec` and append `--twice`. For example, this replays the invalid JSON-RPC version check.

```sh
pnpm exec tear test tests/tear/protocol.system.ts --test protocol --replay tpbt1_VFBCVAEDpO-fffnS0qcCAAQKAAAAAAAAAQAAAABpP_rf --twice
```

The Cloudflare adapter loads the Worker entry directly. The only outbound link is to a simulated API. The Bun shim shares the Node hook's implementation of `WorkerEntrypoint` and exports `resetCredentialCache()` from `src/auth.ts`. Calling `resetCredentialCache()` in the `cloudflare()` `env` hook clears the module-level credential caches at the start of every trial and shrink attempt, so repeated seeds start cold and shrunk replay tokens reproduce cleanly in a fresh process. The systems use a separate TypeScript project to keep the host's Node globals separate from the Worker's globals.

The adapter returns status and the completed body. A streaming response has an empty body at the headers in this version. The fault tests exercise a cut after headers and a truncated JSON body separately. Node tests check response headers and exercise a fake Worker Loader. Streaming cancellation and the real sandbox still need runtime tests.

On Linux hosts that deny `unshare()`, run `TEAR_NO_NAMESPACES=1 pnpm test:tear` to skip namespace creation while retaining the deterministic runtime.
