// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DataKeyValue from "./DataKeyValue";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(["settings.json", "payload"])("indents %s without rewriting tokens or clipboard text", async name => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  const value = '{"id":9007199254740993,"id":[1e+3,"a:b"]}';
  const view = render(<DataKeyValue name={name} value={value} />);
  await waitFor(() => expect(view.container.querySelector("pre code")?.textContent?.replace(/^\d+/gm, "")).toContain('  "id": 9007199254740993,\n  "id": [\n    1e+3,\n    "a:b"'));
  fireEvent.click(screen.getByText("Copy"));
  expect(writeText).toHaveBeenCalledWith(value);
});

it.each([["{bad", false], ['{"x":1}', true]] as const)("keeps incomplete previews unchanged: %s", (value, truncated) => {
  const view = render(<DataKeyValue name="test.json" value={value} truncated={truncated} />);
  expect(view.container.querySelector("pre code")?.textContent).toContain(value);
});
