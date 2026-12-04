import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

function startServer(port) {
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const ready = new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 15000);
    const onData = (chunk) => {
      output += chunk.toString();
      if (output.includes("Vekai is ready")) {
        clearTimeout(timer);
        resolveReady();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}:\n${output}`));
    });
  });
  return { child, ready };
}

test("root assets are served with their file types", async () => {
  const port = 4191;
  const { child, ready } = startServer(port);
  try {
    await ready;
    const cases = [
      ["/styles.css", /^text\/css/, ":root"],
      ["/logo.png", /^image\/png/, null],
      ["/favicon.svg", /^image\/svg\+xml/, "<svg"],
      ["/manifest.webmanifest", /^application\/manifest\+json/, "name"],
      ["/service-worker.js", /^application\/javascript/, "CACHE_NAME"],
    ];
    for (const [path, type, snippet] of cases) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      assert.equal(response.status, 200, path);
      assert.match(response.headers.get("content-type") || "", type, path);
      if (path === "/service-worker.js") assert.equal(response.headers.get("cache-control"), "no-cache");
      if (snippet) assert.match(await response.text(), new RegExp(snippet), path);
      else {
        const bytes = new Uint8Array(await response.arrayBuffer());
        assert.equal(bytes[0], 0x89, path);
        assert.equal(bytes[1], 0x50, path);
      }
    }
  } finally {
    child.kill("SIGTERM");
  }
});
