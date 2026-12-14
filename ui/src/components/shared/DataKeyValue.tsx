import { useMemo } from "react";
import { prettyJson } from "../../utils/prettyJson";
import { detectLanguageFromKey } from "../../utils/syntaxDetect";
import CodeBlock from "./CodeBlock";

export default function DataKeyValue({ name, value, truncated }: { name: string; value: string; truncated?: boolean }) {
  const language = detectLanguageFromKey(name);
  const pretty = useMemo(() => {
    if (truncated || (language && language !== "json") || !/^\s*[{[]/.test(value)) return;
    return prettyJson(value)?.trimEnd();
  }, [value, language, truncated]);
  return <CodeBlock code={pretty || value} language={pretty ? "json" : language} copyText={value} />;
}
