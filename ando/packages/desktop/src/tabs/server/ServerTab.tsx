import { useEffect, useRef, type ReactNode } from 'react';
import type { AuthStatus, ServerStatus } from '@ando/protocol';
import type { ActionContext } from '../../actions/registry.js';
import { Disconnected, missingCli } from '../../components/Disconnected.js';
import type { TabProps } from '../types.js';
import { ActionButton, Field } from '../small-shared.js';
import { AppSettings } from './AppSettings.js';
import { ConfigForm } from './ConfigForm.js';
import { LogTail } from './LogTail.js';

/** Uptime as its two largest units: `45s`, `12m 5s`, `1h 2m`, `3d 4h`. */
export function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

/** One titled section of the tab: a 26px header (title, a dim line, buttons on the right), then its body. */
function Section({ title, meta, actions, children }: { title: string; meta?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="server-section" aria-label={title}>
      <div className="server-section__head">
        <h3 className="server-section__title">{title}</h3>
        {meta !== undefined && <span className="server-section__meta dim">{meta}</span>}
        {actions !== undefined && <span className="server-section__actions">{actions}</span>}
      </div>
      <div className="server-section__body">{children}</div>
    </section>
  );
}

const loading = <div className="dim">loading…</div>;

/** A Phase 3 feature the running supervisor lacks (spec §11.2): the `E_PROTOCOL_VERSION` reason and Restart. */
function Unavailable({ reason, ctx }: { reason: string; ctx: ActionContext }) {
  return (
    <div className="server-unavailable">
      <span className="server-unavailable__reason">{reason}</span>
      <ActionButton id="server.restart" ctx={ctx} label="Restart supervisor" />
    </div>
  );
}

function StatusRows({ status }: { status: ServerStatus }) {
  return (
    <>
      <Field label="pid">{status.pid}</Field>
      <Field label="version">{status.version}</Field>
      <Field label="protocol">{status.protocol}</Field>
      <Field label="home">
        <span className="mono">{status.home}</span>
      </Field>
      <Field label="live sessions">{status.live_sessions}</Field>
      <Field label="uptime">{formatUptime(status.uptime_s)}</Field>
      <Field label="clients">{status.clients}</Field>
      <Field label="harnesses">{status.harnesses.join(', ')}</Field>
    </>
  );
}

const orDash = (v: string | null): string => v ?? '—';

/** `auth.status` for the default harness; its instructions are what `ando auth setup` prints. */
function AuthRows({ auth }: { auth: AuthStatus }) {
  return (
    <>
      <Field label="status">
        <span className={auth.logged_in ? 'state-running' : 'state-failed'}>{auth.logged_in ? 'logged in ✓' : 'not logged in ✗'}</span>
      </Field>
      <Field label="source">{auth.source}</Field>
      <Field label="account">{orDash(auth.account)}</Field>
      <Field label="plan">{orDash(auth.plan)}</Field>
      <Field label="expires">{orDash(auth.expires_at)}</Field>
      <div className="small-sub">auth setup</div>
      <pre className="server-auth__setup mono" aria-label="auth setup">
        {auth.instructions}
      </pre>
    </>
  );
}

/**
 * The Server tab (spec §4.4, §11.2, §11.4), full width: **Status** (the `server.status` rows; `Refresh`,
 * `Restart supervisor`, `Stop supervisor`; while not connected the Disconnected view with `Start supervisor`),
 * **Auth**, **Config** (the inline config form), **Log** (the tail) and **App** (the app's own settings). Config and
 * Log show the `E_PROTOCOL_VERSION` reason and Restart on a supervisor that predates them. Each (re)connection while
 * the tab shows reloads auth, config and log (opening the tab loads them through `model.setTab`).
 */
export function ServerTab(props: TabProps) {
  const { snapshot, model, ui, platform } = props;
  const ctx = props.ctx();
  const connected = snapshot.connection.status === 'connected';
  const { status, auth, config, log } = snapshot.server;

  const was = useRef(connected);
  useEffect(() => {
    const before = was.current;
    was.current = connected;
    if (before || !connected) return;
    void model.loadAuth();
    void model.loadConfig();
    void model.loadLog();
  }, [connected, model]);

  return (
    <div className="server-tab" data-focus="detail" tabIndex={-1}>
      <Section
        title="Status"
        {...(connected
          ? {
              actions: (
                <>
                  <ActionButton id="server.refresh" ctx={ctx} label="Refresh" />
                  <ActionButton id="server.restart" ctx={ctx} label="Restart supervisor" />
                  <ActionButton id="server.stop" ctx={ctx} label="Stop supervisor" danger />
                </>
              ),
            }
          : {})}
      >
        {connected ? (
          status === null ? (
            loading
          ) : (
            <StatusRows status={status} />
          )
        ) : (
          <Disconnected
            connection={snapshot.connection}
            prerequisite={missingCli(snapshot.connection)}
            onStart={() => void model.startSupervisor()}
            onReconnect={() => void model.reconnect()}
          />
        )}
      </Section>

      {connected && (
        <>
          <Section title="Auth" {...(auth === null ? {} : { meta: auth.runtime })}>
            {auth === null ? loading : <AuthRows auth={auth} />}
          </Section>
          <Section title="Config" {...(config === null ? {} : { meta: <span className="mono">{config.path}</span> })}>
            {snapshot.unavailable.config !== undefined ? (
              <Unavailable reason={snapshot.unavailable.config} ctx={ctx} />
            ) : config === null ? (
              loading
            ) : (
              <ConfigForm config={config} harnesses={status?.harnesses ?? []} model={model} ctx={ctx} platform={platform} />
            )}
          </Section>
          <Section title="Log">
            {snapshot.unavailable.log !== undefined ? <Unavailable reason={snapshot.unavailable.log} ctx={ctx} /> : <LogTail log={log} model={model} ctx={ctx} />}
          </Section>
        </>
      )}

      <Section title="App">
        <AppSettings home={snapshot.home} model={model} ui={ui} />
      </Section>
    </div>
  );
}
