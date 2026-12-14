import type { DurableObjectStateLike } from "../src/runtime";

// Stand-in for the workerd module `cloudflare:workers` in Node tests (see
// vitest.config.ts). The real class wires RPC; here it only keeps ctx and env.
export class DurableObject<Env = unknown> {
  protected readonly ctx: DurableObjectStateLike;
  protected readonly env: Env;
  constructor(ctx: DurableObjectStateLike, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
