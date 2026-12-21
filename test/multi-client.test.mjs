import assert from "node:assert/strict";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import ts from "typescript";
import { Ratelimit } from "@upstash/ratelimit";

// Match the Vercel build's TS-to-JS resolution without making live requests.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.endsWith(".ts")) {
      return next(specifier.slice(0, -3) + ".ts", context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith(".ts")) return loaded;
    return { format: "module", source: ts.transpileModule(loaded.source.toString(), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
    }).outputText };
  },
});
const { default: oauth } = await import("../api/oauth.ts");
const { default: mcp } = await import("../api/mcp.ts");
const { OWNER, RESOURCE, hash, put, random } = await import("../lib/oauth.ts");
hooks.deregister();

const chatgpt = "https://chatgpt.com/connector_platform_oauth_redirect";
const claude = "https://claude.ai/api/mcp/auth_callback";
const register = (redirect, method = "none") => ({
  redirect_uris: [redirect], token_endpoint_auth_method: method,
  grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
});
function invoke(route, { method = "POST", body, query, headers } = {}) {
  const out = { statusCode: 200, headers: {}, body: undefined };
  const res = {
    setHeader(key, value) { out.headers[key.toLowerCase()] = value; },
    status(code) { out.statusCode = code; return this; },
    json(value) { out.body = value; return this; },
    end() { return this; },
  };
  return oauth({ method, query: { route, ...query }, body, headers: headers ?? {} }, res).then(() => out);
}

test("Claude and existing ChatGPT connections are independent and only the owner can authorize", async t => {
  const cache = new Map();
  let githubUser = OWNER;
  const env = {
    UPSTASH_REDIS_REST_URL: "https://redis.test",
    UPSTASH_REDIS_REST_TOKEN: "test-token",
    GITHUB_CLIENT_ID: "test-owner-client",
    GITHUB_CLIENT_SECRET: "test-owner-secret",
  };
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k,v] of Object.entries(oldEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const realFetch = globalThis.fetch;
  const quotas = new Set();
  mock.method(Ratelimit, "slidingWindow", limit => () => ({ limit: async (ctx, identifier) => {
    if (limit === 60) quotas.add(identifier);
    return { success: true, pending: Promise.resolve() };
  } }));
  mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.hostname === "127.0.0.1") return realFetch(input, init);
    if (url.href === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "mock-github" });
    if (url.href === "https://api.github.com/user") return Response.json({ id: Number(githubUser) });
    assert.equal(url.origin, "https://redis.test");
    const run = ([raw, key, value]) => {
    let result;
    switch (raw.toUpperCase()) {
      case "SET": cache.set(key, value); result = "OK"; break;
      case "GET": result = cache.get(key) ?? null; break;
      case "GETDEL": result = cache.get(key) ?? null; cache.delete(key); break;
      case "DEL": result = Number(cache.delete(key)); break;
      default: assert.fail("Unexpected Redis operation: " + raw);
    }
      return { result: typeof result === "string" && new Headers(init.headers).get("Upstash-Encoding") === "base64"
        ? Buffer.from(result).toString("base64") : result };
    };
    const command = JSON.parse(init.body);
    return Response.json(Array.isArray(command[0]) ? command.map(run) : run(command));
  });
  t.after(() => mock.restoreAll());

  const server = createServer(async (req, res) => {
    let chunks = "";
    for await (const chunk of req) chunks += chunk;
    req.body = JSON.parse(chunks);
    res.status = code => { res.statusCode = code; return res; };
    res.json = value => { res.setHeader("Content-Type","application/json"); res.end(JSON.stringify(value)); };
    await mcp(req, res);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  async function rpc(token, method, params) {
    const response = await fetch("http://127.0.0.1:" + server.address().port, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ jsonrpc:"2.0", id: 1, method, params }),
    });
    return {status: response.status, headers: response.headers, body: await response.json()};
  }

  const meta = await invoke("metadata", { method:"GET" });
  assert.deepEqual(meta.body.scopes_supported, ["garmin:read", "offline_access"]);
  const resource = await invoke("resource", { method:"GET" });
  assert.equal(resource.body.resource, RESOURCE);

  const legacy = random();
  await put("client", legacy, { redirect: chatgpt, method: "none" });
  await t.test("exact dynamic registration for both clients and no other callbacks", async () => {
    for (const uri of [chatgpt, claude]) {
      const r = await invoke("register", { body: register(uri) });
      assert.equal(r.statusCode, 201);
      assert.deepEqual(r.body.redirect_uris, [uri]);
    }
    for (const redirect of [claude + "/", claude + "?extra=1", claude.replace("claude.ai", "claude.ai.example.org")]) {
      assert.equal((await invoke("register", { body: register(redirect) })).statusCode, 400);
    }
    assert.equal((await invoke("register", { body: { ...register(claude), redirect_uris: [claude, chatgpt] } })).statusCode, 400);
  });

  const registered = (await invoke("register", { body: register(claude, "client_secret_post") })).body;
  assert.ok(registered.client_secret);
  const clients = [
    { client_id: legacy, redirect_uri: chatgpt, scope: "garmin:read" },
    { client_id: registered.client_id, client_secret: registered.client_secret, redirect_uri: claude, scope: "offline_access garmin:read" },
  ];
  async function authorize(client, overrides = {}) {
    const { client_id, redirect_uri, scope } = client;
    const verifier = random();
    const res = await invoke("authorize", { method: "GET", query: {
      response_type: "code", client_id, redirect_uri, scope, state: "client-state", resource: RESOURCE,
      code_challenge_method: "S256", code_challenge: hash(verifier), ...overrides,
    } });
    return { res, verifier };
  }
  async function complete({ res, verifier }) {
    assert.equal(res.statusCode, 302);
    const github = new URL(res.headers.location);
    assert.equal(github.origin, "https://github.com");
    const cb = await invoke("callback", { method:"GET", query: {
      state: github.searchParams.get("state"), code:"mock-code",
    }, headers:{ cookie:res.headers["set-cookie"].split(";")[0] } });
    assert.equal(cb.statusCode, 302);
    return { result: new URL(cb.headers.location), verifier };
  }
  await t.test("authorization binds callbacks and rejects extra scope and other GitHub users", async () => {
    assert.equal((await authorize(clients[1], { redirect_uri:chatgpt })).res.statusCode, 400);
    const offScope = await authorize(clients[1], { scope: "garmin:read admin" });
    assert.equal(new URL(offScope.res.headers.location).searchParams.get("error"), "invalid_scope");
    githubUser = "123";
    const { result } = await complete(await authorize(clients[1]));
    githubUser = OWNER;
    assert.equal(result.searchParams.get("error"), "access_denied");
    assert.equal(result.searchParams.has("code"), false);
  });

  let tokens;
  await t.test("both clients complete OAuth and call the same read-only MCP without Garmin credentials", async () => {
    tokens = [];
    for (const client of clients) {
      const { result, verifier } = await complete(await authorize(client));
      assert.equal(result.origin + result.pathname, client.redirect_uri);
      assert.equal(result.searchParams.get("state"), "client-state");
      const { scope, ...identity } = client;
      const body = { ...identity, grant_type:"authorization_code", code:result.searchParams.get("code"), code_verifier:verifier, resource:RESOURCE };
      assert.equal((await invoke("token", { body:{...body, code_verifier:random()} })).statusCode, 400);
      const exchanged = await invoke("token", {body});
      assert.equal(exchanged.statusCode, 200);
      tokens.push(exchanged.body);
      assert.equal((await invoke("token", {body})).statusCode, 400);
    }
    assert.equal(tokens[0].scope, "garmin:read");
    assert.equal(tokens[1].scope, "garmin:read offline_access");
    const listNames = [];
    for (const token of tokens) {
      const start = await rpc(token.access_token, "initialize", { protocolVersion:"2025-03-26", capabilities:{}, clientInfo:{name:"test",version:"0"} });
      assert.equal(start.status, 200);
      assert.equal(start.body.result.serverInfo.name, "running-coach-ai");
      const listed = await rpc(token.access_token, "tools/list", {});
      assert.equal(listed.status, 200);
      listNames.push(listed.body.result.tools.map(tool => tool.name));
      const estimate = await rpc(token.access_token, "tools/call", { name:"predict_race_times", arguments:{ distanceKm:10, timeSeconds:3500 } });
      assert.equal(estimate.status, 200);
      assert.equal(estimate.body.result.isError, undefined);
      assert.equal(JSON.parse(estimate.body.result.content[0].text).source, "Running Coach AI calculated estimate");
    }
    assert.deepEqual(listNames[0], listNames[1]);
    assert.equal(quotas.size, 2);
    assert.ok(listNames[0].includes("get_running_activities"));
    const noToken = await rpc(undefined, "tools/list", {});
    assert.equal(noToken.status, 401);
    assert.match(noToken.headers.get("www-authenticate"), /resource_metadata/);
  });
  await t.test("cross-client renewal is rejected and revoking Claude leaves ChatGPT working", async () => {
    const [a,b] = tokens;
    const auth = { client_id:registered.client_id, client_secret:registered.client_secret };
    assert.equal((await invoke("token", {body:{...auth, grant_type:"refresh_token", refresh_token:a.refresh_token}})).statusCode, 400);
    assert.equal((await invoke("token", {body:{client_id:legacy, grant_type:"refresh_token", refresh_token:a.refresh_token, scope:"garmin:read offline_access"}})).statusCode, 400);
    const refreshed = await invoke("token", {body:{...auth, grant_type:"refresh_token", refresh_token:b.refresh_token}});
    assert.equal(refreshed.statusCode, 200);
    assert.equal(refreshed.body.scope, b.scope);
    assert.equal((await invoke("revoke", {body:{...auth, token:refreshed.body.refresh_token}})).statusCode, 200);
    assert.equal((await rpc(b.access_token, "tools/list", {})).status, 401);
    assert.equal((await rpc(refreshed.body.access_token, "tools/list", {})).status, 401);
    assert.equal((await rpc(a.access_token, "tools/list", {})).status, 200);
  });
});
