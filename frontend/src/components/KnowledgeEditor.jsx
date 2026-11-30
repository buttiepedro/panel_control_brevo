import React, { useEffect, useMemo, useState } from 'react';
import Modal from './Modal';
import {
  fetchKnowledge, createKnowledge, updateKnowledge, deleteKnowledge, reorderKnowledge,
} from '../lib/api';

// Configuración de cada lista editable.
export const KNOWLEDGE = {
  faqs: {
    title: 'Preguntas frecuentes',
    description: 'El asistente de FAQs responde solo con estas preguntas activas, en este orden.',
    addLabel: 'Agregar pregunta',
    emptyText: 'Todavía no hay preguntas frecuentes.',
    searchable: true,
    fields: [
      { key: 'question', label: 'Pregunta', multiline: false, required: true },
      { key: 'answer', label: 'Respuesta', multiline: true, required: true, help: 'Si incluye un link, el bot lo copia tal cual.' },
    ],
    hasActive: true,
    summary: (item) => item.question,
    detail: (item) => item.answer,
    blank: { question: '', answer: '', active: true },
    deleteLabel: 'esta pregunta',
  },
  catalogs: {
    title: 'Catálogos',
    description: 'Links que el bot envía cuando el cliente pide un catálogo de una categoría.',
    addLabel: 'Agregar catálogo',
    emptyText: 'Todavía no hay catálogos.',
    searchable: false,
    fields: [
      { key: 'nombre', label: 'Nombre', required: true },
      { key: 'link', label: 'Link', required: true, placeholder: 'https://drive.google.com/…', help: 'Los links de Google Drive se envían como descarga directa.' },
      { key: 'descripcion', label: 'Descripción', help: 'Qué productos incluye; el bot la usa para elegir el catálogo correcto.' },
    ],
    hasActive: false,
    summary: (item) => item.nombre,
    detail: (item) => item.descripcion || item.link,
    blank: { nombre: '', link: '', descripcion: '' },
    deleteLabel: 'este catálogo',
  },
};

function ItemForm({ config, initial, onCancel, onSave, saving, error }) {
  const [draft, setDraft] = useState(initial);
  const missing = config.fields.some((f) => f.required && !String(draft[f.key] || '').trim());

  return (
    <div className="knowledge-form" role="group" aria-label="Edición">
      {config.fields.map((field) => {
        const id = `kn-${field.key}-${initial._id || 'new'}`;
        const Tag = field.multiline ? 'textarea' : 'input';
        return (
          <div key={field.key} className="settings-field">
            <label className="settings-label" htmlFor={id}>{field.label}{field.required ? ' *' : ''}</label>
            <Tag
              id={id}
              className={`settings-input${field.multiline ? ' settings-textarea' : ''}`}
              rows={field.multiline ? 4 : undefined}
              value={draft[field.key] || ''}
              placeholder={field.placeholder}
              onChange={(event) => setDraft((d) => ({ ...d, [field.key]: event.target.value }))}
            />
            {field.help && <p className="settings-help">{field.help}</p>}
          </div>
        );
      })}
      {config.hasActive && (
        <label className="settings-switch">
          <input
            type="checkbox"
            checked={draft.active !== false}
            onChange={(event) => setDraft((d) => ({ ...d, active: event.target.checked }))}
          />
          <span>{draft.active !== false ? 'Activa: el bot la usa' : 'Inactiva: el bot la ignora'}</span>
        </label>
      )}
      {error && <p className="settings-error" role="alert">{error}</p>}
      <div className="knowledge-form-actions">
        <button type="button" className="header-btn" onClick={onCancel} disabled={saving}>Cancelar</button>
        <button type="button" className="settings-save-btn" disabled={saving || missing} onClick={() => onSave(draft)}>
          {saving ? 'Guardando…' : 'Guardar'}
        </button>
      </div>
    </div>
  );
}

export default function KnowledgeEditor({ resource, password, onToast }) {
  const config = KNOWLEDGE[resource];
  const [items, setItems] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [editing, setEditing] = useState(null); // id | 'new' | null
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [query, setQuery] = useState('');

  async function load() {
    setLoadError('');
    try {
      setItems(await fetchKnowledge(resource, password));
    } catch (error) {
      setLoadError(error.message || 'No se pudo cargar.');
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource, password]);

  const visible = useMemo(() => {
    if (!items) return [];
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => config.fields.some((f) => String(item[f.key] || '').toLowerCase().includes(q)));
  }, [items, query, config]);

  async function save(draft) {
    setSaving(true);
    setFormError('');
    try {
      const payload = {};
      for (const f of config.fields) payload[f.key] = draft[f.key] || '';
      if (config.hasActive) payload.active = draft.active !== false;
      if (editing === 'new') await createKnowledge(resource, payload, password);
      else await updateKnowledge(resource, editing, payload, password);
      setEditing(null);
      await load();
      onToast('Guardado', 'success');
    } catch (error) {
      setFormError(error.message || 'No se pudo guardar.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(item) {
    try {
      await updateKnowledge(resource, item._id, { active: item.active === false }, password);
      await load();
    } catch (error) {
      onToast(error.message || 'No se pudo actualizar', 'error');
    }
  }

  async function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    setItems(next);
    try {
      setItems(await reorderKnowledge(resource, next.map((i) => i._id), password));
    } catch (error) {
      onToast(error.message || 'No se pudo reordenar', 'error');
      load();
    }
  }

  async function confirmDelete() {
    setSaving(true);
    try {
      await deleteKnowledge(resource, deleteTarget._id, password);
      setDeleteTarget(null);
      await load();
      onToast('Eliminado', 'success');
    } catch (error) {
      onToast(error.message || 'No se pudo eliminar', 'error');
    } finally {
      setSaving(false);
    }
  }

  const activeCount = items ? items.filter((i) => i.active !== false).length : 0;

  return (
    <section className="settings-card" aria-labelledby={`kn-${resource}`}>
      <header className="knowledge-header">
        <div>
          <h3 id={`kn-${resource}`} className="settings-card-title">
            {config.title}
            {items && (
              <span className="knowledge-count">
                {config.hasActive ? `${activeCount} activas de ${items.length}` : items.length}
              </span>
            )}
          </h3>
          <p className="settings-muted">{config.description}</p>
        </div>
        <button
          type="button"
          className="header-btn"
          onClick={() => { setEditing('new'); setFormError(''); }}
          disabled={editing === 'new'}
        >
          {config.addLabel}
        </button>
      </header>

      {loadError && (
        <div className="settings-error" role="alert">
          {loadError} <button type="button" className="header-btn" onClick={load}>Reintentar</button>
        </div>
      )}
      {!items && !loadError && <p className="settings-muted">Cargando…</p>}

      {editing === 'new' && (
        <div className="knowledge-item is-editing">
          <ItemForm
            config={config}
            initial={config.blank}
            onCancel={() => setEditing(null)}
            onSave={save}
            saving={saving}
            error={formError}
          />
        </div>
      )}

      {items && config.searchable && items.length > 6 && (
        <input
          className="settings-input knowledge-search"
          type="search"
          placeholder="Buscar…"
          aria-label={`Buscar en ${config.title}`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}

      {items && !items.length && editing !== 'new' && <p className="settings-muted">{config.emptyText}</p>}
      {items && items.length > 0 && !visible.length && <p className="settings-muted">Sin resultados.</p>}

      <ul className="knowledge-list">
        {visible.map((item) => {
          const index = items.indexOf(item);
          const inactive = config.hasActive && item.active === false;
          if (editing === item._id) {
            return (
              <li key={item._id} className="knowledge-item is-editing">
                <ItemForm
                  config={config}
                  initial={item}
                  onCancel={() => setEditing(null)}
                  onSave={save}
                  saving={saving}
                  error={formError}
                />
              </li>
            );
          }
          return (
            <li key={item._id} className={`knowledge-item${inactive ? ' is-inactive' : ''}`}>
              <div className="knowledge-text">
                <span className="knowledge-summary">
                  {config.summary(item)}
                  {inactive && <span className="knowledge-badge">Inactiva</span>}
                </span>
                <span className="knowledge-detail">{config.detail(item)}</span>
              </div>
              <div className="knowledge-actions">
                {!query && (
                  <>
                    <button type="button" className="header-btn knowledge-icon" onClick={() => move(index, -1)} disabled={index === 0} aria-label="Subir">↑</button>
                    <button type="button" className="header-btn knowledge-icon" onClick={() => move(index, 1)} disabled={index === items.length - 1} aria-label="Bajar">↓</button>
                  </>
                )}
                {config.hasActive && (
                  <button type="button" className="header-btn" onClick={() => toggleActive(item)}>
                    {inactive ? 'Activar' : 'Desactivar'}
                  </button>
                )}
                <button type="button" className="header-btn" onClick={() => { setEditing(item._id); setFormError(''); }}>Editar</button>
                <button type="button" className="header-btn danger" onClick={() => setDeleteTarget(item)}>Eliminar</button>
              </div>
            </li>
          );
        })}
      </ul>

      {deleteTarget && (
        <Modal title={`¿Eliminar ${config.deleteLabel}?`} describedBy={`kn-del-${resource}`} onClose={() => !saving && setDeleteTarget(null)}>
          <p id={`kn-del-${resource}`}>
            Vas a eliminar <strong>{config.summary(deleteTarget)}</strong>. El bot deja de usarla en el próximo mensaje.
            {config.hasActive && ' Si solo querés pausarla, usá Desactivar.'}
          </p>
          <div className="confirm-actions" aria-busy={saving}>
            <button type="button" className="header-btn" onClick={() => setDeleteTarget(null)} disabled={saving}>Cancelar</button>
            <button type="button" className="confirm-delete-btn" onClick={confirmDelete} disabled={saving}>
              {saving ? 'Eliminando…' : 'Eliminar'}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
