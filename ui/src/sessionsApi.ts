import { apiPostWithContext } from "./api";
import type { CustomCommandOutputType } from "./settings";

export async function apiDelete(path: string, token: string): Promise<void> {
  const res = await fetch(path, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    let msg = res.statusText || "Request failed";
    try {
      const raw = (await res.text()).trim();
      if (raw) {
        if (raw.startsWith("{") || raw.startsWith("[")) {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const fromPayload = parsed.message || parsed.error;
          if (typeof fromPayload === "string" && fromPayload.trim()) {
            msg = fromPayload;
          } else {
            msg = raw;
          }
        } else {
          msg = raw;
        }
      }
    } catch {
      // ignore parse failures and keep status text
    }
    const err = new Error(msg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
}

type TerminalSessionRequest = {
  namespace: string;
  pod: string;
  container?: string;
  title?: string;
  shell?: string;
};

type TerminalSessionResponse = {
  item: {
    id: string;
    targetContainer?: string;
  };
};

export async function createTerminalSession(req: TerminalSessionRequest, token: string, context: string): Promise<string> {
  const res = await apiPostWithContext<TerminalSessionResponse>("/api/sessions/terminal", token, context, req);
  return res.item.id;
}

export type PodDebugSessionRequest = {
  namespace: string;
  pod: string;
  expectedUID: string;
  targetContainer: string;
  image: string;
  shell: string;
  profile: "baseline";
  requestId: string;
};

export async function createPodDebugSession(
  req: PodDebugSessionRequest,
  token: string,
  contextName: string,
): Promise<{ sessionID: string; debugContainer: string }> {
  const res = await apiPostWithContext<TerminalSessionResponse>("/api/sessions/pod-debug", token, contextName, req);
  return { sessionID: res.item.id, debugContainer: res.item.targetContainer || "" };
}

type PortForwardSessionRequest = {
  namespace: string;
  pod?: string;
  service?: string;
  remotePort: number;
  localPort?: number;
  localHost?: string;
  title?: string;
};

type PortForwardSessionResponse = {
  item: {
    id: string;
  };
  localPort: number;
  localHost: string;
  remotePort: number;
};

// Drawer callbacks validate and construct the request synchronously before awaiting it.
// Capture the originating form for that call only; never broadcast conflict details.
export type PortForwardRetry = (req: PortForwardSessionRequest, token: string, context: string) => boolean;
type ForwardSubmission = {
  context: string;
  onConflict: (retry: PortForwardRetry) => void;
  retry?: PortForwardRetry;
};
let submittingForward: ForwardSubmission | undefined;
export function submitPortForward(form: ForwardSubmission, submit: () => void) {
  const previous = submittingForward;
  submittingForward = form;
  try { submit(); } finally { submittingForward = previous; }
}

export async function createPortForwardSession(
  req: PortForwardSessionRequest,
  token: string
): Promise<PortForwardSessionResponse> {
  const form = submittingForward;
  const path = "/api/sessions/portforward";
  const context = form?.context;
  if (!context?.trim()) throw new Error("Missing port-forward context");
  if (form?.retry && !form.retry(req, token, context)) throw new Error("Port-forward target changed");
  const body = form?.retry ? { ...req, localPort: undefined, freePort: true } : req;
  try {
    return await apiPostWithContext<PortForwardSessionResponse>(path, token, context, body);
  } catch (error) {
    const failure = error as { status?: number; code?: string } | null;
    if (form && !form.retry && req.localPort && failure?.status === 409 && failure.code === "local_port_in_use") {
      form.onConflict((next, nextToken, nextContext) => token === nextToken && context === nextContext &&
        req.namespace === next.namespace && req.pod === next.pod && req.service === next.service &&
        req.localHost === next.localHost && req.localPort === next.localPort && req.remotePort === next.remotePort);
    }
    throw error;
  }
}

export type RunContainerCommandRequest = {
  namespace: string;
  pod: string;
  container: string;
  command: string;
  workdir?: string;
  outputType: CustomCommandOutputType;
  fileName?: string;
  compress?: boolean;
};

export type RunContainerCommandResult = {
  stdout?: string;
  stderr?: string;
  outputBase64?: string;
  exitCode: number;
  durationMs: number;
  fileName?: string;
  compressed?: boolean;
  error?: string;
};

type RunContainerCommandResponse = {
  item: RunContainerCommandResult;
};

export async function runContainerCommand(
  req: RunContainerCommandRequest,
  token: string,
  contextName: string,
): Promise<RunContainerCommandResult> {
  const res = await apiPostWithContext<RunContainerCommandResponse>(
    "/api/container-commands/run",
    token,
    contextName,
    req,
  );
  return res.item;
}
