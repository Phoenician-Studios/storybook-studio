// The runtime module the Durable Object class comes from (workerd). Declared
// here with the members the room uses; see runtime.ts.
declare module "cloudflare:workers" {
  export class DurableObject<Env = unknown> {
    protected readonly ctx: import("./runtime").DurableObjectStateLike;
    protected readonly env: Env;
    constructor(ctx: import("./runtime").DurableObjectStateLike, env: Env);
  }
}
