export const INCIDENT_CONTACT_POINT = Object.freeze({uid: "nwplus-slack", name: "nwPlus dev alerts"});

// Provisioning API rule body. Construction is local; this module performs no provider writes.
export function grafanaIncidentRule({folderUid, datasourceUid, orgID}) {
  if (![folderUid, datasourceUid].every((v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v)) || !Number.isSafeInteger(orgID) || orgID < 1) throw new Error("Verified Grafana folder, datasource and organization required");
  return {
    uid: "nwplus-server-incidents", orgID, folderUID: folderUid, ruleGroup: "nwplus-status-incidents",
    title: "nwPlus sustained server incident", condition: "B", for: "0s", noDataState: "KeepLast", execErrState: "KeepLast", isPaused: true,
    data: [
      {refId: "A", relativeTimeRange: {from: 1200, to: 0}, datasourceUid, model: {refId: "A", datasource: {type: "prometheus", uid: datasourceUid}, editorMode: "code", expr: 'last_over_time(nwplus_status_server_incident_active{environment="production"}[20m])', instant: true, range: false, intervalMs: 1000, maxDataPoints: 43200}},
      {refId: "B", relativeTimeRange: {from: 0, to: 0}, datasourceUid: "__expr__", model: {datasource: {type: "__expr__", uid: "__expr__"}, refId: "B", type: "math", expression: "$A > 0", intervalMs: 1000, maxDataPoints: 43200}},
    ],
    labels: {environment: "production", severity: "warning", incident_source: "trusted-server"},
    annotations: {summary: "Sustained server errors for {{ $labels.service }}", description: "A trusted server-error incident is under investigation. See the public status page and canonical issue.", runbook_url: "https://github.com/nwplus/status/blob/main/INCIDENTS.md", status_url: "https://status.nwplus.io"},
    notification_settings: {receiver: INCIDENT_CONTACT_POINT.name, group_by: ["alertname", "grafana_folder", "service", "environment"], group_wait: "30s", group_interval: "5m", repeat_interval: "24h"},
  };
}
