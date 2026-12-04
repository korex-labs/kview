import React, { useEffect, useMemo, useState } from "react";
import {
  Box,
  Typography,
  Tabs,
  Tab,
  CircularProgress,
  Table,
  TableHead,
  TableRow,
  TableCell,
  TableBody,
} from "@mui/material";
import { useConnectionState } from "../../../connectionState";
import ClassReference from "../inspection/ClassReference";
import { useActiveContext } from "../../../activeContext";
import ServiceDrawer from "../services/ServiceDrawer";
import NamespaceDrawer from "../namespaces/NamespaceDrawer";
import { fmtAge, valueOrDash } from "../../../utils/format";
import Section from "../../shared/Section";
import DrawerActionStrip from "../../shared/DrawerActionStrip";
import KeyValueTable from "../../shared/KeyValueTable";
import EmptyState from "../../shared/EmptyState";
import ErrorState from "../../shared/ErrorState";
import ResourceLinkChip from "../../shared/ResourceLinkChip";
import AttentionSummary from "../../shared/AttentionSummary";
import MetadataSection from "../../shared/MetadataSection";
import EventsList from "../../shared/EventsList";
import EventsPanel from "../../shared/EventsPanel";
import CodeBlock from "../../shared/CodeBlock";
import IngressActions from "./IngressActions";
import RightDrawer from "../../layout/RightDrawer";
import ResourceDrawerShell from "../../shared/ResourceDrawerShell";
import DetailTabIcon from "../../shared/DetailTabIcon";
import ResourceYamlPanel from "../../shared/ResourceYamlPanel";
import type { DashboardSignalItem } from "../../../types/api";
import useResourceSignals from "../../../utils/useResourceSignals";
import {
  fetchNamespacedResourceDetailWithWarnings,
  type ResourceWarningEvent,
} from "../../../utils/resourceDrawerFetch";
import {
  panelBoxSx,
  drawerBodySx,
  drawerTabContentSx,
  drawerTabContentCompactSx,
  loadingCenterSx,
} from "../../../theme/sxTokens";

function buildIngressUrls(hosts?: string[], tls?: IngressTLS[]): { host: string; url: string }[] {
  if (!hosts || hosts.length === 0) return [];
  const tlsHosts = new Set<string>();
  (tls || []).forEach((t) => (t.hosts || []).forEach((h) => tlsHosts.add(h)));
  return hosts.map((host) => {
    const proto = tlsHosts.has(host) ? "https" : "http";
    return { host, url: `${proto}://${host}` };
  });
}

type IngressDetails = {
  summary: IngressSummary;
  rules: IngressRule[];
  tls: IngressTLS[];
  defaultBackend?: IngressBackend;
  warnings: IngressWarnings;
  yaml: string;
};

type IngressSummary = {
  name: string;
  namespace: string;
  ingressClassRef?: string;
  addresses?: string[];
  hosts?: string[];
  tlsCount?: number;
  ageSec?: number;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
};

type IngressRule = {
  host: string;
  paths: IngressPath[];
};

type IngressPath = {
  path: string;
  pathType: string;
  backendServiceName: string;
  backendServicePort: string;
};

type IngressTLS = {
  secretName: string;
  hosts?: string[];
};

type IngressBackend = {
  serviceName: string;
  servicePort: string;
};

type IngressWarnings = {
  missingBackendServices?: string[];
  noReadyEndpoints?: string[];
};

function formatHostsSummary(hosts?: string[]) {
  if (!hosts || hosts.length === 0) return "-";
  const short = hosts.slice(0, 3).join(", ");
  if (hosts.length <= 3) return `${hosts.length} (${short})`;
  return `${hosts.length} (${short}, +${hosts.length - 3} more)`;
}

function formatAddresses(addrs?: string[]) {
  if (!addrs || addrs.length === 0) return "-";
  return addrs.join(", ");
}

function formatTLSCount(count?: number) {
  if (!count || count <= 0) return "0";
  return String(count);
}

type IngressDrawerProps = {
  open: boolean;
  onClose: () => void;
  token: string;
  namespace: string;
  ingressName: string | null;
};
export default function IngressDrawer(props: IngressDrawerProps) {
  const context = useActiveContext();
  return <IngressSession key={JSON.stringify([context, props.token, props.namespace, props.ingressName, props.open])} {...props} context={context} />;
}
function IngressSession(props: IngressDrawerProps & { context: string }) {
  const { retryNonce } = useConnectionState();
  const [tab, setTab] = useState(0);
  const [loading, setLoading] = useState(false);
  const [details, setDetails] = useState<IngressDetails | null>(null);
  const [events, setEvents] = useState<ResourceWarningEvent[]>([]);
  const [err, setErr] = useState("");
  const [drawerService, setDrawerService] = useState<string | null>(null);
  const [drawerNamespace, setDrawerNamespace] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const ns = props.namespace;
  const name = props.ingressName;

  useEffect(() => {
    if (!props.open || !name) return;
    if (!props.context) { setErr("Select a context first."); return; }

    setTab(0);
    setErr("");
    setDetails(null);
    setEvents([]);
    setDrawerService(null);
    setDrawerNamespace(null);
    setLoading(true);

    const controller = new AbortController();
    fetchNamespacedResourceDetailWithWarnings<IngressDetails>({
      token: props.token,
      namespace: ns,
      resource: "ingresses",
      contextName: props.context, signal: controller.signal,
      name,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        setDetails(res.item);
        setEvents(res.warningEvents);
      })
      .catch((e) => { if (!controller.signal.aborted) setErr(String(e)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [props.context, props.open, name, ns, props.token, retryNonce, refreshNonce]);

  const summary = details?.summary;
  const backendWarnings = details?.warnings;
  const missingBackends = backendWarnings?.missingBackendServices || [];
  const noReadyBackends = backendWarnings?.noReadyEndpoints || [];
  const resourceSignals = useResourceSignals({
    token: props.token,
    scope: "namespace",
    namespace: ns,
    kind: "ingresses",
    name: name || "",
    enabled: !!props.open && !!name,
    refreshKey: retryNonce,
  });

  const ingressSignals = useMemo<DashboardSignalItem[]>(
    () => resourceSignals.signals || [],
    [resourceSignals.signals],
  );

  const warningEvents = useMemo(
    () => events.filter((e) => String(e.type).toLowerCase() === "warning").slice(0, 5),
    [events],
  );

  const summaryItems = useMemo(
    () => [
      { label: "Name", value: valueOrDash(summary?.name) },
      { label: "Namespace", value: valueOrDash(summary?.namespace) },
      { label: "Ingress Class", value: <ClassReference token={props.token} resource="ingressclasses" name={summary?.ingressClassRef} /> },
      { label: "Addresses", value: formatAddresses(summary?.addresses) },
      { label: "Hosts", value: formatHostsSummary(summary?.hosts) },
      { label: "TLS Entries", value: formatTLSCount(summary?.tlsCount) },
      { label: "Age", value: fmtAge(summary?.ageSec) },
    ],
    [summary, props.token]
  );

  return (
    <RightDrawer open={props.open} onClose={props.onClose}>
      <ResourceDrawerShell resourceIcon="ingresses"
        token={props.token}
        title={
          <>
            Ingress: {name || "-"}{" "}
            {ns ? <ResourceLinkChip label={ns} onClick={() => setDrawerNamespace(ns)} /> : null}
          </>
        }
        dynamicLinks={{ resource: "ingresses", namespace: ns, name, labels: details?.summary?.labels, annotations: details?.summary?.annotations }}
        onClose={props.onClose}
      >
        {loading ? (
          <Box sx={loadingCenterSx}>
            <CircularProgress />
          </Box>
        ) : err ? (
          <ErrorState message={err} />
        ) : (
          <>
            <Tabs value={tab} onChange={(_, v) => setTab(v)}>
              <Tab data-keyboard-action-id="drawer.tab.overview" icon={<DetailTabIcon label="Overview" />} iconPosition="start" label="Overview" />
              <Tab data-keyboard-action-id="drawer.tab.rules" icon={<DetailTabIcon label="Rules" />} iconPosition="start" label="Rules" />
              <Tab data-keyboard-action-id="drawer.tab.tls" icon={<DetailTabIcon label="TLS" />} iconPosition="start" label="TLS" />
              <Tab data-keyboard-action-id="drawer.tab.events" icon={<DetailTabIcon label="Events" />} iconPosition="start" label="Events" />
              <Tab data-keyboard-action-id="drawer.tab.metadata" icon={<DetailTabIcon label="Metadata" />} iconPosition="start" label="Metadata" />
              <Tab data-keyboard-action-id="drawer.tab.yaml" icon={<DetailTabIcon label="YAML" />} iconPosition="start" label="YAML" />
            </Tabs>

            <Box sx={drawerBodySx}>
              {/* OVERVIEW */}
              {tab === 0 && (
                <Box className="kview-native-scrollbar" sx={{ display: "flex", flexDirection: "column", gap: 2, height: "100%", overflow: "auto" }}>
                  {name && (
                    <DrawerActionStrip>
                      <IngressActions
                        token={props.token}
                        namespace={ns}
                        ingressName={name}
                        onDeleted={props.onClose}
                      />
                    </DrawerActionStrip>
                  )}

                  <AttentionSummary
                    token={props.token}
                    signals={ingressSignals}
                    suppressedSignalCount={resourceSignals.suppressedSignalCount}
                    suppressedSignals={resourceSignals.suppressedSignals}
                    onJumpToEvents={() => setTab(3)}
                  />

                  {(() => {
                    const urls = buildIngressUrls(summary?.hosts, details?.tls);
                    if (urls.length === 0) return null;
                    return (
                      <Section title="URLs">
                        <Box sx={{ display: "flex", flexDirection: "column", gap: 0.5, mt: 1 }}>
                          {urls.map((u) => (
                            <Typography
                              key={u.host}
                              variant="body2"
                              sx={{ fontFamily: "monospace" }}
                            >
                              <a href={u.url} target="_blank" rel="noopener noreferrer">
                                {u.url}
                              </a>
                            </Typography>
                          ))}
                        </Box>
                      </Section>
                    );
                  })()}

                  <Section title="Default Backend">
                    {!details?.defaultBackend?.serviceName ? (
                      <EmptyState message="No default backend configured." sx={{ mt: 1 }} />
                    ) : (
                      <KeyValueTable
                        columns={2}
                        sx={{ mt: 1 }}
                        rows={[
                          { label: "Service", value: valueOrDash(details.defaultBackend.serviceName) },
                          { label: "Port", value: valueOrDash(details.defaultBackend.servicePort) },
                        ]}
                      />
                    )}
                  </Section>

                  <Section title="Recent Warning events">
                    <Box sx={panelBoxSx}>
                      <EventsList events={warningEvents} emptyMessage="No recent warning events." />
                    </Box>
                  </Section>
                </Box>
              )}

              {/* RULES */}
              {tab === 1 && (
                <Box className="kview-native-scrollbar" sx={drawerTabContentCompactSx}>
                  {(details?.rules || []).length === 0 ? (
                    <EmptyState message="No rules configured for this Ingress." />
                  ) : (
                    (details?.rules || []).map((rule, idx) => {
                      const ruleUrls = buildIngressUrls(rule.host ? [rule.host] : [], details?.tls);
                      const ruleUrl = ruleUrls[0]?.url;
                      return (
                      <Section
                        key={`${rule.host || "rule"}-${idx}`}
                        title={
                          ruleUrl ? (
                            <>Host: <a href={ruleUrl} target="_blank" rel="noopener noreferrer">{rule.host}</a></>
                          ) : (
                            `Host: ${valueOrDash(rule.host)}`
                          )
                        }
                        dividerPlacement="content"
                        sx={{ mt: idx === 0 ? 0 : 1 }}
                      >
                        {(rule.paths || []).length === 0 ? (
                          <EmptyState message="No paths configured for this host." sx={{ mt: 1 }} />
                        ) : (
                          <Table size="small" sx={{ mt: 1 }}>
                            <TableHead>
                              <TableRow>
                                <TableCell>Path</TableCell>
                                <TableCell>PathType</TableCell>
                                <TableCell>Backend Service</TableCell>
                                <TableCell>Backend Port</TableCell>
                              </TableRow>
                            </TableHead>
                            <TableBody>
                              {(rule.paths || []).map((p, pIdx) => (
                                <TableRow key={`${rule.host || "rule"}-${p.path || "path"}-${pIdx}`} hover>
                                  <TableCell>{valueOrDash(p.path)}</TableCell>
                                  <TableCell>{valueOrDash(p.pathType)}</TableCell>
                                  <TableCell>
                                    {p.backendServiceName ? (
                                      <ResourceLinkChip
                                        label={p.backendServiceName}
                                        onClick={() => setDrawerService(p.backendServiceName)}
                                      />
                                    ) : (
                                      "-"
                                    )}
                                  </TableCell>
                                  <TableCell>{valueOrDash(p.backendServicePort)}</TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        )}
                      </Section>
                    );
                    })
                  )}
                </Box>
              )}

              {/* TLS */}
              {tab === 2 && (
                <Box className="kview-native-scrollbar" sx={{ display: "flex", flexDirection: "column", gap: 1, height: "100%", overflow: "auto" }}>
                  {(details?.tls || []).length === 0 ? (
                    <EmptyState message="No TLS configured for this Ingress." />
                  ) : (
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>Secret</TableCell>
                          <TableCell>Hosts</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {(details?.tls || []).map((t, idx) => (
                          <TableRow key={`${t.secretName || "tls"}-${idx}`}>
                            <TableCell>{valueOrDash(t.secretName)}</TableCell>
                            <TableCell>{valueOrDash((t.hosts || []).join(", "))}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </Box>
              )}

              {/* EVENTS */}
              {tab === 3 && (
                <Box className="kview-native-scrollbar" sx={{ display: "flex", flexDirection: "column", gap: 1, height: "100%", overflow: "auto" }}>
                  <EventsPanel endpoint={`/api/namespaces/${encodeURIComponent(ns)}/ingresses/${encodeURIComponent(name || "")}/events`} token={props.token} emptyMessage="No events found for this Ingress." />
                </Box>
              )}

              {/* METADATA */}
              {tab === 4 && (
                <Box className="kview-native-scrollbar" sx={drawerTabContentSx}>
                  <Box sx={panelBoxSx}>
                    <KeyValueTable rows={summaryItems} columns={3} />
                  </Box>
                  <MetadataSection labels={summary?.labels} annotations={summary?.annotations} />
                </Box>
              )}

              {/* YAML */}
              {tab === 5 && (
                <ResourceYamlPanel
                  code={details?.yaml || ""}
                  token={props.token}
                  target={{
                    kind: "Ingress",
                    group: "networking.k8s.io",
                    resource: "ingresses",
                    apiVersion: "networking.k8s.io/v1",
                    namespace: ns,
                    name: name || "",
                  }}
                  onApplied={() => setRefreshNonce((v) => v + 1)}
                />
              )}
            </Box>
            <ServiceDrawer
              open={!!drawerService}
              onClose={() => setDrawerService(null)}
              token={props.token}
              namespace={ns}
              serviceName={drawerService}
            />
            <NamespaceDrawer
              open={!!drawerNamespace}
              onClose={() => setDrawerNamespace(null)}
              token={props.token}
              namespaceName={drawerNamespace}
            />
          </>
        )}
      </ResourceDrawerShell>
    </RightDrawer>
  );
}
