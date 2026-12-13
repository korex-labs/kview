// Keep in sync with runConsole. Measure the decoded line, not escaped JSON.
const maxBytes = 8192;
const encoder = new TextEncoder();
export const commandLimitMessage = `Command exceeds ${maxBytes} UTF-8 bytes`;
export function commandTooLong(line: string) {
  return line.length > maxBytes || encoder.encode(line).length > maxBytes;
}
