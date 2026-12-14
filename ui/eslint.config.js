import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "**/*.d.ts"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      globals: { React: "readonly", JSX: "readonly", fetch: "readonly", window: "readonly", document: "readonly" },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
  {
    files: ["src/**/*.tsx"],
    ignores: ["**/*.test.tsx", "src/components/shared/AppActions.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [
          { name: "@mui/material", importNames: ["Button", "IconButton"], message: "Use AppButton or AppIconButton from shared/AppActions." },
          { name: "@mui/material/Button", message: "Use AppButton from shared/AppActions." },
          { name: "@mui/material/IconButton", message: "Use AppIconButton from shared/AppActions." },
        ],
      }],
      "no-restricted-syntax": ["error", {
        selector: "JSXElement[openingElement.name.name='DialogActions'] JSXOpeningElement[name.name='AppButton']",
        message: "Use DialogActionButton with an explicit action in dialog footers.",
      }],
    },
  }
);
