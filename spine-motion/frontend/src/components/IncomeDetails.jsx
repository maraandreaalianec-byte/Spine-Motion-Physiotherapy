import React from 'react';
import { Modal, useData } from './Common';
import { FinanceDetails } from './FinanceFields';
import { formatPaymentDate, paymentMethodLabel } from '../services/paymentForm';
import { ReceiptBillBreakdown, receiptMoney, receiptPath } from './PaymentReceipt';

export default function IncomeDetails({ incomeId, paymentId, canViewReceipts, close, showReceipt }) {
    const path = `/records/income/${incomeId}`;
    const paymentPath = paymentId && canViewReceipts ? receiptPath(paymentId) : null;
    const { data, error, loading, refresh } = useData(paymentPath ? [path, paymentPath] : [path]);
    const income = data[path], receipt = data[paymentPath];

    return <Modal title="Income Details" close={close}>
        {loading && <p role="status">Loading income details…</p>}
        {error && <p className="error" role="alert">{error} <button type="button" className="btn outline" onClick={refresh}>Retry</button></p>}
        {income && <div className="finance-overlay">
            <section className="finance-overlay-section" aria-labelledby="income-overview">
                <h3 id="income-overview">Transaction Overview</h3>
                <FinanceDetails values={[
                    ['Income record ID', '#' + income.id], ['Description', income.description], ['Income source', income.source],
                    ['Transaction date', formatPaymentDate(income.transaction_date)], ['Amount received', receiptMoney(income.amount)],
                    ['Payment method', income.payment_method ? paymentMethodLabel(income.payment_method) : '—'],
                    ['Reference number', income.reference_no || '—'],
                ]}/>
            </section>
            {receipt && <section className="finance-overlay-section" aria-labelledby="income-billing">
                <h3 id="income-billing">Related Patient and Billing Information</h3>
                <FinanceDetails values={[
                    ['Patient name', receipt.payment.patient_name || '—'], ['Service availed', receipt.payment.service_name || '—'],
                    ['Bill ID', '#' + receipt.payment.bill_id], ['Payment ID', '#' + receipt.payment.id],
                ]}/>
                <ReceiptBillBreakdown bill={receipt.bill}/>
            </section>}
            <section className="finance-overlay-section" aria-labelledby="income-receipt">
                <h3 id="income-receipt">Receipt Information</h3>
                {receipt ? <>
                    <FinanceDetails values={[
                        ['Receipt number', '#' + receipt.payment.receipt_number], ['Availability', 'Available'],
                    ]}/>
                    <div className="formactions">
                        <button type="button" className="btn outline" onClick={() => showReceipt(paymentId)}>View Receipt</button>
                        <button type="button" className="btn" onClick={() => showReceipt(paymentId, true)}>Print / save PDF</button>
                    </div>
                </> : <p className="muted">{income.payment_id
                    ? 'Viewing this receipt requires access to Billing and Payment History.'
                    : 'No payment receipt is associated with this income record.'}</p>}
            </section>
            {income.payment_id && <p className="notice">This income record is linked to a patient payment. Any authorized corrections must be processed through the original payment transaction.</p>}
        </div>}
    </Modal>;
}
