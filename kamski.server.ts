import { defineServer, type ServerContext } from "@kamski-js/frontend";

export interface AppCtx {
  site: string | undefined;
}

export function createCtx(_env: unknown, server?: ServerContext): AppCtx {
  return { site: server?.site };
}

export default defineServer<AppCtx>({ createCtx });
