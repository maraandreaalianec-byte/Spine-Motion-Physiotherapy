import React, { useEffect, useRef, useState } from 'react';
import { Heading, Modal, useData } from '../components/Common';
import SearchablePicker from '../components/SearchablePicker';
import { api } from '../services/api';
import modules from '../services/modules.json';
import { appointmentDateValue, appointmentTimeValue, formatAppointmentDate, formatAppointmentTime } from '../services/appointmentDisplay';
import { importFileLimit, importRowStatus, parseRecordCsv, previewRecordIssues } from '../services/recordImport';

const schemaPath = '/imports/schema';
const types = ['patients', 'appointments', 'notes', 'bills', 'payments', 'expenses', 'services', 'categories', 'income'];
const title = { appointments: 'Appointment Calendar', bills: 'Billing and Payments', payments: 'Payment History' };
const prerequisites = {
    appointments: 'Use registered patient and service names for automatic matching, or supply IDs. Resolve missing or ambiguous references before importing.',
    notes: 'Map the patient and their appointment. Notes are saved as private drafts for clinical review.',
    bills: 'Map the patient and their completed appointment. Amount is the original charge before discount.',
    payments: 'Map each bill. Review its patient, visit, and bill date before confirming.',
    expenses: 'Map each expense category. Receipt filenames are kept as references to separately handled files.',
};
const issueNames = { error: 'Error', duplicate: 'Duplicate', reference: 'Unresolved reference', warning: 'Warning' };
const refKey = ({ type, external, column, line }) => JSON.stringify([type, external, column ?? null, line ?? null]);
const rowStates = { all: 'All records', ready: 'Ready to import', mapping: 'Requires mapping', invalid: 'Invalid', duplicate: 'Duplicate' };
const referenceLists = { patients: 'Patients', services: 'Services', appointments: 'Appointments', bills: 'Bills', categories: 'Expense categories' };
const sameReference = (left, right) => left.type === right.type && left.column === right.column && left.external === right.external;

function previewValue(key, value) {
    if (key === 'visit_time' && appointmentTimeValue(value)) return formatAppointmentTime(value);
    if (key === 'visit_date' && appointmentDateValue(value) === value) return formatAppointmentDate(value);
    return value;
}

function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
    const text = String(value ?? '');
    const escaped = /^[\s]*[=+@-]/.test(text) || /^[\t\r]/.test(text) ? "'" + text : text;
    return '"' + escaped.replaceAll('"', '""') + '"';
}

function ReferenceChoice({ reference, close, select }) {
    const [query, setQuery] = useState(reference.search || '');
    const [result, setResult] = useState(null);
    const [reuse, setReuse] = useState(false);
    const label = 'Search ' + (referenceLists[reference.type] || modules[reference.type]?.title || reference.type).toLowerCase();
    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const choices = await api('/imports/reference-options/' + reference.type + '?' + new URLSearchParams({ q: query }),
                    { signal: controller.signal });
                if (!controller.signal.aborted) setResult({ query, choices });
            } catch (failure) {
                if (!controller.signal.aborted) setResult({ query, error: failure.message });
            }
        }, 180);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [query, reference.type]);
    const current = result?.query === query ? result : null;
    const choices = current?.choices || [];
    return <Modal title="Map Database Reference" close={close}>
        <div className="stack">
            <p>Row {reference.line} · {reference.column} · <strong>{reference.external || 'Missing reference'}</strong></p>
            {reference.appointment && reference.external && <label className="import-mapping-reuse">
                <input type="checkbox" checked={reuse} onChange={event => setReuse(event.target.checked)}/>
                Apply this choice to all rows with the same original reference
            </label>}
            <SearchablePicker label={label} placeholder="Name, date, or clinic ID" value="" selectedLabel=""
                items={choices.map(choice => ({ id: choice.id, name: `#${choice.id} ${choice.label}` }))}
                search={items => items} empty="No eligible records match this search." loading={!current}
                error={current?.error} onQueryChange={value => setQuery(value.slice(0, 255))}
                onSelect={id => select(choices.find(choice => String(choice.id) === id), reuse)}/>
            {current?.error && <p className="error" role="alert">Could not load reference options. {current.error} Try searching again.</p>}
            <div className="formactions"><button type="button" className="btn outline" onClick={close}>Cancel</button></div>
        </div>
    </Modal>;
}

export default function PreviousRecordsImport() {
    const { data, error: schemaError, loading, refresh } = useData([schemaPath]);
    const [type, setType] = useState('patients');
    const [source, setSource] = useState('');
    const [referenceMode, setReferenceMode] = useState('external');
    const [referenceList, setReferenceList] = useState('patients');
    const [filter, setFilter] = useState('all');
    const [file, setFile] = useState(null);
    const [fileStatus, setFileStatus] = useState('');
    const [parsed, setParsed] = useState([]);
    const [fileError, setFileError] = useState('');
    const [mappings, setMappings] = useState({});
    const [report, setReport] = useState(null);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const [reference, setReference] = useState(null);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState('');
    const [revision, setRevision] = useState(0);
    const readId = useRef(0);
    const inFlight = useRef(false);
    const columns = data[schemaPath]?.[type] || [];
    const committed = result?.status === 'committed';
    const validSource = /^[a-z0-9][a-z0-9_-]{0,63}$/.test(source);
    const canValidate = file && fileStatus === 'ready' && parsed.length > 0 && !fileError && validSource && !busy;
    const currentType = title[type] || modules[type].title;

    function resetFile() {
        readId.current++;
        setFile(null);
        setFileStatus('');
        setParsed([]);
        setFileError('');
        setReport(null);
        setResult(null);
        setError('');
        setMappings({});
        setFilter('all');
        setRevision(value => value + 1);
    }

    async function chooseFile(selected) {
        const id = ++readId.current;
        setFile(selected);
        setFileStatus('reading');
        setParsed([]);
        setFileError('');
        setReport(null);
        setResult(null);
        setError('');
        setMappings({});
        setFilter('all');
        try {
            if (!selected.name.toLowerCase().endsWith('.csv')) throw new Error('Choose a .csv file.');
            if (!selected.size || selected.size > importFileLimit) throw new Error('Choose a nonempty CSV no larger than 2 MB.');
            const bytes = await selected.arrayBuffer();
            let csv;
            try { csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
            catch { throw new Error('Save the spreadsheet as a UTF-8 CSV and try again.'); }
            const rows = parseRecordCsv(csv, columns).map(row => ({ ...row, problems: previewRecordIssues(row, columns) }));
            if (!rows.length) throw new Error('The CSV has no record rows.');
            if (id === readId.current) {
                setParsed(rows);
                setFileStatus('ready');
            }
        } catch (failure) {
            if (id === readId.current) {
                setFileStatus('error');
                setFileError(failure.message);
            }
        }
    }

    async function run(action, selections = mappings) {
        if (inFlight.current || (action === 'commit' && !report?.ready)) return;
        inFlight.current = true;
        setBusy(action);
        setError('');
        const body = new FormData();
        body.set('file', file);
        body.set('source', source);
        if (type === 'appointments') body.set('reference_mode', referenceMode);
        body.set('mappings', JSON.stringify(Object.values(selections).map(({ type, external, id, column, line }) => ({ type, external, id, column, line }))));
        if (action === 'commit') body.set('revision', report.revision);
        try {
            const response = await api('/imports/' + type + '/' + action, { method: 'POST', body });
            if (action === 'validate') {
                setReport(response);
                setResult(null);
            } else {
                setResult(response);
                setReport(null);
                setMappings({});
            }
        } catch (failure) {
            setReport(null);
            if (action === 'commit' && failure.details?.status === 'rolled_back') setResult(failure.details);
            if (failure.details?.status === 'unconfirmed') {
                setError(`Batch ${failure.details.batch_id}. ${failure.message}`);
            } else if (action === 'validate' && (!failure.status || failure.status >= 500)) {
                setError(`Server validation was unavailable. ${failure.message} Try again when the backend is reachable.`);
            } else {
                setError(failure.message);
            }
        } finally {
            inFlight.current = false;
            setBusy('');
            setConfirming(false);
        }
    }

    function mapReference(choice, reuse) {
        if (!choice) return;
        const { type, external, column, line, appointment } = reference;
        const selection = { type, external, id: choice.id, label: choice.label,
            column: appointment ? column : undefined, line: appointment && !reuse ? line : undefined };
        const next = { ...mappings };
        if (appointment && reuse) {
            for (const [key, existing] of Object.entries(next)) {
                if (sameReference(existing, selection)) delete next[key];
            }
        }
        next[refKey(selection)] = selection;
        setMappings(next);
        setReference(null);
        setReport(null);
        if (canValidate) run('validate', next);
    }

    async function exportReferenceList() {
        setError('');
        try {
            const records = await api('/imports/reference-list/' + referenceList);
            download(referenceList + '-reference-list.csv', '\uFEFF' + [['id', 'label'], ...records.map(row => [row.id, row.label])]
                .map(record => record.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
        } catch (failure) { setError(`Could not export the reference list. ${failure.message}`); }
    }

    async function exportMappings() {
        setError('');
        try {
            const exported = await api('/imports/mappings?' + new URLSearchParams({ source }));
            download(source + '-clinic-mappings.json', JSON.stringify({ source, mappings: exported }, null, 2), 'application/json');
        } catch (failure) { setError(failure.message); }
    }

    function exportReport() {
        const records = committed ? result.rows.map(row => [row.line, 'Saved', row.id, ''])
            : result?.status === 'rolled_back' ? [[result.line || '', 'Rolled back', '', result.message]]
            : report.rows.flatMap(row => row.issues.length ? row.issues.map(issue => [row.line, issueNames[issue.kind], '', issue.message])
                : [[row.line, 'Valid', '', '']]);
        download(type + '-import-result.csv', '\uFEFF' + [['row', 'status', 'clinic_id', 'message'], ...records]
            .map(record => record.map(csvCell).join(',')).join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
    }

    const byLine = new Map((report?.rows || []).map(row => [row.line, row]));
    const displayedRows = report && filter !== 'all'
        ? parsed.filter(row => importRowStatus(byLine.get(row.line)) === filter) : parsed;
    return <>
        <Heading title="Previous records import" description="Validate and map historical CSV records before saving."/>
        <section className="card stack">
            <p>Import patients, appointments, treatment notes, bills, payments, then expenses. Set up services and expense categories before importing rows that refer to them.</p>
            {schemaError && <p className="error" role="alert">{schemaError} <button className="btn outline" onClick={refresh}>Retry</button></p>}
            <div className="formgrid">
                <label className="field">Record type
                    <select value={type} disabled={Boolean(busy) || loading} onChange={event => {
                        setType(event.target.value);
                        setReferenceMode('external');
                        resetFile();
                    }}>
                        {types.map(value => <option key={value} value={value}>{title[value] || modules[value].title}</option>)}
                    </select>
                </label>
                <label className="field">Source name
                    <input value={source} maxLength={64} disabled={Boolean(busy)} placeholder="e.g. clinic-archive-2024"
                        onChange={event => {
                            setSource(event.target.value);
                            setReferenceMode('external');
                            setMappings({});
                            setReport(null);
                            setResult(null);
                        }}/>
                    <small className="muted">Use the same lowercase source name for files that share external IDs.</small>
                </label>
            </div>
            {prerequisites[type] && <p className="muted">{prerequisites[type]}</p>}
            {columns.length > 0 && <>
                {type === 'appointments' && <label className="field">Appointment ID values
                    <select value={referenceMode} disabled={Boolean(busy) || committed} onChange={event => {
                        setReferenceMode(event.target.value);
                        setMappings({});
                        setReport(null);
                        setFilter('all');
                    }}>
                        <option value="external">External IDs from this source</option>
                        <option value="clinic">Current clinic database IDs</option>
                    </select>
                    <small className="muted">For each row, supply patient_id or patient_name and service_id or service_name. If you supply both, they must agree.</small>
                </label>}
                <div>
                    <p><strong>Required columns</strong> {columns.filter(column => column.required).map(column => column.key).join(', ')}</p>
                    <p><strong>Optional columns</strong> {columns.filter(column => !column.required).map(column => column.key).join(', ') || 'None'}</p>
                    <p className="muted">Use source_id to save each new clinic ID for dependent imports. Use YYYY-MM-DD dates and Manila appointment times.</p>
                </div>
                <div className="actions">
                    <button className="btn outline" type="button" onClick={() => download(type + '-template.csv',
                        '\uFEFF' + columns.map(column => column.key).join(',') + '\r\n', 'text/csv;charset=utf-8')}>Download CSV Template</button>
                    <button className="btn outline" type="button" disabled={!validSource || Boolean(busy)} onClick={exportMappings}>Export ID Mappings</button>
                </div>
                <div className="toolbar import-reference-export">
                    <label className="field">Reference list
                        <select value={referenceList} onChange={event => setReferenceList(event.target.value)}>
                            {Object.entries(referenceLists).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                    </label>
                    <button className="btn outline" type="button" onClick={exportReferenceList}>Download Reference List</button>
                </div>
            </>}
            <label className="field">CSV file
                <input key={revision} type="file" accept=".csv,text/csv" disabled={Boolean(busy) || !columns.length}
                    onChange={event => event.target.files[0] && chooseFile(event.target.files[0])}/>
            </label>
            {!file && <p className="muted" role="status">Select a CSV file to begin.</p>}
            {fileStatus === 'reading' && <p className="muted" role="status">Reading CSV file...</p>}
            {fileStatus === 'ready' && <p className="notice" role="status">CSV file attached successfully.</p>}
            {file && <div className="toolbar">
                <span><strong>{file.name}</strong> · {file.size.toLocaleString()} bytes · {currentType} · {parsed.length} rows · {committed ? 'Saved' : result ? 'Rolled back' : report ? 'Validated' : fileStatus === 'ready' ? 'Ready for validation' : fileStatus === 'reading' ? 'Reading file' : 'Not ready'}</span>
                <button className="btn outline" type="button" disabled={Boolean(busy)} onClick={resetFile}>Remove File</button>
            </div>}
            {(fileError || error) && <p className="error" role="alert">{fileError || error}</p>}
            {busy === 'validate' && <p className="muted" role="status">Validating records...</p>}
            {busy === 'commit' && <p className="muted" role="status">Importing records. Please do not close this window.</p>}
            <div className="actions">
                <button className="btn outline" type="button" disabled={!canValidate || committed} onClick={() => run('validate')}>
                    {busy === 'validate' ? 'Validating…' : 'Validate CSV'}
                </button>
                <button className="btn" type="button" disabled={!report?.ready || Boolean(busy)} onClick={() => setConfirming(true)}>Confirm Import</button>
                {(report || result) && <button className="btn outline" type="button" onClick={exportReport}>Download Result Report</button>}
            </div>
            {report && <div className="import-validation" role="status">
                <ul className="import-counts" aria-label="Validation summary">
                    <li>{report.total} CSV records</li><li>{report.valid} valid</li>
                    <li>{report.rows.filter(row => importRowStatus(row) === 'mapping').length} with unresolved references</li>
                    <li>{report.duplicates} duplicates</li>
                    <li>{report.warnings} with warnings</li>
                    <li>{report.rows.filter(row => importRowStatus(row) === 'invalid').length} invalid</li>
                    <li>{report.ready ? report.valid : 0} ready to import</li>
                </ul>
                {!report.ready && <p>Resolve all blocking rows before importing this batch.</p>}
            </div>}
            {result && <p className={committed ? 'notice' : 'muted'} role="status">{result.saved} {result.saved === 1 ? 'record' : 'records'} saved. Batch {result.batch_id}.</p>}
            {result?.credentials?.length > 0 && <details className="notice">
                <summary>Temporary patient credentials</summary>
                <p>Share each password privately. It will be shown for this result only. Each patient must change it on first sign-in.</p>
                <ul>{result.credentials.map(item => <li key={item.line}>Row {item.line} · <strong>{item.username}</strong> · <code>{item.temporaryPassword}</code></li>)}</ul>
            </details>}
            {report && <label className="field import-filter">Filter validation results
                <select value={filter} onChange={event => setFilter(event.target.value)}>
                    {Object.entries(rowStates).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                </select>
            </label>}
            {parsed.length > 0 && <div className="tablewrap import-tablewrap" tabIndex={0} aria-label="CSV preview">
                <table className="import-preview">
                    <thead><tr><th>CSV row</th><th>Values</th><th>Validation</th><th>Database references</th></tr></thead>
                    <tbody>{displayedRows.map(row => {
                        const validated = byLine.get(row.line);
                        const state = importRowStatus(validated);
                        const refs = validated?.references || columns.filter(column => column.type === 'ref' && row.values[column.key]).map(column => {
                            const candidate = { column: column.key, type: column.ref, external: row.values[column.key] };
                            const mapping = mappings[refKey({ type: candidate.type, external: candidate.external })];
                            return { ...candidate, id: mapping?.id, label: mapping?.label };
                        });
                        return <tr key={row.line}>
                            <th scope="row">{row.line}</th>
                            <td><dl>{Object.entries(row.values).filter(([, value]) => value).map(([key, value]) =>
                                <div key={key}><dt>{key}</dt><dd>{previewValue(key, value)}</dd></div>)}</dl></td>
                            <td>{validated ? (state === 'ready' ? 'Valid' : rowStates[state]) : committed ? 'Saved' : row.mismatch ? 'Wrong number of columns' : 'Awaiting validation'}
                                {!validated && !committed && row.problems.length > 0 && <ul className="import-issues">
                                    {row.problems.map((problem, i) => <li className="import-issue-error" key={i}>{problem}</li>)}
                                </ul>}
                                {validated?.issues.length > 0 && <ul className="import-issues">
                                    {validated.issues.map((issue, i) => <li key={i} className={issue.kind === 'warning' ? 'muted' : 'import-issue-error'}>
                                        {issue.kind === 'warning' ? 'Warning · ' : ''}{issue.message}</li>)}
                                </ul>}</td>
                            <td>{refs.map(ref => <div className="import-preview-reference" key={ref.column}>
                                <strong>{ref.column}</strong> {ref.external || 'Missing'}
                                {ref.id ? <span> → #{ref.id} {ref.label}</span> : <span className="muted"> · {validated ? 'Unmapped' : 'Awaiting validation'}</span>}
                                {validated && !committed && ref.canMap !== 'false' && (!ref.id || type !== 'appointments') &&
                                    <button type="button" className="btn outline" disabled={Boolean(busy)}
                                        onClick={() => setReference({ ...ref, line: row.line, appointment: type === 'appointments' })}>
                                        {ref.id ? 'Review Mapping' : 'Map Reference'}</button>}
                            </div>)}</td>
                        </tr>;
                    })}{!displayedRows.length && <tr><td colSpan={4}>No rows match this filter.</td></tr>}</tbody>
                </table>
            </div>}
        </section>
        {reference && <ReferenceChoice reference={reference} close={() => setReference(null)} select={mapReference}/>}
        {confirming && <Modal title="Confirm CSV Import" close={() => { if (!inFlight.current) setConfirming(false); }}>
            <p>Save all {report?.total} {currentType.toLowerCase()} rows from {file?.name}? The batch is saved only if every row succeeds.</p>
            <div className="formactions">
                <button type="button" className="btn outline" disabled={Boolean(busy)} onClick={() => setConfirming(false)}>Cancel</button>
                <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => run('commit')}>{busy ? 'Importing…' : 'Import Records'}</button>
            </div>
        </Modal>}
    </>;
}
