import React, { useRef, useState } from 'react';
import { Heading, Modal, useData } from '../components/Common';
import { api } from '../services/api';
import modules from '../services/modules.json';
import { importFileLimit, parseRecordCsv, previewRecordIssues } from '../services/recordImport';

const schemaPath = '/imports/schema';
const types = ['patients', 'appointments', 'notes', 'bills', 'payments', 'expenses', 'services', 'categories', 'income'];
const title = { appointments: 'Appointment Calendar', bills: 'Billing and Payments', payments: 'Payment History' };
const prerequisites = {
    appointments: 'Map each patient and service. Prepare Services and Rates before importing appointments.',
    notes: 'Map the patient and their appointment. Notes are saved as private drafts for clinical review.',
    bills: 'Map the patient and their completed appointment. Amount is the original charge before discount.',
    payments: 'Map each bill. Review its patient, visit, and bill date before confirming.',
    expenses: 'Map each expense category. Receipt filenames are kept as references to separately handled files.',
};
const issueNames = { error: 'Error', duplicate: 'Duplicate', reference: 'Unresolved reference', warning: 'Warning' };
const refKey = ({ type, external }) => JSON.stringify([type, external]);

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
    const [query, setQuery] = useState('');
    const [choices, setChoices] = useState([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function search(event) {
        event.preventDefault();
        setBusy(true);
        setError('');
        try {
            setChoices(await api('/imports/reference-options/' + reference.type + '?' + new URLSearchParams({ q: query })));
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    }
    return <Modal title="Map Database Reference" close={close}>
        <div className="stack">
            <p>External {reference.column} <strong>{reference.external}</strong></p>
            <form className="toolbar" onSubmit={search}>
                <label className="field">Search {modules[reference.type]?.title?.toLowerCase() || reference.type}
                    <input value={query} onChange={event => setQuery(event.target.value)} maxLength={255}
                        placeholder="Name, date, or clinic ID"/>
                </label>
                <button className="btn outline" disabled={busy}>{busy ? 'Searching…' : 'Search'}</button>
            </form>
            {error && <p className="error" role="alert">{error}</p>}
            <ul className="import-reference-results">{choices.map(choice => <li key={choice.id}>
                <span><strong>#{choice.id}</strong> {choice.label}</span>
                <button type="button" className="btn outline" onClick={() => select(choice)}>Use #{choice.id}</button>
            </li>)}</ul>
            <div className="formactions"><button type="button" className="btn outline" onClick={close}>Cancel</button></div>
        </div>
    </Modal>;
}

export default function PreviousRecordsImport() {
    const { data, error: schemaError, loading, refresh } = useData([schemaPath]);
    const [type, setType] = useState('patients');
    const [source, setSource] = useState('');
    const [file, setFile] = useState(null);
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
    const canValidate = file && parsed.length > 0 && !fileError && validSource && !busy;
    const currentType = title[type] || modules[type].title;

    function resetFile() {
        readId.current++;
        setFile(null);
        setParsed([]);
        setFileError('');
        setReport(null);
        setResult(null);
        setError('');
        setRevision(value => value + 1);
    }

    async function chooseFile(selected) {
        const id = ++readId.current;
        setFile(selected);
        setParsed([]);
        setFileError('');
        setReport(null);
        setResult(null);
        setError('');
        try {
            if (!selected.name.toLowerCase().endsWith('.csv')) throw new Error('Choose a .csv file.');
            if (!selected.size || selected.size > importFileLimit) throw new Error('Choose a nonempty CSV no larger than 2 MB.');
            const bytes = await selected.arrayBuffer();
            let csv;
            try { csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
            catch { throw new Error('Save the spreadsheet as a UTF-8 CSV and try again.'); }
            const rows = parseRecordCsv(csv, columns).map(row => ({ ...row, problems: previewRecordIssues(row, columns) }));
            if (!rows.length) throw new Error('The CSV has no record rows.');
            if (id === readId.current) setParsed(rows);
        } catch (failure) {
            if (id === readId.current) setFileError(failure.message);
        }
    }

    async function run(action) {
        if (inFlight.current || (action === 'commit' && !report?.ready)) return;
        inFlight.current = true;
        setBusy(action);
        setError('');
        const body = new FormData();
        body.set('file', file);
        body.set('source', source);
        body.set('mappings', JSON.stringify(Object.values(mappings).map(({ type, external, id }) => ({ type, external, id }))));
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
            setError(failure.details?.status === 'unconfirmed'
                ? `Batch ${failure.details.batch_id}. ${failure.message}` : failure.message);
        } finally {
            inFlight.current = false;
            setBusy('');
            setConfirming(false);
        }
    }

    function mapReference(choice) {
        const key = refKey(reference);
        setMappings(previous => ({ ...previous, [key]: { ...reference, id: choice.id, label: choice.label } }));
        setReference(null);
        setReport(null);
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
    return <>
        <Heading title="Previous records import" description="Validate and map historical CSV records before saving."/>
        <section className="card stack">
            <p>Import patients, appointments, treatment notes, bills, payments, then expenses. Set up services and expense categories before importing rows that refer to them.</p>
            {schemaError && <p className="error" role="alert">{schemaError} <button className="btn outline" onClick={refresh}>Retry</button></p>}
            <div className="formgrid">
                <label className="field">Record type
                    <select value={type} disabled={Boolean(busy) || loading} onChange={event => {
                        setType(event.target.value);
                        setMappings({});
                        resetFile();
                    }}>
                        {types.map(value => <option key={value} value={value}>{title[value] || modules[value].title}</option>)}
                    </select>
                </label>
                <label className="field">Source name
                    <input value={source} maxLength={64} disabled={Boolean(busy)} placeholder="e.g. clinic-archive-2024"
                        onChange={event => {
                            setSource(event.target.value);
                            setMappings({});
                            setReport(null);
                            setResult(null);
                        }}/>
                    <small className="muted">Use the same lowercase source name for files that share external IDs.</small>
                </label>
            </div>
            {prerequisites[type] && <p className="muted">{prerequisites[type]}</p>}
            {columns.length > 0 && <>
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
            </>}
            <label className="field">CSV file
                <input key={revision} type="file" accept=".csv,text/csv" disabled={Boolean(busy) || !columns.length}
                    onChange={event => event.target.files[0] && chooseFile(event.target.files[0])}/>
            </label>
            {file && <div className="toolbar">
                <span><strong>{file.name}</strong> · {file.size.toLocaleString()} bytes · {currentType} · {parsed.length} rows · {committed ? 'Saved' : result ? 'Rolled back' : report ? 'Validated' : 'Awaiting validation'}</span>
                <button className="btn outline" type="button" disabled={Boolean(busy)} onClick={resetFile}>Remove File</button>
            </div>}
            {(fileError || error) && <p className="error" role="alert">{fileError || error}</p>}
            <div className="actions">
                <button className="btn outline" type="button" disabled={!canValidate || committed} onClick={() => run('validate')}>
                    {busy === 'validate' ? 'Validating…' : 'Validate CSV'}
                </button>
                <button className="btn" type="button" disabled={!report?.ready || Boolean(busy)} onClick={() => setConfirming(true)}>Confirm Import</button>
                {(report || result) && <button className="btn outline" type="button" onClick={exportReport}>Download Result Report</button>}
            </div>
            {report && <p className={report.ready ? 'notice' : 'error'} role="status">
                {report.total} detected · {report.valid} valid · {report.warnings} with warnings · {report.invalid} invalid · {report.duplicates} duplicates · {report.unresolved} with unresolved references · {report.ready ? report.valid : 0} ready to import
            </p>}
            {result && <p className={committed ? 'notice' : 'muted'} role="status">{result.saved} {result.saved === 1 ? 'record' : 'records'} saved. Batch {result.batch_id}.</p>}
            {result?.credentials?.length > 0 && <details className="notice">
                <summary>Temporary patient credentials</summary>
                <p>Share each password privately. It will be shown for this result only. Each patient must change it on first sign-in.</p>
                <ul>{result.credentials.map(item => <li key={item.line}>Row {item.line} · <strong>{item.username}</strong> · <code>{item.temporaryPassword}</code></li>)}</ul>
            </details>}
            {parsed.length > 0 && <div className="tablewrap">
                <table className="import-preview">
                    <thead><tr><th>CSV row</th><th>Values</th><th>Validation</th><th>Database references</th></tr></thead>
                    <tbody>{parsed.map(row => {
                        const validated = byLine.get(row.line);
                        const refs = columns.filter(column => column.type === 'ref' && row.values[column.key]).map(column => {
                            const candidate = { column: column.key, type: column.ref, external: row.values[column.key] };
                            return validated?.references.find(ref => ref.column === column.key) || { ...candidate, ...mappings[refKey(candidate)] };
                        });
                        return <tr key={row.line}>
                            <th scope="row">{row.line}</th>
                            <td><dl>{Object.entries(row.values).filter(([, value]) => value).map(([key, value]) =>
                                <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></td>
                            <td>{validated ? (validated.ready ? 'Valid' : 'Blocked') : committed ? 'Saved' : row.mismatch ? 'Wrong number of columns' : 'Awaiting validation'}
                                {!validated && !committed && row.problems.map((problem, i) => <p className="error" key={i}>{problem}</p>)}
                                {validated?.issues.map((issue, i) => <p key={i} className={issue.kind === 'warning' ? 'muted' : 'error'}>{issueNames[issue.kind]} · {issue.message}</p>)}</td>
                            <td>{refs.map(ref => <div className="import-preview-reference" key={ref.column}>
                                <strong>{ref.column}</strong> {ref.external}
                                {ref.id ? <span> → #{ref.id} {ref.label}</span> : <span className="muted"> · Unmapped</span>}
                                {!committed && <button type="button" className="btn outline" disabled={Boolean(busy)}
                                    onClick={() => setReference(ref)}>{ref.id ? 'Review Mapping' : 'Map Reference'}</button>}
                            </div>)}</td>
                        </tr>;
                    })}</tbody>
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
