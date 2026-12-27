import test from "node:test";
import assert from "node:assert/strict";
import { buildContainer, cardName } from "../src/container.js";
import { connect } from "../src/discord.js";

const countdown = { label: "JEE Main", date: "2027-01-04T09:00:00+05:30", timeZone: "Asia/Kolkata" };
const now = new Date("2026-12-19T12:00:00Z");
const filename = cardName(countdown.label);
const image = `https://cdn.discordapp.com/attachments/1/2/${filename}?ex=abc`;

test("Discord renders the refresh time in each viewer's timezone", () => {
  const at = new Date("2026-12-19T12:00:00.999Z");
  const expected = `-# <t:${now.getTime() / 1000}:t>  |  [prothesmia.xyz](https://prothesmia.xyz)`;
  for (const timeZone of ["Asia/Kolkata", "America/New_York"]) {
    assert.equal(buildContainer({ ...countdown, timeZone }, at).components[1].content, expected);
  }
});

test("the footer reuses a single application emoji across refreshes", async t => {
  const client = connect("test");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_, { method, body }) => {
    calls.push(method);
    if (method === "GET") return Response.json({ items: [] });
    assert.match(JSON.parse(body).image, /^data:image\/png;base64,/);
    return Response.json({ id: "123" });
  });
  const [first, second] = await Promise.all([client.footerEmoji(), client.footerEmoji()]);
  assert.equal(first, second);
  assert.deepEqual(calls, ["GET", "POST"]);
  const footer = buildContainer(countdown, now, first).components.at(-1);
  assert.match(footer.content, /^-# <:prothesmia:123> <t:\d+:t>  \|  \[prothesmia.xyz\]/);
});

test("countdowns migrate in place, refresh and remove only the bot's own gallery", async (t) => {
  const client = connect("test");
  const container = buildContainer(countdown, now);
  const input = { channelId: "1", filename, container, png: new Uint8Array([1]) };
  const legacy = { id: "10", author: { id: "bot" }, embeds: [{ image: { url: image } }] };
  const recent = [{ ...legacy, author: { id: "someone-else" } }];
  const writes = [];
  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    if (method === "GET") return Response.json(url.endsWith("@me") ? { id: "bot" } : recent);
    writes.push({ method, url, payload: body && JSON.parse(body.get("payload_json")) });
    return Response.json({ id: "10" });
  });

  await client.publish(input);
  const create = writes[0];
  assert.equal(create.method, "POST");
  assert.equal(create.payload.flags, 32768 | 4096);
  assert.equal(create.payload.components[0].type, 17);
  const [gallery, footer] = create.payload.components[0].components;
  assert.equal(gallery.items[0].media.url, `attachment://${filename}`);
  assert.deepEqual(create.payload.attachments, [{ id: 0, filename }]);

  recent.push(legacy);
  await client.publish(input);
  assert.equal(writes[1].method, "PATCH");
  assert.equal(writes[1].payload.content, null);
  assert.deepEqual(writes[1].payload.embeds, []);

  const thumbnail = "https://example.org/a.png";
  const withThumb = buildContainer({ ...countdown, thumbnail }, now);
  assert.deepEqual(withThumb.components[1].components, [footer]);
  assert.equal(withThumb.components[1].accessory.media.url, thumbnail);
  withThumb.components[0].items[0].media.url = image;
  recent[1] = { id: "10", author: { id: "bot" }, flags: 32768, components: [withThumb] };
  await client.publish(input);
  assert.equal(writes[2].method, "PATCH");
  assert.equal(writes[2].payload.embeds, undefined);
  assert.equal(await client.remove(input), true);
  assert.equal(writes[3].method, "DELETE");
  for (const write of writes.slice(1)) assert.ok(write.url.endsWith("/channels/1/messages/10"));
});

test("repost posts the new card before deleting the previous one and keeps old card on failure", async (t) => {
  const client = connect("test");
  const container = buildContainer(countdown, now);
  const input = { channelId: "1", filename, container, png: new Uint8Array([1]), repost: true };
  const filled = buildContainer(countdown, now);
  filled.components[0].items[0].media.url = image;
  const recent = [{ id: "10", author: { id: "bot" }, flags: 32768, components: [filled] }];
  const writes = [];
  let failPost = false;

  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    if (method === "GET") return Response.json(url.endsWith("@me") ? { id: "bot" } : recent);
    if (method === "POST" && failPost) return new Response("boom", { status: 500 });
    writes.push({ method, url, payload: body && JSON.parse(body.get("payload_json")) });
    return method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ id: "20" });
  });

  const result = await client.publish(input);
  assert.deepEqual(result, { action: "reposted", id: "20" });
  assert.deepEqual(writes.map((w) => w.method), ["POST", "DELETE"]);
  assert.equal(writes[0].payload.flags, 32768 | 4096);
  assert.ok(writes[1].url.endsWith("/channels/1/messages/10"));

  writes.length = 0;
  failPost = true;
  await assert.rejects(() => client.publish(input), /500 boom/);
  assert.deepEqual(writes, []);
});
