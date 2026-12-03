import React, { useEffect, useState } from 'react';
import { Modal, useData } from './Common';
import { FinanceDetails } from './FinanceFields';
import { formatDateTime } from '../services/dateTimeFormatting';
import { formatPaymentDate, paymentMethodLabel } from '../services/paymentForm';
import { receiptMoney } from './PaymentReceipt';

function ReceiptPreview({ path }) {
    const [file, setFile] = useState(null);
    const [error, setError] = useState('');
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        let url;
        setFile(null);
        setError('');
        async function load() {
            try {
                const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
                if (!response.ok) throw new Error(response.status === 403 ? 'You do not have access to this receipt.' : 'The receipt could not be loaded.');
                const blob = await response.blob();
                if (controller.signal.aborted) return;
                url = URL.createObjectURL(blob);
                setFile({ url, type: blob.type });
            } catch (failure) {
                if (!controller.signal.aborted) setError(failure.message);
            }
        }
        load();
        return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [path, retry]);

    if (error) return <p className="error" role="alert">{error} <button type="button" className="btn outline" onClick={() => setRetry(value => value + 1)}>Retry</button></p>;
    if (!file) return <p role="status">Loading attachment…</p>;
    if (file.type === 'application/pdf') return <a className="btn outline" href={file.url} target="_blank" rel="noopener noreferrer">Open PDF</a>;
    if (['image/jpeg', 'image/png'].includes(file.type)) return <img className="expense-receipt-preview" src={file.url} alt="Expense receipt preview"
        onError={() => setError('This image could not be displayed. You can download the original attachment.')}/>;
    return <p className="muted">This attachment format is available for download.</p>;
}

export default function ExpenseDetails({ expenseId, preview, setPreview, close }) {
    const path = '/records/expenses/' + expenseId;
    const receiptPath = '/api' + path + '/receipt';
    const { data, loading, error, refresh } = useData([path]);
    const row = data[path];
    return <Modal title={preview ? 'Receipt Preview' : 'Expense Details'} close={close}>
        {loading && <p role="status">Loading expense…</p>}
        {error && <p className="error" role="alert">{error} <button type="button" className="btn outline" onClick={refresh}>Retry</button></p>}
        {row && <div className="finance-overlay">
            <section className="finance-overlay-section" aria-labelledby="expense-overview">
                <h3 id="expense-overview">Transaction Overview</h3>
                <FinanceDetails values={[
                    ['Expense ID', '#' + row.id], ['Category', row.category_name], ['Description', row.description || '—'],
                    ['Payee', row.payee], ['Expense Date', formatPaymentDate(row.transaction_date)],
                    ['Payment Method', row.payment_method ? paymentMethodLabel(row.payment_method) : '—'],
                    ['Reference Number', row.reference_no || '—'], ...(row.recorded_by ? [['Recorded by', row.recorded_by]] : []),
                    ['Notes', row.notes || '—'],
                    ...(row.recurring_id != null ? [['Recurring occurrence', formatPaymentDate(row.recurring_due_date)]] : []),
                ]}/>
            </section>
            <div className="expense-total"><span>Total Expense</span><strong>{receiptMoney(row.amount)}</strong></div>
            <section className="finance-overlay-section" aria-labelledby="expense-document">
                <h3 id="expense-document">Supporting Document</h3>
                {row.source_receipt_name && <p className="muted">Source receipt reference {row.source_receipt_name}</p>}
                {row.has_receipt ? <>
                    <FinanceDetails values={[
                        ['Filename', row.receipt_name], ...(row.receipt_type ? [['File type', row.receipt_type]] : []),
                        ...(row.receipt_uploaded_at ? [['Uploaded', formatDateTime(row.receipt_uploaded_at)]] : []),
                    ]}/>
                    {preview && <ReceiptPreview path={receiptPath}/>}
                    <div className="formactions">
                        {!preview && <button type="button" className="btn outline" onClick={() => setPreview(true)}>View Receipt</button>}
                        <a className="btn outline" href={receiptPath} download={row.receipt_name}>Download receipt</a>
                    </div>
                </> : <p className="muted">{row.receipt_name
                    ? `${row.receipt_name} is a legacy filename reference. The file is unavailable.` : 'No receipt attached.'}</p>}
            </section>
            {!preview && <section className="finance-overlay-section" aria-labelledby="expense-information">
                <h3 id="expense-information">Record Information</h3>
                <FinanceDetails values={[
                    ['Created', formatDateTime(row.created_at)], ...(row.updated_at ? [['Last modified', formatDateTime(row.updated_at)]] : []),
                ]}/>
            </section>}
        </div>}
    </Modal>;
}
