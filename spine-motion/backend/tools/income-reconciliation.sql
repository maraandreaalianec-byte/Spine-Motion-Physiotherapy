-- Review missing, ambiguous, and inconsistent links. This section is read-only.
BEGIN READ ONLY;
SELECT p.id AS payment_id, p.bill_id, p.amount, p.payment_date,
       ARRAY(SELECT i.id FROM spine_motion.income i
             WHERE i.payment_id IS NULL AND i.amount=p.amount AND i.transaction_date=p.payment_date
             ORDER BY i.id) AS possible_manual_income_ids
FROM spine_motion.payments p
WHERE NOT EXISTS (SELECT 1 FROM spine_motion.income i WHERE i.payment_id=p.id)
ORDER BY p.id;

SELECT payment_id, COUNT(*) AS linked_rows FROM spine_motion.income
WHERE payment_id IS NOT NULL GROUP BY payment_id HAVING COUNT(*) > 1;

SELECT i.id AS income_id, p.id AS payment_id, i.amount AS income_amount, p.amount AS payment_amount,
       i.transaction_date, p.payment_date
FROM spine_motion.income i JOIN spine_motion.payments p ON p.id=i.payment_id
WHERE i.amount IS DISTINCT FROM p.amount OR i.transaction_date IS DISTINCT FROM p.payment_date;

SELECT (SELECT COALESCE(SUM(amount),0) FROM spine_motion.payments) AS total_recorded_payments,
       (SELECT COALESCE(SUM(p.amount),0) FROM spine_motion.payments p
        WHERE EXISTS (SELECT 1 FROM spine_motion.income i WHERE i.payment_id=p.id)) AS linked_payment_total,
       (SELECT COALESCE(SUM(amount),0) FROM spine_motion.income WHERE payment_id IS NULL) AS manual_income_total;
COMMIT;

/*
After reviewing the results, use this separate transaction only for payment IDs approved for insertion.
Rows with possible manual matches require individual review. This transaction skips those rows.
Replace NULL with the approved payment IDs using VALUES (id1), (id2).

BEGIN;
WITH approved(payment_id) AS (VALUES (NULL::bigint)),
created AS (
    INSERT INTO spine_motion.income(description, amount, transaction_date, source, payment_id)
    SELECT 'Payment for bill ' || p.bill_id, p.amount, p.payment_date, 'Patient payment', p.id
    FROM spine_motion.payments p JOIN approved a ON a.payment_id=p.id
    WHERE p.amount > 0
      AND NOT EXISTS (SELECT 1 FROM spine_motion.income i
                      WHERE i.payment_id IS NULL AND i.amount=p.amount AND i.transaction_date=p.payment_date)
    ON CONFLICT (payment_id) DO NOTHING RETURNING id, payment_id
)
INSERT INTO spine_motion.audit_log(actor, action, record_type, record_id, new_value)
SELECT current_user, 'RECONCILE', 'income', id, jsonb_build_object('payment_id', payment_id)
FROM created RETURNING record_id AS income_id, new_value;
COMMIT;
*/
