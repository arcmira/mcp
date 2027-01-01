# Deterministic Worker tests

Install dependencies with `pnpm install --frozen-lockfile`. Use Node 22 and Bun 1.5.0, as in CI.

- `pnpm test` runs the Node suite, including 200 generated examples for each property in `tests/properties.test.ts`.
- `pnpm test:tear` runs the five systems with random scheduling and a fixed seed. Each system runs 100 trials twice. Coverage thresholds require all named cases to run.
- To replay a failure, prefix Tear's printed command with `pnpm exec` and append `--twice`. For example, this replays the invalid JSON-RPC version check.

```sh
pnpm exec tear test tests/tear/protocol.system.ts --test protocol --replay tpbt1_VFBCVAEDOXzfkTRZYa0CAAEDAAAAAAAAAQAAAADd9s0- --twice
```

The Cloudflare adapter loads the Worker entry directly. The only outbound link is to a simulated API. The Bun shim shares the Node hook's implementation of `WorkerEntrypoint`. The systems use a separate TypeScript project to keep the host's Node globals separate from the Worker's globals.

Each trial derives credentials from its seed. Resetting the entry module can leave imported modules such as `src/auth.ts` warm. Shrinking repeats a seed in the same process and can omit a credential lookup needed for a fresh replay. The suite uses `--no-shrink` to keep the original schedule.

The adapter returns status and the completed body. A streaming response has an empty body at the headers in this version. The fault tests exercise a cut after headers and a truncated JSON body separately. Node tests check response headers and exercise a fake Worker Loader. Streaming cancellation and the real sandbox still need runtime tests.

On Linux hosts that deny `unshare()`, run `TEAR_NO_NAMESPACES=1 pnpm test:tear` to skip namespace creation while retaining the deterministic runtime.
