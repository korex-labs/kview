import React from "react";
import { useTheme } from "@mui/material/styles";
import PrismLight from "react-syntax-highlighter/dist/esm/prism-light";
import oneDark from "react-syntax-highlighter/dist/esm/styles/prism/one-dark";
import oneLight from "react-syntax-highlighter/dist/esm/styles/prism/one-light";
import prism from "react-syntax-highlighter/dist/esm/styles/prism/prism";
import createElement from "react-syntax-highlighter/dist/esm/create-element";
import { highlightLeaves, type TextRange } from "./textHighlights";
import type { SyntaxHighlightProps } from "./SyntaxHighlight";

// Only the requested grammar (and its declared Prism dependencies) is fetched.
const grammars: Record<string, () => Promise<{ default: unknown }>> = {
  yaml: () => import("react-syntax-highlighter/dist/esm/languages/prism/yaml"),
  json: () => import("react-syntax-highlighter/dist/esm/languages/prism/json"),
  toml: () => import("react-syntax-highlighter/dist/esm/languages/prism/toml"),
  markup: () => import("react-syntax-highlighter/dist/esm/languages/prism/markup"),
  ini: () => import("react-syntax-highlighter/dist/esm/languages/prism/ini"),
  bash: () => import("react-syntax-highlighter/dist/esm/languages/prism/bash"),
  sql: () => import("react-syntax-highlighter/dist/esm/languages/prism/sql"),
  javascript: () => import("react-syntax-highlighter/dist/esm/languages/prism/javascript"),
  typescript: () => import("react-syntax-highlighter/dist/esm/languages/prism/typescript"),
  python: () => import("react-syntax-highlighter/dist/esm/languages/prism/python"),
  ruby: () => import("react-syntax-highlighter/dist/esm/languages/prism/ruby"),
  go: () => import("react-syntax-highlighter/dist/esm/languages/prism/go"),
  css: () => import("react-syntax-highlighter/dist/esm/languages/prism/css"),
  hcl: () => import("react-syntax-highlighter/dist/esm/languages/prism/hcl"),
  markdown: () => import("react-syntax-highlighter/dist/esm/languages/prism/markdown"),
  php: () => import("react-syntax-highlighter/dist/esm/languages/prism/php"),
  java: () => import("react-syntax-highlighter/dist/esm/languages/prism/java"),
  csv: () => import("react-syntax-highlighter/dist/esm/languages/prism/csv"),
};

export async function loadSyntaxLanguage(language: string) {
  const grammar = await grammars[language]();
  PrismLight.registerLanguage(language, grammar.default);
  return { default: HighlightedSyntax };
}

type SyntaxNode = { type: "text"; value: string } | { type: "element"; children: SyntaxNode[] };
type RendererInput = { rows: SyntaxNode[]; stylesheet: object; useInlineStyles: boolean };

function markedRenderer(ranges: TextRange[]) {
  return ({ rows, ...style }: RendererInput) => {
    const highlight = highlightLeaves(ranges);
    function render(node: SyntaxNode, key: number): React.ReactNode {
      if (node.type === "text") return <React.Fragment key={key}>{highlight(node.value)}</React.Fragment>;
      const token = createElement({ node: { ...node, children: [] }, key, ...style });
      return React.cloneElement(token, {}, node.children.map(render));
    }
    return rows.map(render);
  };
}

// Prism treats JSON colons as operators with a translucent white background.
const lightLogs = { ...prism, operator: { color: "#755329" } };
const darkLogs = {
  ...prism,
  property: { color: "#8bd5ff" },
  string: { color: "#a6e3a1" },
  number: { color: "#ffbf80" },
  boolean: { color: "#d8b4fe" },
  null: { color: "#ffabc1" },
  keyword: { color: "#ffabc1" },
  punctuation: { color: "#adb9cd" },
  operator: { color: "#adb9cd" },
};

function HighlightedSyntax({ appearance, highlightRanges, ...props }: SyntaxHighlightProps) {
  const theme = useTheme();
  const dark = theme.palette.mode === "dark";
  const style = appearance === "prism" ? (dark ? darkLogs : lightLogs) : (dark ? oneDark : oneLight);
  return <PrismLight {...props} style={style} renderer={highlightRanges?.length ? markedRenderer(highlightRanges) : undefined} />;
}
