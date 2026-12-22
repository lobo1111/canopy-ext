/** Resolved MCP HTTP endpoint for the Canopy daemon. */
export type DaemonEndpointResult =
  | {
      ok: true;
      mcpUrl: string;
      /** True when `canopy.daemonUrl` is empty and the local port default is used. */
      local: boolean;
      /** Display host, including a non-default port (`vm.example:7755`). */
      host: string;
      port?: number;
    }
  | {
      ok: false;
      error: string;
    };

export interface DaemonEndpointSettings {
  daemonUrl?: string;
  daemonPort?: number;
}

const DEFAULT_PORT = 7755;
const LOCAL_HOST = "127.0.0.1";

/**
 * Resolve the MCP URL from `canopy.daemonUrl` and `canopy.daemonPort`.
 * Empty URL keeps `http://127.0.0.1:<port>/mcp`. A non-empty URL is the
 * origin; `daemonPort` is ignored. Invalid values never fall back to loopback.
 */
export function resolveDaemonEndpoint(settings: DaemonEndpointSettings): DaemonEndpointResult {
  const rawUrl = (settings.daemonUrl ?? "").trim();
  if (!rawUrl) {
    const port = settings.daemonPort ?? DEFAULT_PORT;
    return {
      ok: true,
      mcpUrl: `http://${LOCAL_HOST}:${port}/mcp`,
      local: true,
      host: LOCAL_HOST,
      port,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return invalid("not a valid URL");
  }

  const host = parsed.hostname;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return invalid("only http and https are allowed", host || undefined);
  }
  if (!host) {
    return invalid("missing host");
  }
  if (parsed.username || parsed.password) {
    return invalid("URL credentials are not allowed", host);
  }
  if (parsed.search) {
    return invalid("query strings are not allowed", host);
  }
  if (parsed.hash) {
    return invalid("URL fragments are not allowed", host);
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "/mcp") {
    return invalid("path must be empty, /, or /mcp", host);
  }

  const port = parsed.port ? Number(parsed.port) : undefined;
  return {
    ok: true,
    mcpUrl: `${parsed.origin}/mcp`,
    local: false,
    host: parsed.host,
    port,
  };
}

function invalid(reason: string, host?: string): DaemonEndpointResult {
  const where = host ? ` for host ${host}` : "";
  return {
    ok: false,
    error: `Invalid canopy.daemonUrl${where}: ${reason}`,
  };
}
