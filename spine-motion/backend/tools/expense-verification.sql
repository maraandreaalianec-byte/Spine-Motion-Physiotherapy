BEGIN READ ONLY;

SELECT lower(btrim(name)) AS category_key, count(*) AS matching_names
FROM spine_motion.categories GROUP BY lower(btrim(name)) HAVING count(*) > 1;

SELECT c.id,c.name,c.active,
       (SELECT count(*) FROM spine_motion.expenses e WHERE e.category_id=c.id) AS expense_count,
       (SELECT count(*) FROM spine_motion.recurring r WHERE r.category_id=c.id) AS schedule_count
FROM spine_motion.categories c ORDER BY c.id;

SELECT e.id,e.category_id,e.recurring_id,e.recurring_due_date
FROM spine_motion.expenses e LEFT JOIN spine_motion.categories c ON c.id=e.category_id
LEFT JOIN spine_motion.recurring r ON r.id=e.recurring_id
WHERE c.id IS NULL OR (e.recurring_id IS NOT NULL AND (r.id IS NULL OR e.recurring_due_date IS NULL));

SELECT recurring_id,recurring_due_date,count(*) AS expense_count
FROM spine_motion.expenses WHERE recurring_id IS NOT NULL
GROUP BY recurring_id,recurring_due_date HAVING count(*) > 1;

SELECT e.id,e.receipt_name,r.content_type,octet_length(r.content) AS attachment_bytes
FROM spine_motion.expenses e LEFT JOIN spine_motion.expense_receipts r ON r.expense_id=e.id
WHERE e.receipt_name IS NOT NULL OR r.expense_id IS NOT NULL ORDER BY e.id;

WITH income AS (
    SELECT COALESCE(sum(COALESCE(p.amount,i.amount)),0) AS total
    FROM spine_motion.income i LEFT JOIN spine_motion.payments p ON p.id=i.payment_id
), expenses AS (SELECT COALESCE(sum(amount),0) AS total FROM spine_motion.expenses)
SELECT i.total AS collected_income,e.total AS recorded_expenses,i.total-e.total AS net_income
FROM income i CROSS JOIN expenses e;

COMMIT;
