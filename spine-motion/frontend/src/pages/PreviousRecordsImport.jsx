import React, { useEffect, useRef, useState } from 'react';
import { Heading, Modal, useData } from '../components/Common';
import { api } from '../services/api';
import modules from '../services/modules.json';
import {
    detectRecordCsvType, formatImportDate, formatImportTime, importFileLimit, importRowStatus,
    parseRecordCsv, previewRecordIssues,
} from '../services/recordImport';

const schemaPath = '/imports/schema';
const types = ['patients', 'appointments', 'notes', 'bills', 'payments', 'expenses', 'services', 'categories', 'income'];
const title = { appointments: 'Appointment Calendar', bills: 'Billing and Payments', payments: 'Payment History' };
const destinations = {
    patients: 'Patient Records',
    appointments: 'Appointments and Appointment Calendar',
    notes: 'Treatment Session Notes and Patient Treatment History',
    bills: 'Bills',
    payments: 'Payment History and Income',
    expenses: 'Expenses and Financial Reports',
    services: 'Services and Patient/Appointment dropdowns',
    categories: 'Expense Categories',
    income: 'Income and Financial Reports',
};
const prerequisites = {
    appointments: 'Use this source’s saved patient and service mappings, or include exact unique names. Import required patient and service records first.',
    notes: 'Use this source’s patient and appointment mappings. Notes are saved as private drafts for clinical review.',
    bills: 'Use this source’s patient and completed appointment mappings. Amount is the original charge before discount.',
    payments: 'Use this source’s bill mappings. Review each bill’s patient, visit, and date before confirming.',
    expenses: 'Use this source’s expense-category mappings. Receipt filenames remain references to separately handled files.',
};
const issueNames = { error: 'Error', duplicate: 'Duplicate', reference: 'Missing information', warning: 'Warning' };
const rowStates = { all: 'All records', ready: 'Ready to import', mapping: 'Needs information', invalid: 'Invalid', duplicate: 'Duplicate' };
const importSourcePattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const importDateFields = new Set([
    'birth_date', 'consent_date', 'visit_date', 'session_date', 'bill_date', 'due_date', 'payment_date', 'transaction_date',
]);
const templateExamples = {
    patients: {
        name: 'Example Patient', birth_date: 'December 4, 2000', sex: 'Female', mobile: '09170000000',
        condition_name: 'Example condition', consent: 'TRUE', consent_date: 'December 4, 2026',
        source_id: 'EXAMPLE-PATIENT-001',
    },
    appointments: {
        patient_id: 'EXAMPLE-PATIENT-001', service_id: 'EXAMPLE-SERVICE-001',
        visit_date: 'December 4, 2026', visit_time: '7:30AM', status: 'Completed', visit_type: 'In clinic',
        source_id: 'EXAMPLE-APPOINTMENT-001',
    },
    notes: {
        patient_id: 'EXAMPLE-PATIENT-001', appointment_id: 'EXAMPLE-APPOINTMENT-001',
        session_date: 'December 4, 2026', diagnosis: 'Example diagnosis', subjective: 'Example subjective note',
        objective: 'Example objective note', assessment: 'Example assessment', plan: 'Example treatment plan',
        source_id: 'EXAMPLE-NOTE-001',
    },
    bills: {
        patient_id: 'EXAMPLE-PATIENT-001', appointment_id: 'EXAMPLE-APPOINTMENT-001',
        bill_date: 'December 4, 2026', amount: '1500.00', due_date: 'December 4, 2026',
        source_id: 'EXAMPLE-BILL-001',
    },
    payments: {
        bill_id: 'EXAMPLE-BILL-001', amount: '1000.00', payment_date: 'December 4, 2026', method: 'Cash',
        source_id: 'EXAMPLE-PAYMENT-001',
    },
    expenses: {
        category_id: 'EXAMPLE-CATEGORY-001', description: 'Example expense', payee: 'Example supplier',
        amount: '250.00', transaction_date: 'December 4, 2026', source_id: 'EXAMPLE-EXPENSE-001',
    },
    services: { name: 'Example service', rate: '800.00', description: 'Replace with a clinic service', source_id: 'EXAMPLE-SERVICE-001' },
    categories: { name: 'Example category', status: 'Active', source_id: 'EXAMPLE-CATEGORY-001' },
    income: {
        description: 'Example income', amount: '500.00', transaction_date: 'December 4, 2026',
        source: 'Example', source_id: 'EXAMPLE-INCOME-001',
    },
};

function previewValue(key, value) {
    if (key === 'visit_time') return formatImportTime(value);
    if (importDateFields.has(key)) return formatImportDate(value);
    return value;
}

function csvCell(value) {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function newImportSource(existing = []) {
    let source;
    do {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        source = 'import-' + Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    } while (existing.includes(source));
    return source;
}

export default function PreviousRecordsImport() {
    const { data, error: schemaError, loading, refresh } = useData([schemaPath]);
    const [type, setType] = useState('patients');
    const [sourceMode, setSourceMode] = useState('new');
    const [newSource, setNewSource] = useState(newImportSource);
    const [existingSource, setExistingSource] = useState('');
    const [sources, setSources] = useState([]);
    const [sourcesLoading, setSourcesLoading] = useState(true);
    const [sourceError, setSourceError] = useState('');
    const [sourceRevision, setSourceRevision] = useState(0);
    const [referenceMode, setReferenceMode] = useState('external');
    const [filter, setFilter] = useState('all');
    const [file, setFile] = useState(null);
    const [fileStatus, setFileStatus] = useState('');
    const [parsed, setParsed] = useState([]);
    const [detectedType, setDetectedType] = useState('');
    const [fileGeneration, setFileGeneration] = useState(0);
    const [fileError, setFileError] = useState('');
    const [report, setReport] = useState(null);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const [retryableValidation, setRetryableValidation] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState('');
    const [revision, setRevision] = useState(0);
    const readId = useRef(0);
    const requestId = useRef(0);
    const inFlight = useRef(false);
    const autoValidated = useRef('');
    const source = sourceMode === 'existing' ? existingSource : newSource;
    const columns = data[schemaPath]?.[type] || [];
    const committed = result?.status === 'committed';
    const validSource = importSourcePattern.test(source) && (sourceMode === 'new'
        || !sourcesLoading && !sourceError && sources.includes(source));
    const canValidate = file && fileStatus === 'ready' && parsed.length > 0 && !fileError && validSource && !busy;
    const currentType = title[type] || modules[type].title;
    const validationDisabledReason = committed
        ? 'This file has already been imported. Remove it and attach a new file to start another batch.'
        : busy
        ? (busy === 'validate' ? 'Validation is in progress.' : 'An import is in progress.')
        : !file
            ? 'Attach a CSV file first.'
            : fileStatus === 'type-mismatch'
                ? 'Switch to the detected Record Type before automatic validation.'
            : fileStatus !== 'ready'
                ? 'The CSV file is not ready for validation.'
                : parsed.length === 0
                    ? 'The CSV file has no records.'
                    : sourceMode === 'existing' && sourcesLoading
                        ? 'Checking existing source mappings...'
                    : sourceMode === 'existing' && sourceError
                        ? 'Could not verify existing source names. Retry loading them before validating to avoid reusing the wrong mappings.'
                    : !validSource
                        ? 'Select an available source or start a new one.'
                        : '';
    const confirmDisabledReason = committed
        ? 'This file has already been imported. Duplicate prevention blocks another import.'
        : busy
        ? 'Validation or import is in progress.'
        : !report
            ? 'Validation runs automatically when the file and source are ready.'
            : !report.ready
                ? 'Correct the CSV or import the required dependency records, then attach the corrected file.'
                : '';

    useEffect(() => {
        const controller = new AbortController();
        setSourcesLoading(true);
        setSourceError('');
        api('/imports/sources', { signal: controller.signal }).then(values => {
            if (!controller.signal.aborted) {
                setSources(values);
                setNewSource(current => values.includes(current) ? newImportSource(values) : current);
            }
        }).catch(failure => {
            if (!controller.signal.aborted) setSourceError(failure.message);
        }).finally(() => {
            if (!controller.signal.aborted) setSourcesLoading(false);
        });
        return () => controller.abort();
    }, [sourceRevision]);

    function resetFile() {
        requestId.current++;
        inFlight.current = false;
        setBusy('');
        readId.current++;
        setFileGeneration(value => value + 1);
        setFile(null);
        setFileStatus('');
        setParsed([]);
        setDetectedType('');
        setFileError('');
        setReport(null);
        setResult(null);
        setError('');
        setRetryableValidation(false);
        setFilter('all');
        setRevision(value => value + 1);
    }

    function readAttachedFile(selected, selectedType) {
        requestId.current++;
        inFlight.current = false;
        setBusy('');
        const id = ++readId.current;
        setFileGeneration(value => value + 1);
        setFile(selected);
        setFileStatus('reading');
        setParsed([]);
        setDetectedType('');
        setFileError('');
        setReport(null);
        setResult(null);
        setError('');
        setRetryableValidation(false);
        setFilter('all');
        void (async () => {
            try {
                if (!selected.name.toLowerCase().endsWith('.csv')) throw new Error('Choose a .csv file.');
                if (!selected.size || selected.size > importFileLimit) throw new Error('Choose a nonempty CSV no larger than 2 MB.');
                const bytes = await selected.arrayBuffer();
                let csv;
                try { csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
                catch { throw new Error('Save the spreadsheet as a UTF-8 CSV and try again.'); }
                const schemas = data[schemaPath] || {};
                const detection = detectRecordCsvType(csv, schemas);
                if (detection.type && detection.type !== selectedType) {
                    const suggestedFields = schemas[detection.type];
                    const rows = parseRecordCsv(csv, suggestedFields, detection.type, true)
                        .map(row => ({ ...row, problems: previewRecordIssues(row, suggestedFields) }));
                    if (id === readId.current) {
                        setParsed(rows);
                        setDetectedType(detection.type);
                        setFileStatus('type-mismatch');
                    }
                    return;
                }
                const selectedFields = schemas[selectedType] || [];
                const rows = parseRecordCsv(csv, selectedFields, selectedType)
                    .map(row => ({ ...row, problems: previewRecordIssues(row, selectedFields) }));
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
        })();
    }

    function chooseFile(selected) {
        readAttachedFile(selected, type);
    }

    function changeType(nextType) {
        setType(nextType);
        setReferenceMode('external');
        if (file) readAttachedFile(file, nextType);
        else resetFile();
    }

    async function run(action) {
        if (inFlight.current || (action === 'commit' && !report?.ready)) return;
        const activeRequest = ++requestId.current;
        inFlight.current = true;
        setBusy(action);
        setError('');
        const body = new FormData();
        body.set('file', file);
        body.set('source', source);
        if (type === 'appointments') body.set('reference_mode', referenceMode);
        if (action === 'commit') body.set('revision', report.revision);
        try {
            const response = await api('/imports/' + type + '/' + action, { method: 'POST', body });
            if (requestId.current !== activeRequest) return;
            if (action === 'validate') {
                setReport(response);
                setResult(null);
                setRetryableValidation(false);
            } else {
                setResult({
                    ...response,
                    reportType: title[type] || modules[type].title,
                    filename: file?.name || '',
                    destination: destinations[type],
                    total: report?.total,
                    duplicates: report?.duplicates || 0,
                    invalid: report?.invalid || 0,
                });
                setSourceMode('existing');
                setExistingSource(source);
                setSources(values => [...new Set([...values, source])].sort());
                setSourceRevision(value => value + 1);
                setReport(null);
            }
        } catch (failure) {
            if (requestId.current !== activeRequest) return;
            setReport(null);
            if (action === 'commit' && failure.details?.status === 'rolled_back') setResult(failure.details);
            if (failure.details?.status === 'unconfirmed') {
                setError(`Batch ${failure.details.batch_id}. ${failure.message}`);
            } else if (action === 'validate' && (!failure.status || failure.status >= 500)) {
                setError(`Server validation was unavailable. ${failure.message} Try again when the backend is reachable.`);
            } else {
                setError(failure.message);
            }
            setRetryableValidation(
                !failure.status || failure.status === 408 || failure.status === 429 || failure.status >= 500
            );
        } finally {
            if (requestId.current === activeRequest) {
                inFlight.current = false;
                setBusy('');
                setConfirming(false);
            }
        }
    }

    const validationKey = file && fileStatus === 'ready' && validSource
        ? [fileGeneration, type, sourceMode, source, referenceMode].join(':') : '';
    useEffect(() => {
        if (!validationKey || busy || report || error || committed || autoValidated.current === validationKey) return;
        autoValidated.current = validationKey;
        run('validate');
    }, [validationKey, busy, report, error, committed]);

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
    const resolvedReferences = report?.rows.reduce((total, row) =>
        total + (row.references || []).filter(reference => reference.id).length, 0) || 0;
    const rowsNeedingInformation = report?.rows.filter(row => importRowStatus(row) === 'mapping').length || 0;
    return <>
        <Heading title="Previous records import" description="Review and import historical CSV records safely."/>
        <section className="card stack">
            <p>Import patients, services, appointments, treatment notes, bills, payments, then expenses. Set up services and expense categories before importing rows that refer to them.</p>
            {schemaError && <p className="error" role="alert">{schemaError} <button className="btn outline" onClick={refresh}>Retry</button></p>}
            <div className="formgrid">
                <label className="field">Record type
                    <select value={type} disabled={Boolean(busy) || loading} onChange={event => changeType(event.target.value)}>
                        {types.map(value => <option key={value} value={value}>{title[value] || modules[value].title}</option>)}
                    </select>
                </label>
            </div>
            <details className="stack">
                <summary>Advanced import options (optional)</summary>
                <label className="field">Reuse mappings from a previous import
                    <select value={sourceMode === 'existing' ? existingSource : '__new__'} disabled={Boolean(busy)}
                        onChange={event => {
                            if (event.target.value === '__new__') {
                                setSourceMode('new');
                                setNewSource(newImportSource(sources));
                            } else {
                                setSourceMode('existing');
                                setExistingSource(event.target.value);
                            }
                            setReferenceMode('external');
                            setReport(null);
                            setResult(null);
                            setError('');
                            setRetryableValidation(false);
                        }}>
                        <option value="__new__">Create a new source automatically</option>
                        {sources.map(value => <option value={value} key={value}>{value}</option>)}
                    </select>
                </label>
                <p className="muted">{sourceMode === 'existing'
                    ? 'Verified mappings saved under the selected source will be reused.'
                    : 'A unique source identifier is generated automatically. Keep it for related CSV files in this import series.'}</p>
                {type === 'appointments' && <label className="field">Patient and service ID interpretation
                    <select value={referenceMode} disabled={Boolean(busy) || committed} onChange={event => {
                        setReferenceMode(event.target.value);
                        setReport(null);
                        setError('');
                        setRetryableValidation(false);
                        setFilter('all');
                    }}>
                        <option value="external">External IDs — use this source's saved mappings</option>
                        <option value="clinic">Current clinic IDs — verify directly in this database</option>
                    </select>
                    <small className="muted">
                        Use Current clinic IDs only when patient_id and service_id were copied from this clinic database. External IDs are resolved through saved source mappings or exact, unique names. If both ID and name are supplied, they must match.
                    </small>
                </label>}
                {sourceError && <p className="muted" role="status">
                    Could not load previous source names. New imports can continue, but existing mappings cannot be selected.
                    {' '}{sourceError}{' '}
                    <button type="button" className="btn outline" onClick={() => setSourceRevision(value => value + 1)}>Retry</button>
                </p>}
            </details>
            {prerequisites[type] && <p className="muted">{prerequisites[type]}</p>}
            {columns.length > 0 && <>
                <div>
                    <p><strong>Required columns</strong> {columns.filter(column => column.required).map(column => column.key).join(', ')}</p>
                    <p><strong>Optional columns</strong> {columns.filter(column => !column.required).map(column => column.key).join(', ') || 'None'}</p>
                    <p className="muted">External IDs are saved automatically for related imports. Use Month Day, Year for dates (e.g., December 4, 2026) and 12-hour format for times (e.g., 7:30AM or 6:30PM). All times follow Philippine Standard Time.</p>
                    <p className="muted">Templates include one illustrative row. Replace or remove it before importing; example reference IDs are not clinic records.</p>
                </div>
                <div className="actions">
                    <button className="btn outline" type="button" onClick={() => download(type + '-template.csv',
                        '\uFEFF' + columns.map(column => column.key).join(',') + '\r\n'
                            + columns.map(column => csvCell(templateExamples[type]?.[column.key] ?? '')).join(',') + '\r\n',
                        'text/csv;charset=utf-8')}>Download CSV Template</button>
                </div>
            </>}
            <label className="field">CSV file
                <input key={revision} type="file" accept=".csv,text/csv" disabled={Boolean(busy) || !columns.length}
                    onChange={event => event.target.files[0] && chooseFile(event.target.files[0])}/>
            </label>
            {!file && <p className="muted" role="status">Select a CSV file to begin.</p>}
            {fileStatus === 'reading' && <p className="muted" role="status">Reading CSV file...</p>}
            {fileStatus === 'ready' && <p className="notice" role="status">CSV file attached and read successfully.</p>}
            {fileStatus === 'type-mismatch' && detectedType && <p className="error" role="alert">
                The attached CSV contains {title[detectedType] || modules[detectedType].title}, but {currentType} is currently selected.
                {' '}<button className="btn outline" type="button" onClick={() => changeType(detectedType)}>
                    Switch to {title[detectedType] || modules[detectedType].title}
                </button>
            </p>}
            {file && <div className="toolbar">
                <span><strong>{file.name}</strong> · {file.size.toLocaleString()} bytes · {currentType} · {parsed.length} rows · {committed ? 'Saved' : result ? 'Rolled back' : report ? report.ready ? 'Ready to import' : 'Validation completed' : fileStatus === 'ready' ? 'Waiting for automatic validation' : fileStatus === 'reading' ? 'Reading file' : fileStatus === 'type-mismatch' ? 'Record Type mismatch' : 'Not ready'}</span>
                <button className="btn outline" type="button" disabled={Boolean(busy)} onClick={resetFile}>Remove File</button>
            </div>}
            {(fileError || error) && <p className="error" role="alert">{fileError || error}</p>}
            {busy === 'validate' && <p className="muted" role="status">
                Validating records automatically and checking database references and duplicate records...
            </p>}
            {busy === 'commit' && <p className="muted" role="status">Importing records. Please do not close this window.</p>}
            <div className="actions">
                <button className="btn" type="button" disabled={!report?.ready || Boolean(busy)} onClick={() => setConfirming(true)}>Confirm Import</button>
                {(report || result) && <button className="btn outline" type="button" onClick={exportReport}>Download Result Report</button>}
                {retryableValidation && canValidate && <button className="btn outline" type="button" onClick={() => {
                    setRetryableValidation(false);
                    setError('');
                    autoValidated.current = validationKey;
                    run('validate');
                }}>Retry validation</button>}
            </div>
            {(validationDisabledReason || confirmDisabledReason) && <p className="muted" role="status">
                {validationDisabledReason || confirmDisabledReason}
            </p>}
            {report && <div className="import-validation" role="status">
                <p>Validation completed. {report.ready ? 'Ready to import.' : 'Review the affected rows before importing.'}</p>
                <ul className="import-counts" aria-label="Validation summary">
                    <li>{report.total} CSV records</li><li>{report.valid} valid</li>
                    <li>{resolvedReferences} references resolved</li>
                    <li>{rowsNeedingInformation} need information</li>
                    <li>{report.duplicates} duplicates</li>
                    <li>{report.warnings} with warnings</li>
                    <li>{report.rows.filter(row => importRowStatus(row) === 'invalid').length} invalid</li>
                    <li>{report.ready ? report.valid : 0} ready to import</li>
                </ul>
                {!report.ready && <p>Correct unresolved IDs or names in the CSV, or import the required patient, service, or related records first. Reattach the corrected CSV to validate it again. Numeric external IDs are never assumed to be clinic IDs.</p>}
            </div>}
            {result && <div className={committed ? 'notice' : 'muted'} role="status">
                {committed ? <>
                    <p><strong>Records imported successfully.</strong> {result.saved} {result.saved === 1 ? 'record' : 'records'} saved.</p>
                    <p>Report Type: {result.reportType} · File: {result.filename}</p>
                    <p>Destination: {result.destination}</p>
                    {result.total != null && <p>Total: {result.total} · Successfully imported: {result.saved} · Duplicate records skipped: {result.duplicates} · Invalid records: {result.invalid}</p>}
                    <p>Batch {result.batch_id}</p>
                </> : <p>{result.saved} {result.saved === 1 ? 'record' : 'records'} saved. Batch {result.batch_id}.</p>}
            </div>}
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
                        const refs = validated?.references || columns.filter(column => column.type === 'ref' && row.values[column.key])
                            .map(column => ({ column: column.key, external: row.values[column.key] }));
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
                                {ref.id ? <span> → #{ref.id} {ref.label}</span>
                                    : <span className="muted"> · {validated ? 'Needs CSV information' : 'Awaiting validation'}</span>}
                            </div>)}</td>
                        </tr>;
                    })}{!displayedRows.length && <tr><td colSpan={4}>No rows match this filter.</td></tr>}</tbody>
                </table>
            </div>}
        </section>
        {confirming && <Modal title="Confirm CSV Import" close={() => { if (!inFlight.current) setConfirming(false); }}>
            <p>Save all {report?.total} {currentType.toLowerCase()} rows from {file?.name}? The batch is saved only if every row succeeds.</p>
            <div className="formactions">
                <button type="button" className="btn outline" disabled={Boolean(busy)} onClick={() => setConfirming(false)}>Cancel</button>
                <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => run('commit')}>{busy ? 'Importing…' : 'Import Records'}</button>
            </div>
        </Modal>}
    </>;
}
