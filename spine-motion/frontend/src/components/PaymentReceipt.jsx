import React, { useEffect } from 'react';
import { Modal, Status, useData } from './Common';
import { FinanceDetails } from './FinanceFields';
import { billChargeRows } from '../services/billForm';
import { formatPaymentDate, paymentCents, paymentMethodLabel, paymentPeso } from '../services/paymentForm';

export const receiptPath = id => `/records/payments/${id}/receipt`;
export const receiptMoney = value => paymentPeso(paymentCents(value));

export function ReceiptBillBreakdown({ bill }) {
    return <FinanceDetails values={[
        ...billChargeRows(bill).slice(1),
        ['Total payments received', receiptMoney(bill.paid)],
        ['Current outstanding balance', receiptMoney(bill.balance)],
        ['Current bill status', <Status value={bill.status}/>],
    ]}/>;
}

export function BillReceipts({ billId, showReceipt }) {
    const path = `/records/bills/${billId}/payments`;
    const { data, loading, error, refresh } = useData([path]);
    const payments = data[path] || [];
    return <section className="payment-section finance-overlay-section" aria-labelledby="bill-receipts">
        <h3 id="bill-receipts">Payment Acknowledgements</h3>
        {loading ? <p role="status">Loading receipts…</p> : error ? <p className="error" role="alert">{error} <button type="button" className="btn outline" onClick={refresh}>Retry</button></p>
            : payments.length ? payments.map(payment => <div key={payment.id} className="listrow">
                <span>#{payment.id} · {formatPaymentDate(payment.payment_date)} · {receiptMoney(payment.amount)}</span>
                <button type="button" className="btn outline" onClick={() => showReceipt(payment.id)}>View Receipt</button>
            </div>) : <p className="muted">No payments have been recorded for this bill.</p>}
    </section>;
}

export default function PaymentReceipt({ paymentId, autoPrint, close }) {
    const path = receiptPath(paymentId);
    const { data, loading, error, refresh } = useData([path]);
    const receipt = data[path];
    useEffect(() => {
        if (!autoPrint || !receipt) return undefined;
        const frame = window.requestAnimationFrame(() => window.print());
        return () => window.cancelAnimationFrame(frame);
    }, [autoPrint, receipt]);

    return <Modal title="Receipt Details" close={close} className="payment-receipt-modal">
        {loading && <p role="status">Loading receipt…</p>}
        {error && <p className="error" role="alert">{error} <button type="button" className="btn outline" onClick={refresh}>Retry</button></p>}
        {receipt && <>
            <article className="receipt-block finance-overlay">
                <header className="payment-receipt-header">
                    <img src="/favicon.png" alt=""/>
                    <div>
                        <h2>Spine &amp; Motion Physiotherapy</h2>
                        <p>Payment Acknowledgement #{receipt.payment.receipt_number}</p>
                        <span className="muted">Payment date {formatPaymentDate(receipt.payment.payment_date)}</span>
                    </div>
                    <Status value={receipt.bill.payment_status}/>
                </header>
                <section className="finance-overlay-section" aria-labelledby="receipt-transaction">
                    <h3 id="receipt-transaction">Patient and Transaction Information</h3>
                    <FinanceDetails values={[
                        ['Patient name', receipt.payment.patient_name || '—'],
                        ['Service availed', receipt.payment.service_name || '—'],
                        ['Bill ID', '#' + receipt.payment.bill_id], ['Payment ID', '#' + receipt.payment.id],
                        ['Payment method', paymentMethodLabel(receipt.payment.method)],
                        ['Reference number', receipt.payment.reference_no || '—'],
                        ...(receipt.payment.recorded_by ? [['Recorded by', receipt.payment.recorded_by]] : []),
                    ]}/>
                </section>
                <section className="finance-overlay-section" aria-labelledby="receipt-bill-heading">
                    <h3 id="receipt-bill-heading">Original bill</h3>
                    <ReceiptBillBreakdown bill={receipt.bill}/>
                </section>
                <div className="payment-receipt-amount"><span>Amount received for this payment</span>
                    <strong>{receiptMoney(receipt.payment.amount)}</strong>
                </div>
                <p className="muted">Internal payment acknowledgement; not a BIR tax invoice.</p>
            </article>
            <div className="formactions">
                <button type="button" className="btn outline" onClick={close}>Close</button>
                <button type="button" className="btn" onClick={() => window.print()}>Print / save PDF</button>
            </div>
        </>}
    </Modal>;
}
