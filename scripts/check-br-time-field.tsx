import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function main() {
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { BrTimeField } = await import("../src/components/br-datetime-fields");
  const { parseMinuteOfDay } = await import("../src/server/modules/sessions/extraordinary-input");
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement("form", null,
    createElement(BrTimeField, { name: "startTime", label: "Início", defaultValue: "21:00", required: true }),
    createElement("button", { type: "button" }, "Next"),
  )));
  const input = document.querySelector("input")!;
  const next = document.querySelector("button")!;
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  function edit(start: number, end: number, text: string, inputType: string) {
    input.setSelectionRange(start, end);
    act(() => {
      setValue.call(input, input.value.slice(0, start) + text + input.value.slice(end));
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data: text }));
    });
  }
  function key(key: string, ctrlKey = false) {
    assert.equal(input.dispatchEvent(new KeyboardEvent("keydown", {
      key, ctrlKey, bubbles: true, cancelable: true,
    })), true, `${key} must not be intercepted`);
  }
  try {
    act(() => input.focus());
    key("a", true);
    key("Backspace");
    edit(0, 5, "", "deleteContentBackward");
    assert.equal(input.value, "");
    edit(0, 0, "1930", "insertFromPaste");
    assert.equal(input.value, "1930");
    assert.equal(parseMinuteOfDay(input.value), 19 * 60 + 30);
    act(() => next.focus());
    assert.equal(input.value, "19:30");

    act(() => input.focus());
    key("Delete");
    edit(2, 3, "", "deleteContentForward");
    assert.equal(input.value, "1930");
    edit(2, 4, "45", "insertText");
    act(() => next.focus());
    assert.equal(input.value, "19:45");

    act(() => input.focus());
    edit(0, 5, "2460", "insertFromPaste");
    assert.equal(input.getAttribute("aria-invalid"), "false");
    act(() => next.focus());
    assert.equal(input.getAttribute("aria-invalid"), "true");
    assert.equal(parseMinuteOfDay(input.value), null);
    console.log("PASS: native editing keys, selection replacement, paste, blur and 24-hour validation");
  } finally {
    act(() => root.unmount());
    await GlobalRegistrator.unregister();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
