import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchFromPublicHost, PublicFetchError } from "./publicFetch";

vi.unmock("undici");

describe("fetchFromPublicHost", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];
  afterEach(() => servers.splice(0).forEach((server) => server.close()));

  async function localServer() {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? "");
      response.end("internal");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { port: (server.address() as AddressInfo).port, requests };
  }

  it("connects only to the address that passed the public check", async () => {
    const { port, requests } = await localServer();
    // `localhost` reaches the local server through the system resolver, so an
    // unpinned connection would get through; the mocked resolver plays a
    // rebinding DNS server that answers the check publicly and then privately.
    vi.mocked(lookup)
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }] as never)
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as never);

    await expect(
      fetchFromPublicHost(new URL(`http://localhost:${port}/secret`), {
        validateUrl: (url) => new URL(url),
        maxRedirects: 0,
        signal: AbortSignal.timeout(5_000),
      }),
    ).rejects.toEqual(new PublicFetchError("unreachable", "localhost"));
    expect(requests).toEqual([]);
  });
});
