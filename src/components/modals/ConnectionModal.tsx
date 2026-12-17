import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Link2,
  Lock,
  Shield,
  Terminal,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { ENGINE_META, ENV_META } from "@/components/ui/Badges";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ResizableDialog } from "@/components/ui/ResizableDialog";
import { RiftIpcError, testConnectionDraft } from "@/lib/tauri";
import { getDefaultPort, parseConnectionUri } from "@/lib/uriParser";
import { useToastStore, useWorkspaceStore } from "@/stores";
import type {
  ConnectionProfile,
  EngineKind,
  EnvironmentTag,
  SaveConnectionPayload,
  ServerInfo,
  SshAuthMethod,
  TlsMode,
} from "@/types";

export interface ConnectionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialConnection: ConnectionProfile | null;
}

type ModalTab = "general" | "tls" | "ssh" | "options";

const ENGINES: readonly EngineKind[] = [
  "postgres",
  "mysql",
  "mariadb",
  "mongo",
  "redis",
];

const ENVIRONMENTS: readonly EnvironmentTag[] = [
  "local",
  "dev",
  "staging",
  "prod",
];

const TLS_MODES: readonly { value: TlsMode; label: string }[] = [
  { value: "disable", label: "Disable" },
  { value: "prefer", label: "Prefer" },
  { value: "require", label: "Require" },
  { value: "verify_ca", label: "Verify CA" },
  { value: "verify_full", label: "Verify Full" },
];

export function ConnectionModal({
  open,
  onOpenChange,
  initialConnection,
}: ConnectionModalProps) {
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const folders = useWorkspaceStore((s) => s.folders);
  const saveWorkspaceConnection = useWorkspaceStore(
    (s) => s.saveWorkspaceConnection,
  );
  const removeWorkspaceConnection = useWorkspaceStore(
    (s) => s.removeWorkspaceConnection,
  );
  const pushToast = useToastStore((s) => s.pushToast);

  const [tab, setTab] = useState<ModalTab>("general");
  const [uriInput, setUriInput] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Profile fields
  const [name, setName] = useState("");
  const [engine, setEngine] = useState<EngineKind>("postgres");
  const [environment, setEnvironment] = useState<EnvironmentTag>("local");
  const [folderId, setFolderId] = useState<string>("");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState<number>(5432);
  const [databaseName, setDatabaseName] = useState("");
  const [username, setUsername] = useState("");
  const [readOnly, setReadOnly] = useState(false);

  // Ephemeral secrets (never placed into ConnectionProfile)
  const [password, setPassword] = useState("");
  const [tlsClientKey, setTlsClientKey] = useState("");
  const [sshPassword, setSshPassword] = useState("");
  const [sshPassphrase, setSshPassphrase] = useState("");
  const [sshPrivateKey, setSshPrivateKey] = useState("");

  // TLS fields
  const [tlsMode, setTlsMode] = useState<TlsMode>("prefer");
  const [caCertPath, setCaCertPath] = useState("");
  const [clientCertPath, setClientCertPath] = useState("");

  // SSH fields
  const [sshEnabled, setSshEnabled] = useState(false);
  const [sshHost, setSshHost] = useState("");
  const [sshPort, setSshPort] = useState(22);
  const [sshUsername, setSshUsername] = useState("");
  const [sshAuthMethod, setSshAuthMethod] = useState<SshAuthMethod>("password");
  const [sshPrivateKeyPath, setSshPrivateKeyPath] = useState("");
  const [sshFingerprint, setSshFingerprint] = useState("");

  // Options
  const [explorerLimit, setExplorerLimit] = useState("");
  const [redisDelimiter, setRedisDelimiter] = useState(":");

  // Async states
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ServerInfo | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab("general");
    setUriInput("");
    setShowPassword(false);
    setConfirmDelete(false);
    setTestResult(null);
    setTestError(null);
    setPassword("");
    setTlsClientKey("");
    setSshPassword("");
    setSshPassphrase("");
    setSshPrivateKey("");

    if (initialConnection) {
      setName(initialConnection.name);
      setEngine(initialConnection.engine);
      setEnvironment(initialConnection.environment);
      setFolderId(initialConnection.folder_id ?? "");
      setHost(initialConnection.host);
      setPort(initialConnection.port);
      setDatabaseName(initialConnection.database_name ?? "");
      setUsername(initialConnection.username ?? "");
      setReadOnly(initialConnection.read_only);
      setTlsMode(initialConnection.tls.mode);
      setCaCertPath(initialConnection.tls.ca_cert_path ?? "");
      setClientCertPath(initialConnection.tls.client_cert_path ?? "");
      setSshEnabled(initialConnection.ssh.enabled);
      setSshHost(initialConnection.ssh.host ?? "");
      setSshPort(initialConnection.ssh.port);
      setSshUsername(initialConnection.ssh.username ?? "");
      setSshAuthMethod(initialConnection.ssh.auth_method);
      setSshPrivateKeyPath(initialConnection.ssh.private_key_path ?? "");
      setSshFingerprint(initialConnection.ssh.known_host_fingerprint ?? "");
      const opts = initialConnection.options;
      setExplorerLimit(
        typeof opts["explorer_limit"] === "number"
          ? String(opts["explorer_limit"])
          : "",
      );
      setRedisDelimiter(
        typeof opts["delimiter"] === "string" ? opts["delimiter"] : ":",
      );
    } else {
      setName("");
      setEngine("postgres");
      setEnvironment("local");
      setFolderId("");
      setHost("127.0.0.1");
      setPort(5432);
      setDatabaseName("");
      setUsername("");
      setReadOnly(false);
      setTlsMode("prefer");
      setCaCertPath("");
      setClientCertPath("");
      setSshEnabled(false);
      setSshHost("");
      setSshPort(22);
      setSshUsername("");
      setSshAuthMethod("password");
      setSshPrivateKeyPath("");
      setSshFingerprint("");
      setExplorerLimit("");
      setRedisDelimiter(":");
    }
  }, [open, initialConnection]);

  const handleEngineChange = (nextEngine: EngineKind) => {
    const prevDefault = getDefaultPort(engine);
    setEngine(nextEngine);
    if (port === prevDefault) {
      setPort(getDefaultPort(nextEngine));
    }
  };

  const handleParseUri = () => {
    try {
      const parsed = parseConnectionUri(uriInput);
      setEngine(parsed.engine);
      setHost(parsed.host);
      setPort(parsed.port);
      setDatabaseName(parsed.database_name ?? "");
      setUsername(parsed.username ?? "");
      if (parsed.password !== null) {
        setPassword(parsed.password);
      }
      setTlsMode(parsed.tls_mode);
      if (!name.trim()) {
        setName(`${parsed.engine}-${parsed.host}`);
      }
      setTestError(null);
      pushToast({
        variant: "success",
        title: "URI parsed",
        description: `Populated ${ENGINE_META[parsed.engine].label} settings for ${parsed.host}:${parsed.port}.`,
      });
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Invalid URI",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const buildPayload = (): SaveConnectionPayload => {
    const wsId =
      initialConnection?.workspace_id ?? activeWorkspaceId ?? "ws-default";
    const options: Record<string, unknown> = {};
    const parsedLimit = Number(explorerLimit);
    if (explorerLimit.trim() && Number.isFinite(parsedLimit) && parsedLimit > 0) {
      options["explorer_limit"] = Math.round(parsedLimit);
    }
    if (engine === "redis" && redisDelimiter) {
      options["delimiter"] = redisDelimiter;
    }

    const profile: ConnectionProfile = {
      id: initialConnection?.id ?? `conn-${Date.now()}`,
      workspace_id: wsId,
      folder_id: folderId || null,
      name: name.trim() || `${engine}-${host.trim() || "connection"}`,
      engine,
      environment,
      host: host.trim(),
      port: Number.isFinite(port) && port > 0 ? port : getDefaultPort(engine),
      database_name: databaseName.trim() || null,
      username: username.trim() || null,
      tls: {
        mode: tlsMode,
        ca_cert_path: caCertPath.trim() || null,
        client_cert_path: clientCertPath.trim() || null,
        has_client_key:
          Boolean(initialConnection?.tls.has_client_key) ||
          tlsClientKey.trim().length > 0,
      },
      ssh: {
        enabled: sshEnabled,
        host: sshHost.trim() || null,
        port: Number.isFinite(sshPort) && sshPort > 0 ? sshPort : 22,
        username: sshUsername.trim() || null,
        auth_method: sshAuthMethod,
        private_key_path: sshPrivateKeyPath.trim() || null,
        known_host_fingerprint: sshFingerprint.trim() || null,
      },
      read_only: readOnly,
      secret_ref: initialConnection?.secret_ref ?? null,
      options,
      sort_order: initialConnection?.sort_order ?? 0,
      created_at: initialConnection?.created_at ?? "",
      updated_at: "",
    };

    const payload: SaveConnectionPayload = { profile };
    if (password) payload.password = password;
    if (sshPassword) payload.ssh_password = sshPassword;
    if (sshPassphrase) payload.ssh_passphrase = sshPassphrase;
    if (sshPrivateKey) payload.ssh_private_key = sshPrivateKey;
    if (tlsClientKey) payload.tls_client_key = tlsClientKey;
    return payload;
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      const info = await testConnectionDraft(buildPayload());
      setTestResult(info);
    } catch (err) {
      const msg =
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err);
      setTestError(msg);
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!host.trim()) {
      setTestError("Host cannot be empty.");
      return;
    }
    setSaving(true);
    try {
      const saved = await saveWorkspaceConnection(buildPayload());
      pushToast({
        variant: "success",
        title: initialConnection ? "Connection updated" : "Connection created",
        description: `${saved.name} (${ENGINE_META[saved.engine].code}) saved securely.`,
      });
      onOpenChange(false);
    } catch (err) {
      const msg =
        err instanceof RiftIpcError
          ? err.payload.message
          : err instanceof Error
            ? err.message
            : String(err);
      pushToast({
        variant: "error",
        title: "Failed saving connection",
        description: msg,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!initialConnection) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      await removeWorkspaceConnection(initialConnection.id);
      pushToast({
        variant: "info",
        title: "Connection removed",
        description: `${initialConnection.name} and its stored credentials were deleted.`,
      });
      onOpenChange(false);
    } catch (err) {
      pushToast({
        variant: "error",
        title: "Failed deleting connection",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <ResizableDialog
      modalId="connection-modal"
      open={open}
      onOpenChange={onOpenChange}
      heading={initialConnection ? `Edit ${initialConnection.name}` : "New Connection"}
      description="Credentials are isolated in the OS Keychain or encrypted local vault—never stored in SQLite."
      defaultWidth={680}
      defaultHeight={560}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              variant="default"
              size="sm"
              onClick={() => void handleTest()}
              disabled={testing}
            >
              {testing ? "Testing..." : "Test Connection"}
            </Button>
            {initialConnection && (
              <Button
                variant={confirmDelete ? "danger" : "ghost"}
                size="sm"
                onClick={() => void handleDelete()}
              >
                <Trash2 className="h-3.5 w-3.5" />
                {confirmDelete ? "Confirm Delete" : "Delete"}
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              {saving ? "Saving..." : "Save Connection"}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-xs">
        {/* Paste URI helper */}
        <div className="flex items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2">
          <Link2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <Input
            data-testid="connection-uri-input"
            aria-label="Connection URI"
            value={uriInput}
            onChange={(e) => setUriInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleParseUri();
              }
            }}
            placeholder="Paste connection URI (postgres://, mysql://, mongodb://, redis://)..."
            className="font-mono"
          />
          <Button variant="default" size="sm" onClick={handleParseUri}>
            Parse URI
          </Button>
        </div>

        {/* Engine + Environment + Read-Only */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {ENGINES.map((item) => {
              const meta = ENGINE_META[item];
              const active = engine === item;
              return (
                <button
                  key={item}
                  type="button"
                  data-testid={`engine-select-${item}`}
                  onClick={() => handleEngineChange(item)}
                  className={`flex h-7 items-center gap-1.5 rounded-[var(--radius-sm)] border px-2 text-xs cursor-pointer ${
                    active
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)] font-medium"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                  }`}
                >
                  <span
                    className="font-mono text-[0.625rem] font-semibold"
                    style={{ color: meta.colorVar }}
                  >
                    {meta.code}
                  </span>
                  <span>{meta.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              {ENVIRONMENTS.map((env) => {
                const meta = ENV_META[env];
                const active = environment === env;
                return (
                  <button
                    key={env}
                    type="button"
                    data-testid={`env-select-${env}`}
                    onClick={() => setEnvironment(env)}
                    style={
                      active
                        ? { borderColor: meta.colorVar, color: meta.colorVar }
                        : undefined
                    }
                    className={`h-6 rounded-[var(--radius-sm)] border px-1.5 font-mono text-[0.625rem] cursor-pointer ${
                      active
                        ? "bg-[var(--bg-elevated)] font-semibold"
                        : "border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>

            <label className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[0.6875rem] text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={readOnly}
                onChange={(e) => setReadOnly(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <Lock className="h-3 w-3 text-[var(--text-muted)]" />
              <span>Read-Only</span>
            </label>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex gap-1 border-b border-[var(--border-subtle)] pb-2">
          {(
            [
              ["general", "General"],
              ["tls", "TLS / SSL"],
              ["ssh", "SSH Tunnel"],
              ["options", "Options"],
            ] as const
          ).map(([id, label]) => (
            <Button
              key={id}
              variant={tab === id ? "primary" : "ghost"}
              size="xs"
              onClick={() => setTab(id)}
            >
              {id === "tls" && <Shield className="h-3 w-3" />}
              {id === "ssh" && <Terminal className="h-3 w-3" />}
              {label}
            </Button>
          ))}
        </div>

        {/* Tab bodies */}
        {tab === "general" && (
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Connection Name
              </span>
              <Input
                aria-label="Connection Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. prod-postgres-read"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Folder
              </span>
              <select
                aria-label="Folder"
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                <option value="">Root (No folder)</option>
                {(() => {
                  const byId = new Map(folders.map((f) => [f.id, f]));
                  const formatPath = (folder: (typeof folders)[number]) => {
                    const parts: string[] = [folder.name];
                    let curr = folder.parent_id
                      ? byId.get(folder.parent_id)
                      : undefined;
                    const seen = new Set([folder.id]);
                    while (curr && !seen.has(curr.id)) {
                      seen.add(curr.id);
                      parts.unshift(curr.name);
                      curr = curr.parent_id ? byId.get(curr.parent_id) : undefined;
                    }
                    return parts.join(" / ");
                  };
                  return [...folders]
                    .map((f) => ({ id: f.id, label: formatPath(f) }))
                    .sort((a, b) => a.label.localeCompare(b.label))
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ));
                })()}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Host
              </span>
              <Input
                aria-label="Host"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className="font-mono"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Port
              </span>
              <Input
                aria-label="Port"
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="tabular-nums font-mono"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                {engine === "redis" ? "Database Index (0–15)" : "Database"}
              </span>
              <Input
                aria-label="Database"
                value={databaseName}
                onChange={(e) => setDatabaseName(e.target.value)}
                placeholder={engine === "redis" ? "0" : "postgres"}
                className="font-mono"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Username
              </span>
              <Input
                aria-label="Username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="font-mono"
              />
            </label>

            <label className="col-span-2 flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Password
              </span>
              <div className="relative flex items-center">
                <Input
                  aria-label="Password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    initialConnection?.secret_ref
                      ? "Stored securely (leave blank to keep existing)"
                      : "Enter database password"
                  }
                  className="pr-8 font-mono"
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </label>
          </div>
        )}

        {tab === "tls" && (
          <div className="space-y-3">
            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                TLS / SSL Mode (pure-Rust rustls)
              </span>
              <select
                aria-label="TLS Mode"
                value={tlsMode}
                onChange={(e) => setTlsMode(e.target.value as TlsMode)}
                className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                {TLS_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Custom CA Certificate Path (PEM)
              </span>
              <Input
                aria-label="CA Certificate Path"
                value={caCertPath}
                onChange={(e) => setCaCertPath(e.target.value)}
                placeholder="/path/to/ca-cert.pem"
                className="font-mono"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                mTLS Client Certificate Path (PEM)
              </span>
              <Input
                aria-label="Client Certificate Path"
                value={clientCertPath}
                onChange={(e) => setClientCertPath(e.target.value)}
                placeholder="/path/to/client-cert.pem"
                className="font-mono"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                mTLS Client Private Key (PEM — stored in SecretStore)
              </span>
              <textarea
                aria-label="Client Private Key PEM"
                rows={3}
                value={tlsClientKey}
                onChange={(e) => setTlsClientKey(e.target.value)}
                placeholder={
                  initialConnection?.tls.has_client_key
                    ? "Client key stored securely (leave blank to keep existing)"
                    : "-----BEGIN PRIVATE KEY-----"
                }
                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[0.6875rem] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </label>
          </div>
        )}

        {tab === "ssh" && (
          <div className="space-y-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={sshEnabled}
                onChange={(e) => setSshEnabled(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Enable native Rust SSH tunnel (russh)</span>
            </label>

            {sshEnabled && (
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                    Bastion Host
                  </span>
                  <Input
                    aria-label="SSH Host"
                    value={sshHost}
                    onChange={(e) => setSshHost(e.target.value)}
                    placeholder="bastion.example.com"
                    className="font-mono"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                    SSH Port
                  </span>
                  <Input
                    aria-label="SSH Port"
                    type="number"
                    value={sshPort}
                    onChange={(e) => setSshPort(Number(e.target.value))}
                    className="tabular-nums font-mono"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                    SSH Username
                  </span>
                  <Input
                    aria-label="SSH Username"
                    value={sshUsername}
                    onChange={(e) => setSshUsername(e.target.value)}
                    className="font-mono"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                    Authentication Method
                  </span>
                  <select
                    aria-label="SSH Auth Method"
                    value={sshAuthMethod}
                    onChange={(e) =>
                      setSshAuthMethod(e.target.value as SshAuthMethod)
                    }
                    className="h-7 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="password">Password</option>
                    <option value="private_key">Private Key</option>
                    <option value="agent">SSH Agent</option>
                  </select>
                </label>

                {sshAuthMethod === "password" && (
                  <label className="col-span-2 flex flex-col gap-1">
                    <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                      SSH Password
                    </span>
                    <Input
                      aria-label="SSH Password"
                      type="password"
                      value={sshPassword}
                      onChange={(e) => setSshPassword(e.target.value)}
                      className="font-mono"
                    />
                  </label>
                )}

                {sshAuthMethod === "private_key" && (
                  <>
                    <label className="flex flex-col gap-1">
                      <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                        Private Key Path
                      </span>
                      <Input
                        aria-label="SSH Private Key Path"
                        value={sshPrivateKeyPath}
                        onChange={(e) => setSshPrivateKeyPath(e.target.value)}
                        placeholder="~/.ssh/id_ed25519"
                        className="font-mono"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                        Key Passphrase
                      </span>
                      <Input
                        aria-label="SSH Key Passphrase"
                        type="password"
                        value={sshPassphrase}
                        onChange={(e) => setSshPassphrase(e.target.value)}
                        className="font-mono"
                      />
                    </label>
                    <label className="col-span-2 flex flex-col gap-1">
                      <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                        Inline Private Key PEM (optional)
                      </span>
                      <textarea
                        aria-label="SSH Private Key PEM"
                        rows={3}
                        value={sshPrivateKey}
                        onChange={(e) => setSshPrivateKey(e.target.value)}
                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 font-mono text-[0.6875rem] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                      />
                    </label>
                  </>
                )}

                <label className="col-span-2 flex flex-col gap-1">
                  <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                    Expected Host Key Fingerprint (SHA-256)
                  </span>
                  <Input
                    aria-label="SSH Host Key Fingerprint"
                    value={sshFingerprint}
                    onChange={(e) => setSshFingerprint(e.target.value)}
                    placeholder="Optional SHA256:... pin"
                    className="font-mono"
                  />
                </label>
              </div>
            )}
          </div>
        )}

        {tab === "options" && (
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                Explorer Page Size Override
              </span>
              <Input
                aria-label="Explorer Page Size Override"
                type="number"
                value={explorerLimit}
                onChange={(e) => setExplorerLimit(e.target.value)}
                placeholder="Default (500)"
                className="tabular-nums font-mono"
              />
            </label>

            {engine === "redis" && (
              <label className="flex flex-col gap-1">
                <span className="text-[0.6875rem] text-[var(--text-secondary)]">
                  Redis Key Delimiter
                </span>
                <Input
                  aria-label="Redis Key Delimiter"
                  value={redisDelimiter}
                  onChange={(e) => setRedisDelimiter(e.target.value)}
                  className="font-mono"
                />
              </label>
            )}
          </div>
        )}

        {/* Test Connection Status Banner */}
        {testResult && (
          <div
            data-testid="connection-test-success"
            className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--status-success)] bg-[var(--status-success-soft)] px-3 py-2 text-xs text-[var(--status-success)]"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span className="tabular-nums font-mono">
              {testResult.server_version} · {testResult.latency_ms} ms
              {testResult.tls_active ? " · TLS" : ""}
              {testResult.ssh_tunnel_active ? " · SSH" : ""}
            </span>
          </div>
        )}

        {testError && (
          <div
            data-testid="connection-test-error"
            className="flex items-center gap-2 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-[var(--status-danger)]"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{testError}</span>
          </div>
        )}
      </div>
    </ResizableDialog>
  );
}
