import {afterAll, beforeAll, expect, it, vi} from "vitest";
import http from "node:http";
import type {AddressInfo} from "node:net";

// The first answer (checked before sending) is public, the one at connect time local: DNS rebinding.
vi.mock("node:dns/promises", async original => ({...await original<typeof import("node:dns/promises")>(), lookup: async () => [{address: "93.184.215.14", family: 4}]}));
vi.mock("node:dns", async original => {
    const dns = await original<typeof import("node:dns")>();
    const lookup = (_host: string, _options: unknown, callback: (err: null, addresses: {address: string; family: number}[]) => void) => callback(null, [{address: "127.0.0.1", family: 4}]);
    return {...dns, default: {...dns, lookup}, lookup};
});

const {GenericWebhookHandler} = await import("@server/libs/notifications");

let server: http.Server;
let port: number;
let requests = 0;

beforeAll(async () => {
    server = http.createServer((_req, res) => {
        requests++;
        res.writeHead(204).end();
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

it("connects only to the address it checked, so a rebinding name can't reach the local network", async () => {
    const error = await new GenericWebhookHandler(`http://hook.example:${port}/ok`, {publicOnly: true}).send({title: "t", message: "m"}).catch(e => e);
    expect(error.message).toBe("Webhook: hook.example is not a public address, and personal channels can't reach the local network");
    expect(requests).toBe(0);
});
