import { describe, expect, it } from "vitest";
import { resolveDaemonEndpoint } from "../../src/services/daemonEndpoint";
import { CanopyClient } from "../../src/services/canopyClient";

describe("resolveDaemonEndpoint", () => {
  it("uses the local loopback URL when daemonUrl is empty", () => {
    expect(resolveDaemonEndpoint({ daemonUrl: "", daemonPort: 7755 })).toEqual({
      ok: true,
      mcpUrl: "http://127.0.0.1:7755/mcp",
      local: true,
      host: "127.0.0.1",
      port: 7755,
    });
  });

  it("uses a custom local port when daemonUrl is empty", () => {
    expect(resolveDaemonEndpoint({ daemonUrl: "  ", daemonPort: 9000 })).toMatchObject({
      ok: true,
      mcpUrl: "http://127.0.0.1:9000/mcp",
      local: true,
      port: 9000,
    });
  });

  it("defaults the local port to 7755 when the port is missing", () => {
    expect(resolveDaemonEndpoint({ daemonUrl: "" })).toMatchObject({
      ok: true,
      mcpUrl: "http://127.0.0.1:7755/mcp",
    });
  });

  it("resolves an origin to origin plus /mcp", () => {
    expect(resolveDaemonEndpoint({ daemonUrl: "http://vm.example:7755", daemonPort: 1 })).toEqual({
      ok: true,
      mcpUrl: "http://vm.example:7755/mcp",
      local: false,
      host: "vm.example:7755",
      port: 7755,
    });
  });

  it("accepts a URL whose path is already /mcp", () => {
    expect(resolveDaemonEndpoint({ daemonUrl: "https://canopy.example/mcp" })).toMatchObject({
      ok: true,
      mcpUrl: "https://canopy.example/mcp",
      local: false,
      host: "canopy.example",
    });
  });

  it("accepts an origin with a trailing slash", () => {
    expect(resolveDaemonEndpoint({ daemonUrl: "http://127.0.0.1:7755/" })).toMatchObject({
      ok: true,
      mcpUrl: "http://127.0.0.1:7755/mcp",
      local: false,
    });
  });

  it.each([
    ["ftp://vm.example:7755", /canopy\.daemonUrl.*ftp|scheme|http/i],
    ["http://user:pass@vm.example:7755", /canopy\.daemonUrl.*vm\.example.*credentials/i],
    ["http://vm.example:7755/other", /canopy\.daemonUrl.*vm\.example.*path/i],
    ["not a url", /canopy\.daemonUrl.*not a valid URL/i],
  ])("rejects %s without falling back to loopback", (daemonUrl, pattern) => {
    const result = resolveDaemonEndpoint({ daemonUrl, daemonPort: 7755 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(pattern);
    expect(result.error).not.toMatch(/token/i);
    expect(result.error).not.toContain("user:pass");
    expect(result).not.toHaveProperty("mcpUrl");
  });

  it("ignores daemonPort when daemonUrl is set", () => {
    expect(
      resolveDaemonEndpoint({ daemonUrl: "http://vm.example:7755", daemonPort: 9000 }),
    ).toMatchObject({
      ok: true,
      mcpUrl: "http://vm.example:7755/mcp",
      port: 7755,
    });
  });
});

describe("CanopyClient endpoint", () => {
  it("keeps numeric-port construction on the local default URL", () => {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], 7755);
    expect(client.endpoint).toBe(
      resolveDaemonEndpoint({ daemonUrl: "", daemonPort: 7755 }).ok
        ? "http://127.0.0.1:7755/mcp"
        : "",
    );
    expect(client.endpoint).toBe("http://127.0.0.1:7755/mcp");
  });

  it("uses the helper result for constructed host settings", () => {
    const settings = { daemonUrl: "http://vm.example:7755", daemonPort: 9000 };
    const resolved = resolveDaemonEndpoint(settings);
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], settings);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(client.endpoint).toBe(resolved.mcpUrl);
  });

  it("reports an invalid daemonUrl as disconnected without fetching loopback", async () => {
    const client = new CanopyClient({} as ConstructorParameters<typeof CanopyClient>[0], {
      daemonUrl: "ftp://vm.example:7755",
      daemonPort: 7755,
    });
    const status = await client.status();
    expect(status.connected).toBe(false);
    expect(status.error).toMatch(/canopy\.daemonUrl/);
    expect(status.error).toMatch(/vm\.example/);
    expect(status.error).not.toMatch(/token/i);
  });
});
