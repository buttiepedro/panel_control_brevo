import React, { useEffect, useMemo, useRef, useState } from 'react';
import Modal from './Modal';
import KnowledgeEditor from './KnowledgeEditor';
import { fetchSettings, saveSettings } from '../lib/api';

const MODE_LABELS = { off: 'Apagado', shadow: 'Sombra', live: 'Activo' };

const STORES = [
  { key: 'postgres', label: 'Postgres', env: 'BOT_POSTGRES_URL', use: 'Catálogo, precios y memoria del asesor' },
  { key: 'redis', label: 'Redis', env: 'REDIS_URL', use: 'Espera de mensajes e historial tras un asesor' },
];

function searchIndexState(state) {
  if (!state || !state.configured) return { className: 'is-missing', text: 'Sin Postgres' };
  if (state.ok) {
    const when = state.actualizado
      ? new Date(state.actualizado).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })
      : '';
    return { className: 'is-ok', text: `${state.productos} productos${when ? ` · ${when}` : ''}` };
  }
  return { className: 'is-missing', text: state.error ? `Sin generar (${state.error})` : 'Sin generar' };
}

function storeState(state) {
  if (!state || !state.configured) return { className: 'is-missing', text: 'Sin configurar' };
  if (state.ok) return { className: 'is-ok', text: 'Conectada' };
  return { className: 'is-error', text: `Sin conexión${state.error ? `: ${state.error}` : ''}` };
}

function StoresCard({ stores }) {
  return (
    <section className="settings-card" aria-labelledby="group-stores">
      <header>
        <h3 id="group-stores" className="settings-card-title">Bases de datos</h3>
        <p className="settings-muted">
          Se configuran en las variables del servidor (Railway), no desde este panel.
        </p>
      </header>
      <ul className="settings-stores">
        {STORES.map((store) => {
          const state = storeState(stores && stores[store.key]);
          return (
            <li key={store.key}>
              <div>
                <span className="settings-label">{store.label}</span>
                <p className="settings-help">{store.use} · <code>{store.env}</code></p>
              </div>
              <span className={`settings-store-state ${state.className}`}>{state.text}</span>
            </li>
          );
        })}
        <li>
          <div>
            <span className="settings-label">Índice del buscador</span>
            <p className="settings-help">Productos que el asesor puede encontrar en modo buscador · se actualiza con el sync</p>
          </div>
          {(() => {
            const state = searchIndexState(stores && stores.buscador);
            return <span className={`settings-store-state ${state.className}`}>{state.text}</span>;
          })()}
        </li>
      </ul>
    </section>
  );
}

function formatDate(value) {
  if (!value) return 'Nunca';
  return new Date(value).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
}

function toInputValue(field, value) {
  if (field.type === 'list') return Array.isArray(value) ? value.join(', ') : value || '';
  if (value === null || value === undefined) return '';
  return value;
}

function SecretField({ field, stored, draft, onChange, id, describedBy }) {
  const removing = draft === null;
  const configured = stored && stored.configured;
  const placeholder = configured
    ? `Configurada${stored.hint ? ` (${stored.hint})` : ''} · escribí para reemplazarla`
    : 'Sin configurar';

  return (
    <div className="settings-secret">
      <input
        id={id}
        className="settings-input"
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        value={removing ? '' : draft || ''}
        placeholder={removing ? 'Se quitará al guardar' : placeholder}
        disabled={removing}
        aria-describedby={describedBy}
        onChange={(event) => onChange(field.key, event.target.value)}
      />
      {configured && (
        <button
          type="button"
          className="header-btn"
          onClick={() => onChange(field.key, removing ? undefined : null)}
        >
          {removing ? 'Deshacer' : 'Quitar'}
        </button>
      )}
    </div>
  );
}

function Field({ field, stored, draft, onChange }) {
  const id = `setting-${field.key}`;
  const helpId = field.help ? `${id}-help` : undefined;
  const dirty = draft !== undefined;
  const value = dirty ? draft : stored;

  let control;
  if (field.type === 'secret') {
    control = <SecretField field={field} stored={stored} draft={draft} onChange={onChange} id={id} describedBy={helpId} />;
  } else if (field.type === 'boolean') {
    control = (
      <label className="settings-switch" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={Boolean(value)}
          aria-describedby={helpId}
          onChange={(event) => onChange(field.key, event.target.checked)}
        />
        <span>{value ? 'Activada' : 'Desactivada'}</span>
      </label>
    );
  } else if (field.type === 'select') {
    control = (
      <select
        id={id}
        className="settings-input"
        value={value}
        aria-describedby={helpId}
        onChange={(event) => onChange(field.key, event.target.value)}
      >
        {field.options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  } else {
    control = (
      <input
        id={id}
        className="settings-input"
        type={field.type === 'number' ? 'number' : 'text'}
        inputMode={field.type === 'number' ? 'numeric' : undefined}
        min={field.min}
        max={field.max}
        spellCheck={false}
        value={toInputValue(field, value)}
        placeholder={field.type === 'url' ? 'https://…' : undefined}
        aria-describedby={helpId}
        onChange={(event) => onChange(field.key, event.target.value)}
      />
    );
  }

  return (
    <div className={`settings-field${dirty ? ' is-dirty' : ''}`}>
      {field.type === 'boolean' ? (
        <span className="settings-label">{field.label}</span>
      ) : (
        <label className="settings-label" htmlFor={id}>{field.label}</label>
      )}
      {control}
      {field.help && <p id={helpId} className="settings-help">{field.help}</p>}
    </div>
  );
}

// Convierte el borrador del formulario al formato que espera la API.
function buildPayload(fields, draft) {
  const payload = {};
  for (const field of fields) {
    if (!(field.key in draft)) continue;
    let value = draft[field.key];
    if (field.type === 'number' && value !== null) value = value === '' ? NaN : Number(value);
    if (field.type === 'list' && typeof value === 'string') value = value.split(',').map((s) => s.trim()).filter(Boolean);
    payload[field.key] = value;
  }
  return payload;
}

export default function SettingsPage({ password, onDirtyChange, onToast }) {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmLive, setConfirmLive] = useState(false);
  const savingRef = useRef(false);

  const dirtyCount = Object.keys(draft).length;

  useEffect(() => {
    onDirtyChange(dirtyCount > 0);
  }, [dirtyCount, onDirtyChange]);

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      setData(await fetchSettings(password));
    } catch (error) {
      setLoadError(error.message || 'No se pudo cargar la configuración.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [password]);

  const fieldsByGroup = useMemo(() => {
    if (!data) return [];
    return data.groups.map((group) => ({
      ...group,
      fields: data.fields.filter((field) => field.group === group.id),
    }));
  }, [data]);

  function handleChange(key, value) {
    setSaveError('');
    setDraft((prev) => {
      const next = { ...prev };
      const field = data.fields.find((f) => f.key === key);
      const stored = data.values[key];
      const same = field.type === 'list'
        ? toInputValue(field, stored) === toInputValue(field, value)
        : field.type !== 'secret' && String(stored) === String(value);
      if (value === undefined || same || (field.type === 'secret' && value === '')) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  async function submit() {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    try {
      const result = await saveSettings(buildPayload(data.fields, draft), password);
      setData(result);
      setDraft({});
      setConfirmLive(false);
      onToast(result.changed && result.changed.length ? 'Configuración guardada y aplicada' : 'No había cambios para guardar', 'success');
    } catch (error) {
      setSaveError(error.message || 'No se pudo guardar la configuración.');
      setConfirmLive(false);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function handleSave(event) {
    event.preventDefault();
    if (!dirtyCount) return;
    if (draft.mode === 'live' && data.values.mode !== 'live') {
      setConfirmLive(true);
      return;
    }
    submit();
  }

  if (loading && !data) {
    return <div className="settings-page"><p className="settings-muted">Cargando configuración…</p></div>;
  }

  if (loadError && !data) {
    return (
      <div className="refresh-error" role="alert">
        <div>
          <strong>No se pudo cargar la configuración.</strong>
          <p>{loadError}</p>
        </div>
        <button type="button" className="header-btn" onClick={load}>Reintentar</button>
      </div>
    );
  }

  const mode = data.values.mode;

  return (
    <form className="settings-page" onSubmit={handleSave} noValidate>
      <div className="settings-intro">
        <div>
          <h2>Configuración del bot</h2>
          <p className="settings-muted">
            Los cambios se aplican al guardar, sin reiniciar el servidor. Las claves no se muestran:
            dejá el campo vacío para conservarlas.
          </p>
        </div>
        <div className="settings-status">
          <span className={`settings-mode settings-mode-${mode}`}>Bot: {MODE_LABELS[mode] || mode}</span>
          <span className="settings-muted">Última modificación: {formatDate(data.updatedAt)}</span>
        </div>
      </div>

      <StoresCard stores={data.stores} />

      {fieldsByGroup.map((group) => {
        const extra = group.id === 'business' ? (
          <React.Fragment key="knowledge">
            <KnowledgeEditor resource="faqs" password={password} onToast={onToast} />
            <KnowledgeEditor resource="catalogs" password={password} onToast={onToast} />
          </React.Fragment>
        ) : null;
        const content = (
          <div className="settings-grid">
            {group.fields.map((field) => (
              <Field
                key={field.key}
                field={field}
                stored={data.values[field.key]}
                draft={draft[field.key]}
                onChange={handleChange}
              />
            ))}
          </div>
        );
        if (group.id === 'advanced') {
          return (
            <details key={group.id} className="settings-card">
              <summary>
                <span className="settings-card-title">{group.label}</span>
                <span className="settings-muted">{group.description}</span>
              </summary>
              {content}
            </details>
          );
        }
        return (
          <React.Fragment key={group.id}>
            <section className="settings-card" aria-labelledby={`group-${group.id}`}>
              <header>
                <h3 id={`group-${group.id}`} className="settings-card-title">{group.label}</h3>
                <p className="settings-muted">{group.description}</p>
              </header>
              {content}
            </section>
            {extra}
          </React.Fragment>
        );
      })}

      {(dirtyCount > 0 || saveError) && (
      <div className="settings-savebar" aria-live="polite">
        {saveError && <p className="settings-error" role="alert">{saveError}</p>}
        <span className="settings-muted">
          {dirtyCount === 1 ? '1 cambio sin guardar' : `${dirtyCount} cambios sin guardar`}
        </span>
        <div className="settings-savebar-actions">
          <button type="button" className="header-btn" disabled={!dirtyCount || saving} onClick={() => { setDraft({}); setSaveError(''); }}>
            Descartar
          </button>
          <button type="submit" className="settings-save-btn" disabled={!dirtyCount || saving}>
            {saving ? 'Guardando…' : 'Guardar cambios'}
          </button>
        </div>
      </div>
      )}

      {confirmLive && (
        <Modal title="¿Activar el bot?" describedBy="confirm-live-description" onClose={() => !saving && setConfirmLive(false)}>
          <p id="confirm-live-description">
            En modo <strong>Activo</strong> el bot responde a los clientes por WhatsApp y deriva a ventas.
            Si el flujo de n8n sigue encendido, los clientes van a recibir respuestas duplicadas.
          </p>
          <div className="confirm-actions" aria-busy={saving}>
            <button type="button" className="header-btn" onClick={() => setConfirmLive(false)} disabled={saving}>
              Cancelar
            </button>
            <button type="button" className="settings-save-btn" onClick={submit} disabled={saving}>
              {saving ? 'Guardando…' : 'Activar y guardar'}
            </button>
          </div>
        </Modal>
      )}
    </form>
  );
}
