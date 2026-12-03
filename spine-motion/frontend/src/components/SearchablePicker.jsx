import React, { useId, useLayoutEffect, useRef, useState } from 'react';

export default function SearchablePicker({
    label, placeholder, value, selectedLabel, items, search, empty, noMatches,
    helper, disabled, readOnly, allowNone, trailingOption, onSelect, className = '', loading, loadingMessage = 'Loading choices…', error, required, onOpen, onQueryChange, validationError, hideLabel, optionAccessory,
}) {
    const id = useId();
    const input = useRef(null);
    const popup = useRef(null);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(-1);
    const [position, setPosition] = useState(null);
    const expanded = open && !disabled && !readOnly;
    const matches = expanded && !loading && !error ? search(items, query) : [];
    const options = loading || error ? [] : [
        ...(allowNone ? [{ id: '', name: 'None' }] : []),
        ...matches,
        ...(trailingOption ? [trailingOption] : []),
    ];
    const status = error || (loading ? loadingMessage : !matches.length && (items.length ? noMatches : empty));

    useLayoutEffect(() => {
        if (!expanded) return undefined;
        const field = input.current;
        const dialog = field.closest('.modal');
        const reposition = event => {
            if (event?.target === popup.current) return;
            const anchor = field.getBoundingClientRect();
            const bounds = dialog?.getBoundingClientRect();
            const header = dialog?.classList.contains('treatment-note-modal') ? dialog.firstElementChild : null;
            const visibleTop = Math.max(0, bounds?.top ?? 0, header?.getBoundingClientRect().bottom ?? 0);
            const visibleBottom = Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight);
            if (anchor.bottom < visibleTop || anchor.top > visibleBottom) {
                setOpen(false);
                return;
            }
            const below = window.innerHeight - anchor.bottom - 8;
            const above = anchor.top - 8;
            const showAbove = below < 180 && above > below;
            setPosition({
                left: Math.max(4, anchor.left), width: Math.min(anchor.width, window.innerWidth - Math.max(4, anchor.left) - 4),
                ...(showAbove ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }),
                maxHeight: Math.min(230, Math.max(0, showAbove ? above : below)),
            });
        };
        reposition();
        window.addEventListener('scroll', reposition, true);
        window.addEventListener('resize', reposition);
        return () => {
            window.removeEventListener('scroll', reposition, true);
            window.removeEventListener('resize', reposition);
        };
    }, [expanded]);

    useLayoutEffect(() => {
        const menu = popup.current;
        const highlighted = menu?.querySelector('[data-highlighted="true"]');
        if (!highlighted) return;
        const box = highlighted.getBoundingClientRect();
        const list = menu.getBoundingClientRect();
        if (box.top < list.top) menu.scrollTop -= list.top - box.top;
        if (box.bottom > list.bottom) menu.scrollTop += box.bottom - list.bottom;
    }, [active]);

    function show() {
        if (disabled || readOnly || open) return;
        onOpen?.();
        setQuery('');
        setActive(-1);
        setOpen(true);
    }
    function select(option) {
        setOpen(false);
        setActive(-1);
        onSelect(String(option.id));
    }
    function onKeyDown(event) {
        if (disabled || readOnly) return;
        if (event.key === 'Escape' && expanded) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
        } else if (event.key === 'Enter' && expanded) {
            event.preventDefault();
            if (options[active]) select(options[active]);
            else if (matches.length === 1 && query.trim()) select(matches[0]);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!expanded) {
                show();
                setActive(event.key === 'ArrowDown' ? 0 : search(items, '').length + Number(!!allowNone) + Number(!!trailingOption) - 1);
            } else if (options.length) {
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                setActive(active < 0 && direction < 0 ? options.length - 1
                    : (active + direction + options.length) % options.length);
            }
        }
    }
    return <div className={`field searchable-picker ${className}`.trim()}>
        {!hideLabel && <label htmlFor={id}>{label}{required && <span aria-hidden="true"> *</span>}</label>}
        <div className="searchable-picker-input"><input ref={input} id={id} role="combobox" type="text" autoComplete="off"
            aria-label={hideLabel ? label : undefined}
            aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? id + '-choices' : undefined}
            aria-required={required || undefined} aria-busy={loading || undefined}
            aria-invalid={!!validationError || undefined}
            aria-describedby={[helper && id + '-help', validationError && id + '-error'].filter(Boolean).join(' ') || undefined}
            aria-activedescendant={expanded && options[active] ? id + '-option-' + active : undefined}
            placeholder={placeholder} value={expanded ? query : selectedLabel}
            disabled={disabled} readOnly={readOnly} onFocus={show} onClick={show}
            onBlur={() => { setOpen(false); setActive(-1); }}
            onChange={event => {
                setQuery(event.target.value);
                onQueryChange?.(event.target.value);
                setActive(-1);
                setOpen(true);
            }} onKeyDown={onKeyDown}/>
            {!readOnly && <span className="searchable-picker-chevron" aria-hidden="true"/>}
        </div>
        {helper && <small className="muted" id={id + '-help'}>{helper}</small>}
        {validationError && <small className="error" id={id + '-error'}>{validationError}</small>}
        {expanded && position && <div ref={popup} className="searchable-picker-options" id={id + '-choices'}
            role="listbox" aria-label={label} style={position}>
            {trailingOption && status && <div className="patient-search-empty" role="status">{status}</div>}
            {options.map((option, index) => <div role="option" key={option.id} id={id + '-option-' + index}
                aria-selected={String(option.id) === value} data-highlighted={index === active}
                className="patient-search-option" onMouseDown={event => event.preventDefault()}
                onClick={() => select(option)}>
                {optionAccessory ? <><span>{option.name}{option.detail && <small className="muted"> · {option.detail}</small>}</span>
                    {optionAccessory(option)}</> : <>{option.name}{option.detail && <small className="muted"> · {option.detail}</small>}</>}
            </div>)}
            {!trailingOption && status && <div className="patient-search-empty" role="status">{status}</div>}
        </div>}
    </div>;
}
