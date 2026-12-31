import { useEffect, useRef, useState } from 'react';

/* v11.4.7 in-app confirm/prompt dialogs.
   Native browser dialogs are auto-cancelled by automated browsers, which
   blocked the Manager from activating house ads, commenting on tasks,
   removing duplicates etc. These promise-based replacements render a
   Telnexa-styled modal instead: confirmDialog(msg) -> Promise<boolean>,
   promptDialog(msg, defaultValue?) -> Promise<string|null> (null = cancel,
   exactly like the native prompt). Mount <ConfirmDialogHost/> once at the
   app root (main.jsx). Calls queue, so two dialogs never overlap. */

const queue = [];
let listener = null;

function enqueue(item) {
  return new Promise((resolve) => {
    queue.push({ ...item, resolve });
    if (listener) listener();
  });
}

const DANGER_WORDS = /\b(delete|ban|revoke|remove|permanently|destroy|wipe)\b/i;

export function confirmDialog(message, options = {}) {
  return enqueue({
    kind: 'confirm',
    message: String(message ?? ''),
    danger: options.danger ?? DANGER_WORDS.test(String(message ?? '')),
    confirmLabel: options.confirmLabel || 'OK',
    cancelLabel: options.cancelLabel || 'Cancel',
  });
}

export function promptDialog(message, defaultValue = '', options = {}) {
  const opts = (defaultValue && typeof defaultValue === 'object') ? defaultValue : options;
  const initial = (defaultValue && typeof defaultValue === 'object') ? (opts.defaultValue || '') : (defaultValue || '');
  return enqueue({
    kind: 'prompt',
    message: String(message ?? ''),
    danger: !!opts.danger,
    defaultValue: String(initial),
    placeholder: opts.placeholder || '',
    confirmLabel: opts.confirmLabel || 'OK',
    cancelLabel: opts.cancelLabel || 'Cancel',
  });
}

export function ConfirmDialogHost() {
  const [current, setCurrent] = useState(null);
  const [value, setValue] = useState('');
  const confirmRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    const pump = () => setCurrent((cur) => cur || queue[0] || null);
    listener = pump;
    pump();
    return () => { if (listener === pump) listener = null; };
  }, []);

  useEffect(() => {
    if (!current) return undefined;
    setValue(current.kind === 'prompt' ? current.defaultValue : '');
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = setTimeout(() => {
      if (current.kind === 'prompt') { inputRef.current?.focus(); inputRef.current?.select(); }
      else confirmRef.current?.focus();
    }, 30);
    return () => { document.body.style.overflow = prevOverflow; clearTimeout(t); };
  }, [current]);

  if (!current) return null;

  const settle = (result) => {
    const item = queue.shift();
    setCurrent(queue[0] || null);
    if (item) item.resolve(result);
  };
  const cancel = () => settle(current.kind === 'prompt' ? null : false);
  const accept = () => settle(current.kind === 'prompt' ? value : true);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter') { e.preventDefault(); accept(); }
  };

  return (
    <div className="tnx-dialog-backdrop" onMouseDown={cancel} onKeyDown={onKeyDown}>
      <div
        className={`tnx-dialog${current.danger ? ' tnx-dialog--danger' : ''}`}
        role="alertdialog"
        aria-modal="true"
        aria-label={current.message}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <p className="tnx-dialog-msg">{current.message}</p>
        {current.kind === 'prompt' && (
          <input
            ref={inputRef}
            className="tnx-dialog-input"
            value={value}
            placeholder={current.placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onKeyDown}
          />
        )}
        <div className="tnx-dialog-actions">
          <button type="button" className="tnx-dialog-btn tnx-dialog-btn--cancel" onClick={cancel}>
            {current.cancelLabel}
          </button>
          <button
            type="button"
            ref={confirmRef}
            className={`tnx-dialog-btn tnx-dialog-btn--confirm${current.danger ? ' is-danger' : ''}`}
            onClick={accept}
          >
            {current.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
