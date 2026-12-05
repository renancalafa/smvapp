// Run with node from the repository root. Uses Chrome and a loopback-only fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import tailwind from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const temp = await mkdtemp(join(tmpdir(), "smv-admin-controls-"));
const fixture = await build({
  stdin: {
    loader: "tsx",
    resolveDir: process.cwd(),
    contents: `
      import { createRoot } from "react-dom/client";
      import { BrTimeField } from "./src/components/br-datetime-fields";
      import { ConfirmOnBehalfForm } from "./src/app/(app)/admin/sessions/[sessionId]/confirm-on-behalf-form";
      const candidates = [
        { value: "z", label: "Zélia", modality: "DAILY" },
        { value: "b", label: "Bruno", modality: "MONTHLY" },
        { value: "c", label: "Carlos de Albuquerque Pereira Vasconcelos", modality: "DAILY" },
        { value: "a", label: "Álvaro", modality: "MONTHLY" },
      ];
      createRoot(document.getElementById("root")).render(
        <main className="mx-auto flex max-w-xl flex-col gap-4 p-4">
          <BrTimeField label="Horário" name="startTime" defaultValue="21:00" required />
          <ConfirmOnBehalfForm sessionId="fixture" candidates={candidates} />
        </main>,
      );
    `,
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  plugins: [{
    name: "local-fixture",
    setup(plugin) {
      plugin.onResolve({ filter: /^@\/server\/modules\/sessions\/actions$/ }, () => ({
        path: "confirm-action", namespace: "fixture",
      }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: "export const adminConfirmOnBehalfAction = async () => undefined;",
      }));
    },
  }],
});
const cssPath = "src/app/globals.css";
const { css } = await postcss([tailwind()]).process(await readFile(cssPath, "utf8"), { from: cssPath });
const html = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script defer src="/fixture.js"></script></html>';
const server = createServer((req, res) => {
  if (req.url === "/fixture.js") {
    res.writeHead(200, { "Content-Type": "application/javascript" }).end(fixture.outputFiles[0].text);
  } else if (req.url === "/style.css") {
    res.writeHead(200, { "Content-Type": "text/css" }).end(css);
  } else {
    res.writeHead(200, { "Content-Type": "text/html" }).end(html);
  }
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const chrome = spawn(process.env.SMV_TEST_CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe", [
  "--headless", "--no-first-run", "--disable-background-networking",
  "--remote-debugging-port=0", `--user-data-dir=${join(temp, "profile")}`, "about:blank",
], { stdio: "ignore", windowsHide: true });
let spawnError;
chrome.on("error", (error) => { spawnError = error; });
let socket;

async function until(read, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (spawnError) throw spawnError;
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

try {
  const portFile = await until(() => readFile(join(temp, "profile", "DevToolsActivePort"), "utf8").catch(() => ""), "Chrome");
  const [port] = portFile.split(/\r?\n/);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map();
  let messageId = 0;
  socket.addEventListener("message", ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const handler = pending.get(id);
    if (!handler) return;
    pending.delete(id);
    if (error) handler.reject(new Error(error.message));
    else handler.resolve(result);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++messageId, { resolve, reject });
    socket.send(JSON.stringify({ id: messageId, method, params }));
  });
  const evaluate = async (expression) => {
    const response = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw new Error(response.result.description);
    return response.result.value;
  };
  const key = async (key, code, keyCode, params = {}) => {
    const event = { key, code, windowsVirtualKeyCode: keyCode, ...params };
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...event });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  };
  const click = async (expression, towardRight = false) => {
    const [x, y] = await evaluate(`(() => {
      const el = (${expression});
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      return [${towardRight ? "r.right - 12" : "r.left + r.width / 2"}, r.top + r.height / 2];
    })()`);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  await cdp("Browser.grantPermissions", {
    origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
  });
  const time = 'document.querySelector("[name=startTime]")';
  const search = 'document.querySelector("[name=playerSearch]")';
  const selectAll = () => key("a", "KeyA", 65, { modifiers: 2, commands: ["selectAll"] });
  const paste = async (text) => {
    await evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
    await key("v", "KeyV", 86, { modifiers: 2, commands: ["paste"] });
  };
  const value = () => evaluate(`${time}.value`);

  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await cdp("Page.navigate", { url: `${origin}/?width=${width}` });
    await until(() => evaluate(`location.search === "?width=${width}" && Boolean(${time})`).catch(() => false), "fixture");
    await click(time);
    await selectAll();
    await key("Backspace", "Backspace", 8);
    assert.equal(await value(), "");
    for (const digit of "19308") await key(digit, `Digit${digit}`, Number(digit) + 48, { text: digit });
    assert.equal(await value(), "1930");
    assert.equal(await evaluate(`${time}.selectionStart`), 4);
    await key("Tab", "Tab", 9);
    assert.equal(await value(), "19:30");
    await click(time);
    await selectAll();
    await paste("18:45");
    await until(async () => await value() === "18:45", "formatted clipboard paste");
    await evaluate(`${time}.setSelectionRange(3, 3)`);
    await key("9", "Digit9", 57, { text: "9" });
    assert.equal(await value(), "18:45");
    assert.equal(await evaluate(`${time}.selectionStart`), 3);
    await key("Delete", "Delete", 46);
    await key("3", "Digit3", 51, { text: "3" });
    assert.equal(await value(), "18:35");
    assert.equal(await evaluate(`${time}.selectionStart`), 4);
    await evaluate(`${time}.setSelectionRange(3, 5)`);
    await key("4", "Digit4", 52, { text: "4" });
    assert.equal(await value(), "18:4");
    assert.equal(await evaluate(`${time}.selectionStart`), 4);
    await paste("567");
    assert.equal(await value(), "18:4");
    assert.equal(await evaluate(`${time}.selectionStart`), 4);
    await selectAll();
    await paste("2460");
    await until(async () => await value() === "2460", "unformatted clipboard paste");
    await key("Tab", "Tab", 9);
    assert.equal(await evaluate(`${time}.validity.valid`), false);
    await click(time);
    await selectAll();
    await paste("1930");
    await until(async () => await value() === "1930", "valid compact clipboard paste");
    await key("Tab", "Tab", 9);
    assert.equal(await value(), "19:30");

    const groups = () => evaluate(`[...document.querySelectorAll("fieldset section")].map(s =>
      [s.querySelector("h3").textContent, ...[...s.querySelectorAll("label")].map(l => l.textContent)])`);
    assert.deepEqual(await groups(), [
      ["Mensalistas (2)", "Álvaro", "Bruno"],
      ["Diaristas (2)", "Carlos de Albuquerque Pereira Vasconcelos", "Zélia"],
    ]);
    assert.equal(await evaluate(`document.documentElement.scrollWidth === innerWidth &&
      [...document.querySelectorAll('input[type=checkbox]')].every(input => {
        const r = input.getBoundingClientRect(), row = input.closest('label').getBoundingClientRect();
        return r.width >= 16 && r.left >= row.left + 10 && r.right <= row.right && row.right <= innerWidth;
      })`), true);
    await click('document.querySelectorAll("fieldset section label")[0]', true);
    await click('document.querySelectorAll("fieldset section label")[3]', true);
    assert.equal(await evaluate('document.querySelector("[role=status]").textContent'), "2 selecionado(s)");
    assert.deepEqual(await evaluate('[...document.querySelectorAll("input[name=memberId]")].map(i => i.value)'), ["a", "z"]);
    const screenshot = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    await writeFile(join(temp, `admin-controls-${width}.png`), Buffer.from(screenshot.data, "base64"));
    await click(search);
    await cdp("Input.insertText", { text: "al" });
    assert.deepEqual(await groups(), [
      ["Mensalistas (1)", "Álvaro"],
      ["Diaristas (1)", "Carlos de Albuquerque Pereira Vasconcelos"],
    ]);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("ul[aria-label] button span:first-child")].map(e => e.textContent)'), ["Álvaro", "Zélia"]);
    await click('document.querySelector("ul[aria-label] li:last-child button")');
    await evaluate('document.querySelector("fieldset input[type=checkbox]").focus()');
    await key(" ", "Space", 32, { text: " " });
    assert.equal(await evaluate('document.querySelector("[role=status]").textContent'), "0 selecionado(s)");
    assert.equal(await evaluate('document.querySelector("button[type=submit]").disabled'), true);
    console.log(`PASS ${width}×${height}: keyboard, caret, clipboard, group ordering, checkbox bounds, row clicks, search and selection`);
  }
  console.log(`Screenshots: ${temp}`);
} finally {
  socket?.close();
  chrome.kill();
  server.close();
}
