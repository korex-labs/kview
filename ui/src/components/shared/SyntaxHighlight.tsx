import React, { lazy, Suspense } from "react";
import { normalizeSyntaxLanguage } from "./syntaxLanguages";
import { useTextViewerFontSize } from "./useTextViewerFontSize";

import { highlightLeaves, type TextRange } from "./textHighlights";

export type SyntaxHighlightProps = {
  children: string;
  highlightRanges?: TextRange[];
  language?: string;
  /** Use the log-specific JSON palette instead of the editor palette. */
  appearance?: "theme" | "prism";
  showLineNumbers?: boolean;
  wrapLongLines?: boolean;
  customStyle?: React.CSSProperties;
  codeTagProps?: React.HTMLAttributes<HTMLElement>;
  lineNumberStyle?: React.CSSProperties;
};

function PlainSyntax({ children, highlightRanges, showLineNumbers, wrapLongLines, customStyle, codeTagProps, lineNumberStyle }: SyntaxHighlightProps) {
  return (
    <pre style={{ margin: 0, padding: "1em", overflowX: "auto", ...customStyle }}>
      <code {...codeTagProps} style={{ fontFamily: "monospace", whiteSpace: wrapLongLines ? "pre-wrap" : "pre", ...codeTagProps?.style }}>
        {showLineNumbers ? children.split("\n").map((line, index, lines) => (
          <React.Fragment key={index}>
            <span aria-hidden="true" style={{ display: "inline-block", minWidth: "2.25em", paddingRight: "1em", textAlign: "right", userSelect: "none", ...lineNumberStyle }}>{index + 1}</span>
            {line}{index < lines.length - 1 ? "\n" : ""}
          </React.Fragment>
        )) : highlightRanges?.length ? highlightLeaves(highlightRanges)(children) : children}
      </code>
    </pre>
  );
}

const highlighters = new Map<string, React.LazyExoticComponent<React.ComponentType<SyntaxHighlightProps>>>();

/** Plain/YAML-folded viewers never request Prism. Supported grammars load on use. */
export default function SyntaxHighlight(input: SyntaxHighlightProps) {
  const { fontSize } = useTextViewerFontSize();
  const props = {
    ...input,
    // Explicit editor overlay sizes win so textarea/gutter alignment is unchanged.
    // Prism adds a white shadow to both pre and code, blurring Pretty logs on dark backgrounds.
    customStyle: { fontSize, ...input.customStyle, textShadow: "none" },
    codeTagProps: {
      ...input.codeTagProps,
      style: { fontSize: "inherit", ...input.codeTagProps?.style, textShadow: "none" },
    },
  };
  const language = normalizeSyntaxLanguage(props.language);
  if (!language) return <PlainSyntax {...props} />;
  let Highlighter = highlighters.get(language);
  if (!Highlighter) {
    Highlighter = lazy(() => import("./highlightSyntax")
      .then((module) => module.loadSyntaxLanguage(language))
      // Keep code/edit overlays readable even if a deferred chunk cannot load.
      .catch(() => ({ default: PlainSyntax })));
    highlighters.set(language, Highlighter);
  }
  return (
    <Suspense fallback={<PlainSyntax {...props} />}>
      <Highlighter {...props} language={language} />
    </Suspense>
  );
}
